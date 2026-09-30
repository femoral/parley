import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { homePaths } from "@useparley/core";
import { createAdapterRegistrySync } from "../src/adapters/index.js";
import { getTask, openDatabase, updateTask, type DatabaseHandle } from "../src/db.js";
import { TaskEngine, type DelegateRequest } from "../src/engine.js";
import { withFakeAllowlist } from "./helpers.js";

const contexts = [
  { name: "spec.md", contents: "original context\n" },
  { name: "archive.bin", contents: "AP+ACg0=", encoding: "base64" as const },
];
let home: string;
let cwd: string;
let db: DatabaseHandle;
let eng: TaskEngine;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "parley-fix-context-"));
  cwd = path.join(home, "workspace");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, ".fake-vendor.json"), JSON.stringify([{ exit: 1 }]));
  fs.writeFileSync(path.join(cwd, ".fake-vendor.resume.json"), JSON.stringify([{ exit: 1 }]));
  fs.writeFileSync(path.join(home, "parley.json"), JSON.stringify(withFakeAllowlist({
    vendors: { fake: { maxConcurrent: 1 } },
  })));
  process.env.PARLEY_HOME = home;
  process.env.PARLEY_FAKE_VENDOR_BIN = fileURLToPath(
    new URL("../../cli/tests/fake-vendor.mjs", import.meta.url),
  );
  db = openDatabase(homePaths(home));
  eng = new TaskEngine(db, homePaths(home), createAdapterRegistrySync(process.env));
  eng.setHubPort(9);
});

afterEach(() => {
  eng.killChildren();
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.PARLEY_HOME;
  delete process.env.PARLEY_FAKE_VENDOR_BIN;
});

function request(overrides: Partial<DelegateRequest> = {}): DelegateRequest {
  return {
    prompt: "original brief", vendor: "fake", profile: null, model: null,
    effort: null, name: null, orchestratorSessionId: "orch", cwd,
    useWorktree: false, baseRef: null, sandbox: null, network: null,
    answerTimeoutMs: null, reportSchema: null, contexts, runner: null,
    size: null, difficulty: null, type: null, ...overrides,
  };
}

function expectContext(): void {
  expect(fs.readdirSync(path.join(cwd, ".parley/context")).sort()).toEqual(["archive.bin", "spec.md"]);
  expect(fs.readFileSync(path.join(cwd, ".parley/context/spec.md"), "utf8")).toBe("original context\n");
  expect(fs.readFileSync(path.join(cwd, ".parley/context/archive.bin"))).toEqual(Buffer.from([0, 255, 128, 10, 13]));
}

describe("fix context snapshots (#409)", () => {
  it("a fix of a fix retains attempt 1's snapshot after earlier logs expire", () => {
    const parent = eng.delegate(request());
    eng.cancel(parent.id);
    const second = eng.fix({ parentRef: parent.id, prompt: "fix once", fresh: true });
    eng.cancel(second.id);
    updateTask(db, parent.id, { completed_at: "2000-01-01T00:00:00.000Z" });
    expect(eng.gc().tasks.map((task) => task.task_id)).toContain(parent.id);
    expect(fs.existsSync(path.join(home, "tasks", parent.id))).toBe(false);
    fs.writeFileSync(path.join(cwd, ".parley/context/spec.md"), "child edits");
    fs.writeFileSync(path.join(cwd, ".parley/context/unrelated.md"), "stale");

    const third = eng.fix({ parentRef: second.id, prompt: "fix twice", fresh: true });
    expect(third.attempt).toBe(3);
    expectContext();
    eng.cancel(third.id);
  });

  it("gc removes the durable context snapshot with expired task logs", () => {
    const parent = eng.delegate(request());
    eng.cancel(parent.id);
    const logDir = path.join(home, "tasks", parent.id);
    const meta = JSON.parse(fs.readFileSync(path.join(logDir, "runner-meta.json"), "utf8"));
    expect(meta.contexts).toEqual(contexts);
    updateTask(db, parent.id, { completed_at: "2000-01-01T00:00:00.000Z" });
    expect(eng.gc({ dryRun: true }).tasks.map((task) => task.task_id)).toContain(parent.id);
    expect(fs.existsSync(logDir)).toBe(true);
    expect(eng.gc().tasks.map((task) => task.task_id)).toContain(parent.id);
    expect(fs.existsSync(logDir)).toBe(false);
  });

  it.each([true, false])("an unrelated --cwd task clears stale context and its fix inherits no files (fresh=%s)", async (fresh) => {
    const parent = eng.delegate(request());
    eng.cancel(parent.id);
    const unrelated = eng.delegate(request({ contexts: [] }));
    expect(fs.existsSync(path.join(cwd, ".parley/context"))).toBe(false);
    eng.cancel(unrelated.id);
    updateTask(db, unrelated.id, { session_id: "fixture-session" });
    const fixed = eng.fix({ parentRef: unrelated.id, prompt: "fix without context", fresh });
    expect(fixed.resumed).toBe(fresh ? 0 : 1);
    expect(fs.existsSync(path.join(cwd, ".parley/context"))).toBe(false);
    await expect.poll(() => getTask(db, fixed.id)?.state).toBe("failed");
    expect(fs.existsSync(path.join(cwd, ".parley/context"))).toBe(false);
  });

  it.each(["small", "large"])("restores contexts at enqueue and spawn for a %s resumed fix", async (size) => {
    const parent = eng.delegate(request());
    eng.cancel(parent.id);
    updateTask(db, parent.id, { session_id: "fixture-session" });
    // Occupy the only slot so enqueue and spawn can be observed separately.
    const blocker = eng.delegate(request({ contexts: [] }));
    const prompt = size === "large" ? "fix " + "x".repeat(40_000) : "fix the failure";
    const fixed = eng.fix({ parentRef: parent.id, prompt, orchestratorSessionId: "orch" });
    expect(fixed.resumed).toBe(1);
    expect(fixed.state).toBe("queued");
    expectContext();
    expect(fs.readFileSync(path.join(cwd, ".parley/TASK.md"), "utf8")).toBe(`${prompt}\n`);

    // A shared --cwd can change while queued. Spawn restores only this chain.
    fs.rmSync(path.join(cwd, ".parley/context"), { recursive: true });
    fs.mkdirSync(path.join(cwd, ".parley/context"));
    fs.writeFileSync(path.join(cwd, ".parley/context/unrelated.md"), "stale");
    eng.cancel(blocker.id);
    await expect.poll(() => getTask(db, fixed.id)?.state).toBe("failed");
    expectContext();
    const log = fs.readFileSync(path.join(home, "tasks", fixed.id, "vendor.jsonl"), "utf8");
    const hello = JSON.parse(log.split("\n").find((line) => line.includes('"hello"'))!);
    expect(hello.prompt).toContain(".parley/context/spec.md");
    expect(hello.prompt).toContain(".parley/context/archive.bin");
    if (size === "large") expect(hello.prompt).toContain("Read the full fix request");
    else expect(hello.prompt).toContain(prompt);
  });
});
