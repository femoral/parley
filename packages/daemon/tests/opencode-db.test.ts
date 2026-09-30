import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { homePaths } from "@useparley/core";
import { createOpencodeAdapter } from "../src/adapters/opencode.js";
import { getTask, opencodeChainSession, insertSession, getSession, insertTask, nextTaskId, openDatabase, setMeta, updateTask, writeTaskState, SCHEMA_VERSION, type DatabaseHandle } from "../src/db.js";
import { TaskEngine } from "../src/engine.js";

let home: string;
let cwd: string;
let db: DatabaseHandle;
let eng: TaskEngine;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "parley-opencode-db-"));
  cwd = path.join(home, "workspace");
  fs.mkdirSync(cwd);
  const bin = path.join(home, "fake-opencode.mjs");
  fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const db = process.env.OPENCODE_DB;
fs.appendFileSync(path.join(process.cwd(), 'spawns.jsonl'), JSON.stringify({id: process.env.PARLEY_TASK_ID, db, argv: process.argv.slice(2)}) + '\\n');
if (db) fs.writeFileSync(db, 'fake database');
console.log(JSON.stringify({type: 'step_start', sessionID: 'ses_fake', part: {type: 'step-start'}}));
`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, "parley.json"), JSON.stringify({
    vendors: { opencode: { bin, models: { "test-model": { efforts: [], default: true } }, env: { OPENCODE_DB: "operator-config.db" } } },
    retention: { days: 30 },
  }));
  db = openDatabase(homePaths(home));
  setMeta(db, "opencode_namespace_id", "test-daemon");
  eng = new TaskEngine(db, homePaths(home), new Map([["opencode", createOpencodeAdapter({})]]));
  eng.setHubPort(9);
});

afterEach(async () => {
  await eng.killChildren();
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

function seed(id: string, parent?: string): void {
  nextTaskId(db);
  insertTask(db, {
    id, name: null, vendor: "opencode", model: "test-model", effort: null,
    profile: null, repo: cwd, cwd, prompt: "brief", orchestrator_session_id: "test-session",
    worktree: null, branch: null, base_sha: null, sandbox: "full", network: true,
    answer_timeout_ms: null, report_schema: null, size: null, difficulty: null, type: "other",
    parent_task_id: parent, attempt: parent ? 2 : 1,
  });
}

async function failed(id: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (getTask(db, id)?.state === "failed") return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`task ${id} did not settle: ${getTask(db, id)?.error}`);
}

async function diagnostics(id: string): Promise<string> {
  const file = path.join(home, "tasks", id, "diag.log");
  for (let i = 0; i < 200; i++) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (text.includes("legacy")) return text;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no legacy diagnostic for ${id}`);
}

function spawns(): { id: string; db?: string; argv: string[] }[] {
  return fs.readFileSync(path.join(cwd, "spawns.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

function expire(id: string): void {
  updateTask(db, id, { completed_at: "2020-01-01T00:00:00.000Z" });
}

function chainDir(id: string): string {
  return path.join(home, "vendors", "opencode", "chains", id);
}

function database(id: string): string {
  const dir = chainDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "opencode.db");
  for (const suffix of ["", "-wal", "-shm"]) fs.writeFileSync(file + suffix, "fake");
  return file;
}

describe("opencode chain lifecycle (#411)", () => {
  it.each([undefined, false, true])("runner provenance %s selects the correct database on resume", async (provenance) => {
    seed("t1");
    writeTaskState(db, "t1", "running", { runner: "gpu" });
    eng.processRunnerEvents("t1", "gpu", ["PARLEY-DIAG opencode database selected before spawn"], { opencode_chain_session: true });
    expect(opencodeChainSession(db, "t1")).toBe(false);
    eng.processRunnerEvents("t1", "gpu", [JSON.stringify({ type: "step_start", sessionID: "ses_runner", part: { type: "step-start" } })],
      provenance === undefined ? undefined : { opencode_chain_session: provenance });
    expect(getTask(db, "t1")?.session_id).toBe("ses_runner");
    expect(opencodeChainSession(db, "t1")).toBe(provenance === true);
    // Exercise adapter resume via the engine with a fake vendor process.
    writeTaskState(db, "t1", "stalled");
    eng.answer("t1", "continue");
    await failed("t1");
    expect(spawns()[0]!.db).toBe(provenance === true
      ? path.join(home, "vendors", "opencode", "runners", "gpu", "test-daemon", "chains", "t1", "opencode.db") : "operator-config.db");
    if (provenance !== true) expect(await diagnostics("t1")).toMatch(/legacy.*operator-config.db/);
  });

  it("answers a stalled runner-created session using its original database marker", async () => {
    const bin = path.join(home, "fake-opencode.mjs");
    fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const db = process.env.OPENCODE_DB;
const args = process.argv.slice(2);
if (args.includes('-s')) {
  const session = args[args.indexOf('-s') + 1];
  if (!fs.existsSync(db) || fs.readFileSync(db, 'utf8') !== session) {
    console.error('session missing from selected database');
    process.exit(42);
  }
  fs.writeFileSync(path.join(process.cwd(), 'resumed-session.txt'), session);
} else {
  fs.writeFileSync(db, 'ses_runner_marker');
}
console.log(JSON.stringify({type: 'step_start', sessionID: 'ses_runner_marker', part: {type: 'step-start'}}));
`, { mode: 0o755 });
    seed("t1");
    writeTaskState(db, "t1", "running", { runner: "gpu" });
    const adapter = createOpencodeAdapter({ PARLEY_OPENCODE_BIN: bin });
    const plan = await adapter.prepare({
      id: "t1", attemptRootId: "t1", parleyHome: home,
      opencodeRunner: { name: "gpu", daemonId: "test-daemon" },
      vendor: "opencode", model: "test-model", cwd, prompt: "brief",
      name: null, effort: null, sandbox: "full", network: true,
      answerTimeoutMs: 60_000, extraArgs: [],
    }, { url: "http://127.0.0.1:9/mcp", headers: {} });
    const child = spawnSync(plan.argv[0]!, plan.argv.slice(1), {
      cwd, env: { ...process.env, ...plan.env }, encoding: "utf8",
    });
    expect(child.status).toBe(0);
    eng.processRunnerEvents("t1", "gpu", child.stdout.trim().split("\n"), { opencode_chain_session: true });
    writeTaskState(db, "t1", "stalled");
    eng.answer("t1", "continue");
    await failed("t1");
    expect(fs.readFileSync(path.join(cwd, "resumed-session.txt"), "utf8")).toBe("ses_runner_marker");
    expect(fs.readFileSync(plan.env.OPENCODE_DB!, "utf8")).toBe("ses_runner_marker");
    expect(fs.existsSync(chainDir("t1"))).toBe(false);
  });

  it.each(["gpu", ""])("keeps the database across two answers after runner %s stalls without a session", async (runner) => {
    fs.writeFileSync(path.join(home, "fake-opencode.mjs"), `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const db = process.env.OPENCODE_DB;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(process.cwd(), 'spawns.jsonl'), JSON.stringify({id: process.env.PARLEY_TASK_ID, db, argv: args}) + '\\n');
if (args.includes('-s')) {
  const session = args[args.indexOf('-s') + 1];
  if (!fs.existsSync(db) || fs.readFileSync(db, 'utf8') !== session) {
    console.error('session missing from selected database');
    process.exit(42);
  }
  fs.writeFileSync(path.join(process.cwd(), 'resumed-session.txt'), session);
} else {
  fs.writeFileSync(db, 'ses_answer_marker');
}
console.log(JSON.stringify({type: 'step_start', sessionID: 'ses_answer_marker', part: {type: 'step-start'}}));
`, { mode: 0o755 });
    seed("t1");
    writeTaskState(db, "t1", "stalled", { runner });
    expect(getTask(db, "t1")?.session_id).toBeNull();
    expect(opencodeChainSession(db, "t1")).toBe(false);

    await eng.answer("t1", "start locally");
    await failed("t1");
    expect(getTask(db, "t1")?.session_id).toBe("ses_answer_marker");
    expect(opencodeChainSession(db, "t1")).toBe(true);
    writeTaskState(db, "t1", "stalled");
    await eng.answer("t1", "continue locally");
    await failed("t1");

    const expectedDb = runner === "gpu"
      ? path.join(home, "vendors", "opencode", "runners", "gpu", "test-daemon", "chains", "t1", "opencode.db")
      : path.join(chainDir("t1"), "opencode.db");
    expect(spawns().map((spawn) => spawn.db)).toEqual([expectedDb, expectedDb]);
    expect(spawns()[0]!.argv).not.toContain("-s");
    expect(spawns()[1]!.argv).toContain("-s");
    expect(fs.readFileSync(path.join(cwd, "resumed-session.txt"), "utf8")).toBe("ses_answer_marker");
  });

  it("launch templates keep their configured database without adapter isolation", async () => {
    const configPath = path.join(home, "parley.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    config.profiles = { custom: { vendor: "opencode", model: "test-model", template: [config.vendors.opencode.bin, "$PROMPT"] } };
    fs.writeFileSync(configPath, JSON.stringify(config));
    const task = eng.delegate({
      prompt: "brief", vendor: null, profile: "custom", model: null, effort: null,
      name: null, orchestratorSessionId: "test-session", cwd, useWorktree: false,
      baseRef: null, sandbox: "full", network: true, answerTimeoutMs: null,
      reportSchema: null, contexts: [], runner: null, size: null, difficulty: null, type: null,
    });
    await failed(task.id);
    expect(spawns()[0]!.db).toBe("operator-config.db");
    expect(fs.existsSync(chainDir(task.id))).toBe(false);
    expect(db.prepare("SELECT opencode_chain_session FROM task_attempt_roots WHERE task_id = ?").get(task.id)).toEqual({ opencode_chain_session: 0 });
  });

  it("resumes the recorded session database even after a fresh fix creates the chain database", async () => {
    fs.mkdirSync(path.join(cwd, ".parley"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".parley", "config.json"), JSON.stringify({ retry: { max: 10 } }));
    seed("t1");
    writeTaskState(db, "t1", "failed", { session_id: "ses_legacy" });
    const fresh = await eng.fix({ parentRef: "t1", prompt: "fresh", fresh: true, orchestratorSessionId: "test-session" });
    await failed(fresh.id);
    await eng.killChildren();
    db.close();
    db = openDatabase(homePaths(home));
    eng = new TaskEngine(db, homePaths(home), new Map([["opencode", createOpencodeAdapter({})]]));
    eng.setHubPort(9);
    const legacyFix = await eng.fix({ parentRef: "t1", prompt: "resume original", fresh: false, orchestratorSessionId: "test-session" });
    await failed(legacyFix.id);
    const chainFix = await eng.fix({ parentRef: fresh.id, prompt: "resume fresh", fresh: false, orchestratorSessionId: "test-session" });
    await failed(chainFix.id);
    expect(spawns().map((s) => s.db)).toEqual([
      path.join(chainDir("t1"), "opencode.db"), "operator-config.db",
      path.join(chainDir("t1"), "opencode.db"),
    ]);
    expect(await diagnostics(legacyFix.id)).toMatch(/legacy.*operator-config.db/);
  });

  it("legacy answer preserves an inherited database when vendor config omits it", async () => {
    const configPath = path.join(home, "parley.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    delete config.vendors.opencode.env.OPENCODE_DB;
    fs.writeFileSync(configPath, JSON.stringify(config));
    seed("t1");
    writeTaskState(db, "t1", "stalled", { session_id: "ses_legacy" });
    const prior = process.env.OPENCODE_DB;
    process.env.OPENCODE_DB = "operator-inherited.db";
    try {
      eng.answer("t1", "continue");
      await failed("t1");
      expect(spawns()[0]!.db).toBe("operator-inherited.db");
      expect(await diagnostics("t1")).toMatch(/legacy.*operator-inherited.db/);
    } finally {
      if (prior === undefined) delete process.env.OPENCODE_DB;
      else process.env.OPENCODE_DB = prior;
    }
  });

  it("daemon gc never sweeps runner namespaces even for the same task id", () => {
    database("t1");
    const remote = path.join(home, "vendors", "opencode", "runners", "gpu", "daemon-a", "chains", "t1");
    fs.mkdirSync(remote, { recursive: true });
    fs.writeFileSync(path.join(remote, "opencode.db"), "remote live session");
    const result = eng.gc();
    expect(result.opencode_databases.map((entry) => entry.chain_root_id)).toEqual(["t1"]);
    expect(fs.readFileSync(path.join(remote, "opencode.db"), "utf8")).toBe("remote live session");
  });

  it("gc previews orphan databases and counts database and sidecar bytes", () => {
    seed("t1");
    database("t1");
    database("t9");
    writeTaskState(db, "t1", "failed");
    expire("t1");
    const preview = eng.gc({ dryRun: true });
    expect(preview.opencode_databases).toEqual([
      { chain_root_id: "t1", directory: chainDir("t1"), bytes: 12 },
      { chain_root_id: "t9", directory: chainDir("t9"), bytes: 12 },
    ]);
    expect(preview.freed_bytes).toBe(24);
    expect(fs.existsSync(chainDir("t9"))).toBe(true);
    const result = eng.gc();
    expect(result.opencode_databases).toEqual(preview.opencode_databases);
    expect(result.freed_bytes).toBe(24);
    expect(fs.existsSync(chainDir("t1"))).toBe(false);
    expect(fs.existsSync(chainDir("t9"))).toBe(false);
  });

  it("gc reports database sweep failures by chain root without inventing a task", () => {
    database("t9");
    const rm = fs.rmSync;
    const spy = vi.spyOn(fs, "rmSync").mockImplementation((file, options) => {
      if (file === chainDir("t9")) throw new Error("sweep denied");
      return rm(file, options);
    });
    try {
      const result = eng.gc();
      expect(result.failed).toEqual([{ chain_root_id: "t9", error: "opencode database: sweep denied" }]);
      expect(result.freed_bytes).toBe(0);
    } finally { spy.mockRestore(); }
  });

  it("reports chain enumeration errors and continues session retention after task purging", () => {
    seed("t1");
    writeTaskState(db, "t1", "failed");
    expire("t1");
    insertSession(db, { id: "old-session", harness: null, model: null, effort: null,
      workspace_root: cwd, anchor: { machine_id: "other-host", pid: 1, start_time: "0" } });
    db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", "old-session");
    fs.mkdirSync(path.join(home, "vendors", "opencode", "chains"), { recursive: true });
    const spy = vi.spyOn(fs, "readdirSync").mockImplementationOnce(() => { throw new Error("enumeration denied"); });
    try {
      const result = eng.gc();
      expect(result.removed).toBe(1);
      expect(getTask(db, "t1")).toBeUndefined();
      expect(result.failed).toEqual([{ sweep: "opencode_databases", error: "opencode database: enumeration denied" }]);
      expect(getSession(db, "old-session")).toBeUndefined();
    } finally { spy.mockRestore(); }
  });

  it("reports a non-directory chains path as a sweep failure", () => {
    fs.mkdirSync(path.join(home, "vendors", "opencode"), { recursive: true });
    fs.writeFileSync(path.join(home, "vendors", "opencode", "chains"), "not a directory");
    expect(eng.gc().failed).toEqual([{ sweep: "opencode_databases", error: expect.stringContaining("ENOTDIR") }]);
  });

  it("backfills a chain whose first attempt was already purged", () => {
    seed("t1"); seed("t2", "t1"); seed("t3", "t2");
    db.prepare("DELETE FROM tasks WHERE id = ?").run("t1");
    db.exec(`DROP TABLE task_attempt_roots; PRAGMA user_version = ${SCHEMA_VERSION - 2}`);
    db.close();
    db = openDatabase(homePaths(home));
    expect(db.prepare("SELECT task_id, root_id FROM task_attempt_roots ORDER BY task_id").all()).toEqual([
      { task_id: "t2", root_id: "t1" }, { task_id: "t3", root_id: "t1" },
    ]);
  });

  it("original, stall answer, resumed fix and fresh fix use one database after root gc", async () => {
    const root = eng.delegate({
      prompt: "brief", vendor: "opencode", profile: null, model: "test-model", effort: null,
      name: null, orchestratorSessionId: "test-session", cwd, useWorktree: false,
      baseRef: null, sandbox: "full", network: true, answerTimeoutMs: null,
      reportSchema: null, contexts: [], runner: null, size: null, difficulty: null, type: null,
    });
    await failed(root.id);
    writeTaskState(db, root.id, "stalled");
    eng.answer(root.id, "continue");
    await failed(root.id);
    const fix = await eng.fix({ parentRef: root.id, prompt: "fix", fresh: false, orchestratorSessionId: "test-session" });
    await failed(fix.id);
    expire(root.id);
    eng.gc();
    expect(getTask(db, root.id)).toBeUndefined();
    const fresh = await eng.fix({ parentRef: fix.id, prompt: "fresh", fresh: true, orchestratorSessionId: "test-session" });
    await failed(fresh.id);
    const launches = spawns();
    expect(launches).toHaveLength(4);
    expect(launches.map((s) => s.db)).toEqual(Array(4).fill(path.join(chainDir(root.id), "opencode.db")));
    expect(launches[1]!.argv).toContain("-s");
    expect(launches[2]!.argv).toContain("-s");
    expect(launches[3]!.argv).not.toContain("-s");
  });

  it("legacy answer preserves configured OPENCODE_DB and writes diag.log", async () => {
    seed("t1");
    writeTaskState(db, "t1", "stalled", { session_id: "ses_legacy" });
    const prior = process.env.OPENCODE_DB;
    process.env.OPENCODE_DB = "ignored-parent.db";
    try {
      eng.answer("t1", "continue");
      await failed("t1");
    } finally {
      if (prior === undefined) delete process.env.OPENCODE_DB;
      else process.env.OPENCODE_DB = prior;
    }
    expect(spawns()[0]!.db).toBe("operator-config.db");
    expect(await diagnostics("t1")).toMatch(/legacy.*operator-config.db/);
  });

  it("gc retains a chain through live and recent attempts, then removes db/WAL/SHM after its last row", () => {
    seed("t1");
    seed("t2", "t1");
    seed("t3", "t2");
    const file = database("t1");
    writeTaskState(db, "t1", "failed");
    expire("t1");
    eng.gc({ dryRun: true });
    expect(getTask(db, "t1")).toBeDefined();
    expect(fs.existsSync(file)).toBe(true);
    eng.gc();
    expect(getTask(db, "t1")).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
    writeTaskState(db, "t2", "completed", { completed_at: new Date().toISOString() });
    writeTaskState(db, "t3", "stalled");
    eng.gc();
    expect(fs.existsSync(file)).toBe(true);
    expire("t2");
    eng.gc();
    expect(getTask(db, "t2")).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
    writeTaskState(db, "t3", "cancelled");
    expire("t3");
    eng.gc();
    expect(getTask(db, "t3")).toBeUndefined();
    expect(fs.existsSync(chainDir("t1"))).toBe(false);
  });

  it("backfills legacy chain roots before fresh fix, without migrating shared sessions", async () => {
    seed("t1");
    seed("t2", "t1");
    seed("t3", "t2");
    writeTaskState(db, "t3", "failed", { session_id: "ses_legacy" });
    // Reproduce the pre-change task schema with an existing fix chain.
    db.exec(`DROP TABLE task_attempt_roots; PRAGMA user_version = ${SCHEMA_VERSION - 2}`);
    db.close();
    db = openDatabase(homePaths(home));
    eng = new TaskEngine(db, homePaths(home), new Map([["opencode", createOpencodeAdapter({})]]));
    eng.setHubPort(9);
    const fresh = await eng.fix({ parentRef: "t3", prompt: "fresh", fresh: true, orchestratorSessionId: "test-session" });
    await failed(fresh.id);
    expect(spawns()[0]!.db).toBe(path.join(chainDir("t1"), "opencode.db"));
    expect(getTask(db, "t3")?.session_id).toBe("ses_legacy");
  });

  it("legacy resumed fix keeps the configured database and diagnoses its fallback", async () => {
    seed("t1");
    writeTaskState(db, "t1", "failed", { session_id: "ses_legacy", completed_at: new Date().toISOString() });
    const fix = await eng.fix({ parentRef: "t1", prompt: "fix", fresh: false, orchestratorSessionId: "test-session" });
    await failed(fix.id);
    expect(spawns()[0]!.db).toBe("operator-config.db");
    expect(await diagnostics(fix.id)).toMatch(/legacy.*operator-config.db/);
  });

});
