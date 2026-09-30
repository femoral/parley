import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homePaths } from "@useparley/core";
import { createFakeAdapter } from "../src/adapters/fake.js";
import { createGrokAdapter } from "../src/adapters/grok.js";
import { openDatabase, type DatabaseHandle } from "../src/db.js";
import { TaskEngine } from "../src/engine.js";
import { withFakeAllowlist } from "./helpers.js";

let root: string;
let db: DatabaseHandle | undefined;
let engine: TaskEngine | undefined;

afterEach(() => {
  engine?.killChildren();
  db?.close();
  engine = undefined;
  db = undefined;
  if (root) fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("grok project-MCP diagnostics reach the task log (#408)", () => {
  it.each([
    {
      projectTrusted: false,
      mcpServers: [{
        name: "other",
        transport: "http",
        target: "http://127.0.0.1:9/mcp",
        source: { type: "configToml", path: "<task>/.grok/config.toml" },
      }],
      message: "missing parley server",
    },
    { projectTrusted: true, mcpServers: [], message: "missing parley server" },
  ])("persists $message from preflight in diag.log", async (probe) => {
    // Private temporary fixtures; never touch operator vendor homes.
    root = fs.mkdtempSync(path.join(os.tmpdir(), "parley-grok-diag-"));
    const home = path.join(root, "home");
    const cwd = path.join(root, "task");
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(home, "parley.json"), JSON.stringify(withFakeAllowlist()));
    fs.writeFileSync(path.join(cwd, ".fake-vendor.json"), JSON.stringify([{ exit: 0 }]));
    const bin = path.join(root, "grok-stub");
    fs.writeFileSync(bin, `#!/bin/sh\necho '${JSON.stringify({
      permissions: { loaded: 0, sources: [] },
      projectTrusted: probe.projectTrusted,
      mcpServers: probe.mcpServers,
    })}'\n`, { mode: 0o755 });
    vi.stubEnv("PARLEY_HOME", home);
    vi.stubEnv("PARLEY_FAKE_VENDOR_BIN", fileURLToPath(
      new URL("../../cli/tests/fake-vendor.mjs", import.meta.url),
    ));

    const grok = createGrokAdapter({ PARLEY_GROK_BIN: bin });
    const fake = createFakeAdapter(process.env);
    // Exercise the real grok preflight and the engine's diagnostic capture;
    // only the vendor process is replaced by the existing test double.
    const diagnosticAdapter = {
      ...fake,
      async prepare(...args: Parameters<typeof fake.prepare>) {
        const grokPlan = await grok.prepare(...args);
        const fakePlan = await fake.prepare(...args);
        return { ...fakePlan, files: grokPlan.files, diagnostics: grokPlan.diagnostics };
      },
    };
    db = openDatabase(homePaths(home));
    const eng = new TaskEngine(db, homePaths(home), new Map([["fake", diagnosticAdapter]]));
    engine = eng;
    eng.setHubPort(9);
    const task = eng.delegate({
      prompt: "check diagnostics",
      vendor: "fake",
      profile: null,
      model: null,
      effort: null,
      name: null,
      orchestratorSessionId: "orch",
      cwd,
      useWorktree: false,
      baseRef: null,
      sandbox: "read-only",
      network: true,
      answerTimeoutMs: null,
      reportSchema: null,
      contexts: [],
      runner: null,
      size: null,
      difficulty: null,
      type: null,
    });

    await expect.poll(() => eng.get(task.id)?.state).toBe("failed");
    const diagPath = path.join(eng.logDir(task.id), "diag.log");
    await expect.poll(() => fs.readFileSync(diagPath, "utf8")).toContain(
      `PARLEY-DIAG mcp_probe ${probe.message}`,
    );
  });
});
