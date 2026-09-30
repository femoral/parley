/** #405: task process groups contain vendors and their worker descendants. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { homePaths } from "@useparley/core";
import { createAdapterRegistrySync } from "../src/adapters/index.js";
import { getTask, insertRun, insertTask, listTasks, listTasksForRun, openDatabase, openDatabaseUpTo, SCHEMA_VERSION, updateTask, writeTaskState, type DatabaseHandle } from "../src/db.js";
import { DelegateError, TaskEngine } from "../src/engine.js";
import { withFakeAllowlist } from "./helpers.js";

let home: string;
let db: DatabaseHandle;
const engines: TaskEngine[] = [];
const dirs: string[] = [];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "parley-pgroup-"));
  db = openDatabase(homePaths(home));
  fs.writeFileSync(path.join(home, "parley.json"), JSON.stringify(withFakeAllowlist({})));
  process.env.PARLEY_FAKE_VENDOR_BIN = fileURLToPath(new URL("../../cli/tests/fake-vendor.mjs", import.meta.url));
});

afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.killChildren();
  for (const dir of dirs.splice(0)) {
    for (const name of ["worker.pid", "vendor.pid"]) {
      try { process.kill(Number(fs.readFileSync(path.join(dir, name), "utf8")), "SIGKILL"); } catch { /* gone */ }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (db.isOpen) db.close();
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.PARLEY_FAKE_VENDOR_BIN;
  delete process.env.PARLEY_REPORT_ACCEPTED_FALLBACK_MS;
});

function engine(adapters = createAdapterRegistrySync(process.env)): TaskEngine {
  const eng = new TaskEngine(db, homePaths(home), adapters);
  eng.setHubPort(9);
  engines.push(eng);
  return eng;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for vendor");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function live(pid: number): boolean {
  try {
    const stat = execFileSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" }).trim();
    return stat !== "" && !stat.startsWith("Z");
  } catch { return false; }
}

async function delegate(eng: TaskEngine, ignoreTerm = false, existingCwd?: string) {
  const cwd = existingCwd ?? fs.mkdtempSync(path.join(os.tmpdir(), "parley-worker-"));
  if (!existingCwd) dirs.push(cwd);
  for (const name of ["worker.pid", "vendor.pid", "worker.log"]) {
    fs.rmSync(path.join(cwd, name), { force: true });
  }
  fs.writeFileSync(path.join(cwd, ".fake-vendor.json"), JSON.stringify([
    ...(ignoreTerm ? [{ ignore_sigterm: true }] : []),
    { emit: { type: "session", session_id: "group-session" } },
    { start_worker: true }, { sleep: 60_000 },
  ]));
  const row = eng.delegate({
    prompt: "spawn worker", vendor: "fake", profile: null, model: null, effort: null,
    name: null, orchestratorSessionId: "orch", cwd, useWorktree: false,
    baseRef: null, sandbox: null, network: null, answerTimeoutMs: 50,
    reportSchema: null, contexts: [], runner: null, size: null, difficulty: null, type: null,
  });
  await waitFor(() => fs.existsSync(path.join(cwd, "worker.log")));
  return { row, cwd, vendor: Number(fs.readFileSync(path.join(cwd, "vendor.pid"))), worker: Number(fs.readFileSync(path.join(cwd, "worker.pid"))) };
}

it("cancel waits for workers after the vendor exits on SIGTERM and stops their writes", async () => {
  const eng = engine();
  const task = await delegate(eng);
  const cancelled = await eng.cancel(task.row.id);
  expect(cancelled.state).toBe("cancelled");
  expect(getTask(db, task.row.id)!.process_group_id).toBeNull();
  expect(live(task.vendor)).toBe(false);
  expect(live(task.worker)).toBe(false);
  expect(fs.readFileSync(path.join(home, "tasks", task.row.id, "diag.log"), "utf8"))
    .not.toContain("outlived vendor");
  const size = fs.statSync(path.join(task.cwd, "worker.log")).size;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(fs.statSync(path.join(task.cwd, "worker.log")).size).toBe(size);
});

it("cancel escalates when the vendor ignores SIGTERM", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  await eng.cancel(task.row.id);
  expect(live(task.vendor)).toBe(false);
  expect(live(task.worker)).toBe(false);
});

it("report fallback waits for workers before completing and permits a non-overlapping resumed fix (#410)", async () => {
  process.env.PARLEY_REPORT_ACCEPTED_FALLBACK_MS = "50";
  const eng = engine();
  const task = await delegate(eng);
  const report = { summary: "accepted result", outcome: "success", files_changed: [] };
  expect(eng.submitReport(task.row.id, report)).toBeNull();
  const accepted = getTask(db, task.row.id)!.report;
  await new Promise((resolve) => setTimeout(resolve, 200));
  // The leader exits on SIGTERM, but its worker keeps writing until SIGKILL.
  expect(getTask(db, task.row.id)!.state).toBe("running");
  expect(live(task.vendor)).toBe(false);
  expect(live(task.worker)).toBe(true);
  await waitFor(() => getTask(db, task.row.id)!.state === "completed");
  expect(live(task.worker)).toBe(false);
  expect(getTask(db, task.row.id)!.process_group_id).toBeNull();
  expect(getTask(db, task.row.id)!.report).toBe(accepted);
  expect(eng.hasLiveChild(task.row.id)).toBe(false);
  fs.writeFileSync(path.join(task.cwd, ".fake-vendor.resume.json"), JSON.stringify([
    { emit: { type: "message", text: "resumed after parent exit" } }, { sleep: 60_000 },
  ]));
  const fixed = await eng.fix({ parentRef: task.row.id, prompt: "continue" });
  expect(fixed.resumed).toBe(1);
  await waitFor(() => getTask(db, fixed.id)!.state === "running");
  expect(live(task.vendor)).toBe(false);
  expect(live(task.worker)).toBe(false);
  await eng.cancel(fixed.id);
});

it("report fallback still completes when its group stop throws (#410)", async () => {
  process.env.PARLEY_REPORT_ACCEPTED_FALLBACK_MS = "50";
  const eng = engine();
  const task = await delegate(eng);
  const stop = vi.spyOn(eng as unknown as { stopChild: (id: string) => Promise<void> }, "stopChild")
    .mockRejectedValueOnce(new Error("group stop exploded"));
  try {
    const report = { summary: "accepted result", outcome: "success", files_changed: [] };
    expect(eng.submitReport(task.row.id, report)).toBeNull();
    await waitFor(() => getTask(db, task.row.id)!.state === "completed");
    expect(JSON.parse(getTask(db, task.row.id)!.report!)).toEqual(report);
    const diag = fs.readFileSync(path.join(home, "tasks", task.row.id, "diag.log"), "utf8");
    expect(diag).toContain("report fallback stop could not be verified: group stop exploded");
  } finally {
    stop.mockRestore();
  }
});

it("report fallback escalates a SIGTERM-resistant vendor and completes within the stop deadline (#410)", async () => {
  process.env.PARLEY_REPORT_ACCEPTED_FALLBACK_MS = "50";
  const eng = engine();
  const task = await delegate(eng, true);
  const start = Date.now();
  const report = { summary: "accepted result", outcome: "success", files_changed: [] };
  expect(eng.submitReport(task.row.id, report)).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(getTask(db, task.row.id)!.state).toBe("running");
  expect(live(task.vendor)).toBe(true);
  await waitFor(() => getTask(db, task.row.id)!.state === "completed");
  expect(Date.now() - start).toBeLessThan(5_000);
  expect(live(task.vendor)).toBe(false);
  expect(live(task.worker)).toBe(false);
  expect(JSON.parse(getTask(db, task.row.id)!.report!)).toEqual(report);
});

it.each([false, true])("report fallback records survivors and fix refuses without creating an attempt (fresh=%s, #410)", async (fresh) => {
  process.env.PARLEY_REPORT_ACCEPTED_FALLBACK_MS = "50";
  const eng = engine();
  const task = await delegate(eng, true);
  const kill = process.kill.bind(process);
  // OS boundary: leave real fake-vendor processes alive past the kill deadline.
  const signals = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid === -task.vendor && signal !== 0) return true;
    return kill(pid, signal);
  });
  try {
    const start = Date.now();
    const report = { summary: "accepted result", outcome: "success", files_changed: [] };
    expect(eng.submitReport(task.row.id, report)).toBeNull();
    await waitFor(() => getTask(db, task.row.id)!.state === "completed");
    expect(Date.now() - start).toBeLessThan(5_000);
    expect(live(task.vendor)).toBe(true);
    expect(live(task.worker)).toBe(true);
    expect(eng.hasLiveChild(task.row.id)).toBe(true);
    expect(JSON.parse(getTask(db, task.row.id)!.report!)).toEqual(report);
    const diag = fs.readFileSync(path.join(home, "tasks", task.row.id, "diag.log"), "utf8");
    expect(diag).toContain("after stop deadline");
    expect(diag).toContain(`process group ${task.vendor}`);
    expect(diag).toContain(String(task.worker));
    const before = listTasks(db);
    await expect(eng.fix({ parentRef: task.row.id, prompt: "retry", fresh }))
      .rejects.toThrow(DelegateError);
    await expect(eng.fix({ parentRef: task.row.id, prompt: "retry", fresh }))
      .rejects.toThrow(`workspace reuse blocked by task ${task.row.id}: process group ${task.vendor}`);
    expect(listTasks(db)).toEqual(before);
  } finally {
    signals.mockRestore();
  }
});

it("answer-timeout kills workers even after their vendor exits", async () => {
  const eng = engine();
  const task = await delegate(eng);
  const answer = await eng.askOrchestrator(task.row.id, "wait for an answer");
  expect(answer).toHaveProperty("error");
  await waitFor(() => !live(task.worker));
  expect(getTask(db, task.row.id)!.state).toBe("stalled");
});

it("shutdown kills every vendor and its workers", async () => {
  const eng = engine();
  const first = await delegate(eng, true);
  const second = await delegate(eng, true);
  await eng.killChildren();
  expect(live(first.vendor)).toBe(false);
  expect(live(first.worker)).toBe(false);
  expect(live(second.vendor)).toBe(false);
  expect(live(second.worker)).toBe(false);
});

it("cancelling one group leaves another vendor and its workers alive", async () => {
  const eng = engine();
  const first = await delegate(eng);
  const second = await delegate(eng);
  await eng.cancel(first.row.id);
  expect(live(first.worker)).toBe(false);
  expect(live(second.vendor)).toBe(true);
  expect(live(second.worker)).toBe(true);
  const size = fs.statSync(path.join(second.cwd, "worker.log")).size;
  await waitFor(() => fs.statSync(path.join(second.cwd, "worker.log")).size > size);
});


it.each([false, true])("cancel reports survivors and fix waits for emptiness (fresh=%s)", async (fresh) => {
  const eng = engine();
  const task = await delegate(eng, true);
  const kill = process.kill.bind(process);
  // OS boundary: simulate unkillable members by dropping this group's signals.
  const signals = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid === -task.vendor && signal !== 0) return true;
    return kill(pid, signal);
  });
  try {
    const start = Date.now();
    const cancelled = await eng.cancel(task.row.id);
    expect(Date.now() - start).toBeLessThan(5_000);
    expect(cancelled.state).toBe("cancelled");
    expect(live(task.worker)).toBe(true);
    const diag = fs.readFileSync(path.join(home, "tasks", task.row.id, "diag.log"), "utf8");
    expect(diag).toContain("after stop deadline");
    expect(diag).toContain(`process group ${task.vendor}`);
    expect(diag).toContain(String(task.vendor));
    expect(diag).toContain(String(task.worker));
    expect(getTask(db, task.row.id)!.session_id).toBe("group-session");
    await expect(eng.fix({ parentRef: task.row.id, prompt: "try again", fresh }))
      .rejects.toThrow(`workspace reuse blocked by task ${task.row.id}: process group ${task.vendor}`);
  } finally {
    signals.mockRestore();
  }
  await eng.killChildren();
  // A successor owns new children; the old group is now empty.
  const successor = engine();
  fs.writeFileSync(path.join(task.cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
  const fixed = await successor.fix({ parentRef: task.row.id, prompt: "try again", fresh });
  expect(fixed.resumed).toBe(fresh ? 0 : 1);
  await waitFor(() => getTask(db, fixed.id)?.state === "running");
  if (!fresh) {
    const vendorLog = path.join(home, "tasks", fixed.id, "vendor.jsonl");
    await waitFor(() => fs.existsSync(vendorLog) && fs.readFileSync(vendorLog, "utf8").includes('"type":"resumed"'));
  }
  await successor.cancel(fixed.id);
});


it("migrates existing tasks with a null group and persists subsequent group IDs", () => {
  const paths = homePaths(path.join(home, "before-process-groups"));
  const old = openDatabaseUpTo(paths, SCHEMA_VERSION - 1);
  old.exec(`INSERT INTO tasks (id, state, created_at, updated_at)
    VALUES ('t1', 'failed', '2026-01-01', '2026-01-01')`);
  old.close();
  const migrated = openDatabase(paths);
  expect(getTask(migrated, "t1")!.process_group_id).toBeNull();
  updateTask(migrated, "t1", { process_group_id: 12345 });
  migrated.close();
  const reopened = openDatabase(paths);
  expect(getTask(reopened, "t1")!.process_group_id).toBe(12345);
  reopened.close();
});


it("fix checks every earlier attempt in its chain, not just its parent", async () => {
  const eng = engine();
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const otherRow = await eng.fix({ parentRef: parent.row.id, prompt: "earlier retry", fresh: true });
  await waitFor(() => getTask(db, otherRow.id)!.state === "running");
  const other = { row: otherRow, vendor: getTask(db, otherRow.id)!.process_group_id! };
  await expect(eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true }))
    .rejects.toThrow(`workspace reuse blocked by task ${other.row.id}: process group ${other.vendor}`);
  await eng.cancel(other.row.id);
  const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true });
  await waitFor(() => getTask(db, fixed.id)?.state === "running");
  await eng.cancel(fixed.id);
});

it.each([false, true])("fix checks live attempts even in a different workspace without spending budget (fresh=%s, #410)", async (fresh) => {
  const eng = engine();
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  // A chain can retain groups in an older workspace after checkout recreation.
  const earlierCwd = fs.mkdtempSync(path.join(os.tmpdir(), "parley-earlier-workspace-"));
  dirs.push(earlierCwd);
  fs.copyFileSync(path.join(parent.cwd, ".fake-vendor.json"), path.join(earlierCwd, ".fake-vendor.json"));
  updateTask(db, parent.row.id, { cwd: earlierCwd });
  const earlierRow = await eng.fix({ parentRef: parent.row.id, prompt: "earlier retry", fresh: true });
  updateTask(db, parent.row.id, { cwd: parent.cwd });
  await waitFor(() => fs.existsSync(path.join(earlierCwd, "worker.log")));
  const earlier = { row: earlierRow, vendor: getTask(db, earlierRow.id)!.process_group_id! };
  const before = listTasks(db);
  await expect(eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh }))
    .rejects.toThrow(`workspace reuse blocked by task ${earlier.row.id}: process group ${earlier.vendor}`);
  expect(listTasks(db)).toEqual(before);
  await eng.cancel(earlier.row.id);
  fs.writeFileSync(path.join(parent.cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
  const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh });
  expect(fixed.resumed).toBe(fresh ? 0 : 1);
  await waitFor(() => getTask(db, fixed.id)!.state === "running");
  await eng.cancel(fixed.id);
});

it.each([false, true])("fix reserves the whole chain while another workspace prepares a vendor (fresh=%s, #410)", async (fresh) => {
  const adapters = createAdapterRegistrySync(process.env);
  const fake = adapters.get("fake")!;
  const eng = engine(adapters);
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const earlierCwd = fs.mkdtempSync(path.join(os.tmpdir(), "parley-preparing-workspace-"));
  dirs.push(earlierCwd);
  fs.copyFileSync(path.join(parent.cwd, ".fake-vendor.json"), path.join(earlierCwd, ".fake-vendor.json"));
  updateTask(db, parent.row.id, { cwd: earlierCwd });
  const earlier = await eng.fix({ parentRef: parent.row.id, prompt: "earlier retry", fresh: true });
  updateTask(db, parent.row.id, { cwd: parent.cwd });
  await waitFor(() => fs.existsSync(path.join(earlierCwd, "worker.log")));
  await eng.cancel(earlier.id);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let preparing = false;
  adapters.set("fake", { ...fake, prepare: async (...args) => {
    preparing = true;
    await held;
    return fake.prepare(...args);
  } });
  const winner = await eng.fix({ parentRef: earlier.id, prompt: "held preparation", fresh: true });
  try {
    await waitFor(() => preparing);
    const before = listTasks(db);
    await expect(eng.fix({ parentRef: parent.row.id, prompt: "competing retry", fresh }))
      .rejects.toThrow(`workspace reuse blocked by task ${winner.id}: vendor spawn is in progress`);
    expect(listTasks(db)).toEqual(before);
  } finally {
    release();
  }
  await waitFor(() => getTask(db, winner.id)!.state === "running");
  await eng.cancel(winner.id);
});

it("fix permits an unrelated live task sharing its directory", async () => {
  const eng = engine();
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const unrelated = await delegate(eng, false, parent.cwd);
  const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true });
  await waitFor(() => getTask(db, fixed.id)!.state === "running");
  expect(live(unrelated.vendor)).toBe(true);
  expect(live(unrelated.worker)).toBe(true);
  await eng.cancel(fixed.id);
  await eng.cancel(unrelated.row.id);
});


it("shutdown leaves unrelated terminal groups and a successor engine's vendors alive", async () => {
  const first = engine();
  const old = await delegate(first);
  await first.cancel(old.row.id);
  const unrelated = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  try {
    updateTask(db, old.row.id, { process_group_id: unrelated.pid! });
    const successor = engine();
    const next = await delegate(successor);
    await first.killChildren();
    expect(live(unrelated.pid!)).toBe(true);
    expect(live(next.vendor)).toBe(true);
    expect(live(next.worker)).toBe(true);
  } finally {
    process.kill(-unrelated.pid!, "SIGKILL");
  }
});


it("concurrent cancels publish one cancelled event and reject the second caller", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  const since = eng.currentSeq();
  const results = await Promise.allSettled([eng.cancel(task.row.id), eng.cancel(task.row.id)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  expect(rejected.reason).toBeInstanceOf(DelegateError);
  expect(rejected.reason.message).toBe(`task ${task.row.id} is already cancelled`);
  const event = eng.peekEvent([task.row.id], since)!;
  expect(event.state).toBe("cancelled");
  expect(eng.peekEvent([task.row.id], event.seq)).toBeNull();
});


it("cancel still escalates when process enumeration is unavailable", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  const readdir = fs.promises.readdir.bind(fs.promises);
  const enumeration = vi.spyOn(fs.promises, "readdir").mockImplementation(((dir: string, ...args: unknown[]) => {
    if (dir === "/proc") return Promise.reject(new Error("enumeration unavailable"));
    return Reflect.apply(readdir, fs.promises, [dir, ...args]);
  }) as typeof fs.promises.readdir);
  try {
    writeTaskState(db, task.row.id, "failed");
    await expect(eng.fix({ parentRef: task.row.id, prompt: "retry", fresh: true }))
      .rejects.toThrow(`workspace reuse blocked by task ${task.row.id}: process group ${task.vendor}`);
    writeTaskState(db, task.row.id, "running");
    expect((await eng.cancel(task.row.id)).state).toBe("cancelled");
    if (process.platform === "linux") expect(enumeration).toHaveBeenCalledWith("/proc");
    expect(live(task.vendor)).toBe(false);
    expect(live(task.worker)).toBe(false);
  } finally {
    enumeration.mockRestore();
  }
});


it("answer refuses to overwrite a stalled task's surviving group", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  writeTaskState(db, task.row.id, "stalled");
  const kill = process.kill.bind(process);
  const signals = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid === -task.vendor && signal !== 0) return true;
    return kill(pid, signal);
  });
  try {
    await expect(eng.answer(task.row.id, "continue"))
      .rejects.toThrow(`task ${task.row.id}: process group ${task.vendor} still has live members`);
    expect(getTask(db, task.row.id)!.process_group_id).toBe(task.vendor);
    expect(getTask(db, task.row.id)!.state).toBe("stalled");
    expect(live(task.worker)).toBe(true);
  } finally {
    signals.mockRestore();
  }
});


function run(state: "running" | "failed" = "running"): string {
  return insertRun(db, {
    id: "r1", workflow: "test", version: 1, type: "other", workspace: "scratch",
    repo: null, current_node: null, state,
  }).id;
}

it("cancelRun cleans up stalled leftovers before refusing an already failed run", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  const runId = run("failed");
  db.prepare("UPDATE tasks SET run_id = ? WHERE id = ?").run(runId, task.row.id);
  writeTaskState(db, task.row.id, "stalled");
  await expect(eng.cancelRun(runId)).rejects.toThrow(`run ${runId} is already failed`);
  expect(getTask(db, task.row.id)!.state).toBe("cancelled");
  expect(live(task.worker)).toBe(false);
});

it("cancelRun waits for sibling stops even when a terminal sibling's stop fails", async () => {
  const eng = engine();
  const broken = await delegate(eng);
  await eng.cancel(broken.row.id);
  const slow = await delegate(eng, true);
  const runId = run();
  db.prepare("UPDATE tasks SET run_id = ? WHERE id = ?").run(runId, broken.row.id);
  updateTask(db, broken.row.id, { process_group_id: 0 });
  db.prepare("UPDATE tasks SET run_id = ? WHERE id = ?").run(runId, slow.row.id);
  try {
    expect((await eng.cancelRun(runId)).state).toBe("cancelled");
    expect(live(slow.worker)).toBe(false);
    expect(getTask(db, slow.row.id)!.state).toBe("cancelled");
    expect(fs.readFileSync(path.join(home, "tasks", broken.row.id, "diag.log"), "utf8"))
      .toContain("process group stop failed: invalid process group: 0");
  } finally {
    updateTask(db, broken.row.id, { process_group_id: null });
  }
});

it("task cancel racing cancelRun still emits only one cancelled event", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  const runId = run();
  db.prepare("UPDATE tasks SET run_id = ? WHERE id = ?").run(runId, task.row.id);
  const since = eng.currentSeq();
  const [cancelled, cancelledRun] = await Promise.all([eng.cancel(task.row.id), eng.cancelRun(runId)]);
  expect(cancelled.state).toBe("cancelled");
  expect(cancelledRun.state).toBe("cancelled");
  const event = eng.peekEvent([task.row.id], since)!;
  expect(event.state).toBe("cancelled");
  expect(eng.peekEvent([task.row.id], event.seq)).toBeNull();
});


it.each([false, true])("queued fix fails with the clean group guard message (fresh=%s)", async (fresh) => {
  fs.writeFileSync(path.join(home, "parley.json"), JSON.stringify(withFakeAllowlist({
    vendors: { fake: { maxConcurrent: 1 } },
  })));
  const eng = engine();
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const blocker = await delegate(eng);
  const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh });
  await waitFor(() => getTask(db, fixed.id)?.state === "queued");
  expect(fixed.resumed).toBe(fresh ? 0 : 1);
  // A surviving group becomes visible while the fix is waiting for its slot.
  const survivor = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  try {
    updateTask(db, parent.row.id, { process_group_id: survivor.pid! });
    await eng.cancel(blocker.row.id);
    await waitFor(() => getTask(db, fixed.id)?.state === "failed");
    expect(getTask(db, fixed.id)!.error).toBe(
      `workspace reuse blocked by task ${parent.row.id}: process group ${survivor.pid} still has live members`,
    );
  } finally {
    process.kill(-survivor.pid!, "SIGKILL");
    updateTask(db, parent.row.id, { process_group_id: null });
  }
});

it("cancel does not write a transition after the database closes during the stop", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  const cancelling = eng.cancel(task.row.id);
  db.close();
  await expect(cancelling).rejects.toThrow("cancellation interrupted by daemon shutdown");
  expect(live(task.vendor)).toBe(false);
  expect(live(task.worker)).toBe(false);
});

it("clears a persisted group when the child closes and its group is empty", async () => {
  const eng = engine();
  const task = await delegate(eng);
  process.kill(-task.vendor, "SIGKILL");
  await waitFor(() => getTask(db, task.row.id)!.state === "failed" &&
    getTask(db, task.row.id)!.process_group_id === null);
});

it.each([false, true])("only one queued fix starts when two workspace admissions are released together (fresh=%s)", async (fresh) => {
  const eng = engine();
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const configPath = path.join(home, "parley.json");
  fs.mkdirSync(path.join(parent.cwd, ".parley"), { recursive: true });
  fs.writeFileSync(path.join(parent.cwd, ".parley", "config.json"), JSON.stringify({ retry: { max: 2 } }));
  fs.writeFileSync(configPath, JSON.stringify(withFakeAllowlist({
    vendors: { fake: { maxConcurrent: 1 } },
  })));
  const blocker = await delegate(eng);
  fs.writeFileSync(path.join(parent.cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
  const first = await eng.fix({ parentRef: parent.row.id, prompt: "first retry", fresh });
  const second = await eng.fix({ parentRef: parent.row.id, prompt: "second retry", fresh });
  expect([first.state, second.state]).toEqual(["queued", "queued"]);
  fs.writeFileSync(configPath, JSON.stringify(withFakeAllowlist({
    vendors: { fake: { maxConcurrent: 3 } },
  })));
  eng.start();
  await waitFor(() => [first, second].every((task) =>
    ["running", "failed"].includes(getTask(db, task.id)!.state)));
  const rows = [first, second].map((task) => getTask(db, task.id)!);
  expect(rows.filter((task) => task.state === "running")).toHaveLength(1);
  const winner = rows.find((task) => task.state === "running")!;
  const loser = rows.find((task) => task.state === "failed")!;
  expect(loser.error).toMatch(new RegExp(`^workspace reuse blocked by task ${winner.id}:`));
  expect(fs.existsSync(path.join(home, "tasks", loser.id, "vendor.jsonl"))).toBe(false);
  const brief = fs.readFileSync(path.join(parent.cwd, ".parley", "TASK.md"), "utf8");
  expect(fresh ? brief.split("## Fix request\n").at(-1)!.trim() : brief.trim()).toBe(winner.prompt);
  const vendorLog = path.join(home, "tasks", winner.id, "vendor.jsonl");
  await waitFor(() => fs.existsSync(vendorLog) && fs.readFileSync(vendorLog, "utf8")
    .includes('"type":"hello"'));
  await eng.cancel(winner.id);
  await eng.cancel(blocker.row.id);
});

// This deterministic race holds the Linux /proc enumeration at the OS boundary.
it.skipIf(process.platform !== "linux")("answer preserves cancellation when cancel completes during the old-group check", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  writeTaskState(db, task.row.id, "stalled");
  fs.writeFileSync(path.join(task.cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
  const readdir = fs.promises.readdir.bind(fs.promises);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let checking = false;
  const enumeration = vi.spyOn(fs.promises, "readdir").mockImplementation((async (dir: string, ...args: unknown[]) => {
    if (dir === "/proc" && !checking) {
      checking = true;
      await held;
    }
    return Reflect.apply(readdir, fs.promises, [dir, ...args]);
  }) as typeof fs.promises.readdir);
  const answered = eng.answer(task.row.id, "continue").then(
    (row) => ({ row }), (error: unknown) => ({ error }),
  );
  try {
    await waitFor(() => checking);
    await eng.cancel(task.row.id);
    release();
    const result = await answered;
    expect(result).toHaveProperty("error", expect.any(DelegateError));
    expect(getTask(db, task.row.id)!.state).toBe("cancelled");
    expect(getTask(db, task.row.id)!.error).toBe("cancelled by parley cancel");
  } finally {
    release();
    await answered;
    enumeration.mockRestore();
  }
});

it("concurrent stalled answers resume once and reject the second caller without failing the new vendor", async () => {
  const eng = engine();
  const task = await delegate(eng, true);
  writeTaskState(db, task.row.id, "stalled");
  fs.writeFileSync(path.join(task.cwd, ".fake-vendor.resume.json"), JSON.stringify([
    { start_worker: true }, { sleep: 60_000 },
  ]));
  const answers = await Promise.allSettled([
    eng.answer(task.row.id, "first answer"), eng.answer(task.row.id, "second answer"),
  ]);
  expect(answers.filter((answer) => answer.status === "fulfilled")).toHaveLength(1);
  const rejected = answers.find((answer) => answer.status === "rejected") as PromiseRejectedResult;
  expect(rejected.reason).toBeInstanceOf(DelegateError);
  expect(rejected.reason.message).toBe(`task ${task.row.id} is already resuming`);
  await waitFor(() => getTask(db, task.row.id)!.state === "running" &&
    Number(fs.readFileSync(path.join(task.cwd, "vendor.pid"))) !== task.vendor);
  expect(getTask(db, task.row.id)!.error).toBeNull();
  expect(live(task.vendor)).toBe(false);
  expect(live(task.worker)).toBe(false);
  expect(live(getTask(db, task.row.id)!.process_group_id!)).toBe(true);
  await eng.cancel(task.row.id);
});

it("closing the original admission preserves an answer's resume ownership during preparation", async () => {
  const adapters = createAdapterRegistrySync(process.env);
  const fake = adapters.get("fake")!;
  let preparing = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  adapters.set("fake", { ...fake, resume: async (...args) => {
    preparing = true;
    await held;
    return fake.resume(...args);
  } });
  const eng = engine(adapters);
  const parent = await delegate(eng, true);
  await eng.cancel(parent.row.id);
  for (const name of ["worker.pid", "vendor.pid", "worker.log"]) {
    fs.rmSync(path.join(parent.cwd, name), { force: true });
  }
  const row = await eng.fix({ parentRef: parent.row.id, prompt: "earlier retry", fresh: true });
  await waitFor(() => getTask(db, row.id)!.session_id !== null &&
    fs.existsSync(path.join(parent.cwd, "worker.log")));
  const task = {
    row, cwd: parent.cwd,
    vendor: Number(fs.readFileSync(path.join(parent.cwd, "vendor.pid"))),
    worker: Number(fs.readFileSync(path.join(parent.cwd, "worker.pid"))),
  };
  fs.writeFileSync(path.join(task.cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
  await waitFor(() => getTask(db, task.row.id)!.session_id !== null);
  await eng.askOrchestrator(task.row.id, "wait for an answer");
  expect(getTask(db, task.row.id)!.state).toBe("stalled");
  expect(live(task.vendor)).toBe(true);
  // Register the answer while the timeout's group stop still waits for SIGKILL.
  const answered = eng.answer(task.row.id, "continue");
  process.kill(-task.vendor, "SIGKILL");
  try {
    await answered;
    await waitFor(() => preparing && !live(task.vendor) && !live(task.worker));
    await expect(eng.answer(task.row.id, "another answer"))
      .rejects.toThrow(`task ${task.row.id} is already resuming`);
    await expect(eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true }))
      .rejects.toThrow(`workspace reuse blocked by task ${task.row.id}: vendor spawn is in progress`);
  } finally {
    release();
    await answered;
  }
  await waitFor(() => getTask(db, task.row.id)!.state === "running");
  expect(getTask(db, task.row.id)!.error).toBeNull();
  expect(live(getTask(db, task.row.id)!.process_group_id!)).toBe(true);
  await eng.cancel(task.row.id);
});

it("runner events still append and extract metadata during graceful shutdown", async () => {
  const eng = engine();
  const task = insertTask(db, {
    id: "t1", name: null, vendor: "fake", model: null, effort: null, profile: null,
    runner: "gpu", repo: null, cwd: home, prompt: "remote task", orchestrator_session_id: "orch",
    worktree: null, branch: null, base_sha: null, sandbox: "workspace", network: true,
    answer_timeout_ms: null, report_schema: null, size: null, difficulty: null, type: "other",
  });
  writeTaskState(db, task.id, "running");
  const stopping = eng.killChildren();
  const lines = [
    JSON.stringify({ type: "session", session_id: "remote-session" }),
    JSON.stringify({ type: "usage", input_tokens: 12 }),
    "opaque trailing event",
  ];
  eng.processRunnerEvents(task.id, "gpu", lines);
  expect(fs.readFileSync(path.join(home, "tasks", task.id, "vendor.jsonl"), "utf8"))
    .toBe(`${lines.join("\n")}\n`);
  expect(getTask(db, task.id)!.session_id).toBe("remote-session");
  expect(JSON.parse(getTask(db, task.id)!.usage!)).toEqual({ input_tokens: 12 });
  await stopping;
});

it("simultaneous fix calls reject workspace contention with the blocking attempt", async () => {
  const eng = engine();
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const results = await Promise.allSettled([
    eng.fix({ parentRef: parent.row.id, prompt: "first retry", fresh: true }),
    eng.fix({ parentRef: parent.row.id, prompt: "second retry", fresh: true }),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  const winner = (results.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<ReturnType<typeof getTask>>).value!;
  const loser = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
  expect(loser.reason).toBeInstanceOf(DelegateError);
  expect(loser.reason.message).toBe(`workspace reuse blocked by task ${winner.id}: vendor spawn is in progress`);
  await waitFor(() => getTask(db, winner.id)!.state === "running");
  await eng.cancel(winner.id);
});

it("a stalled answer holds its workspace through adapter preparation and releases it after failure", async () => {
  const adapters = createAdapterRegistrySync(process.env);
  const fake = adapters.get("fake")!;
  let preparing = false;
  let rejectPreparation!: (error: Error) => void;
  const held = new Promise<never>((_, reject) => { rejectPreparation = reject; });
  adapters.set("fake", { ...fake, resume: () => { preparing = true; return held; } });
  const eng = engine(adapters);
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const stalled = { row: await eng.fix({ parentRef: parent.row.id, prompt: "earlier retry", fresh: true }) };
  await waitFor(() => getTask(db, stalled.row.id)!.state === "running" &&
    getTask(db, stalled.row.id)!.session_id !== null);
  await eng.cancel(stalled.row.id);
  writeTaskState(db, stalled.row.id, "stalled");
  try {
    await eng.answer(stalled.row.id, "continue");
    expect(preparing).toBe(true);
    await expect(eng.answer(stalled.row.id, "another answer"))
      .rejects.toThrow(`task ${stalled.row.id} is already resuming`);
    await expect(eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true }))
      .rejects.toThrow(`workspace reuse blocked by task ${stalled.row.id}: vendor spawn is in progress`);
  } finally {
    rejectPreparation(new Error("fake resume preparation failed"));
  }
  await waitFor(() => getTask(db, stalled.row.id)!.state === "failed");
  const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true });
  await waitFor(() => getTask(db, fixed.id)!.state === "running");
  await eng.cancel(fixed.id);
});

it("an adapter error resembling the workspace guard retains its crash diagnosis", async () => {
  const adapters = createAdapterRegistrySync(process.env);
  const fake = adapters.get("fake")!;
  const eng = engine(adapters);
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  const message = "workspace reuse blocked by task fake: adapter-specific failure";
  adapters.set("fake", { ...fake, prepare: () => Promise.reject(new DelegateError(message)) });
  const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true });
  await waitFor(() => getTask(db, fixed.id)!.state === "failed");
  expect(getTask(db, fixed.id)!.error).toBe(`task runner crashed: DelegateError: ${message}`);
  adapters.set("fake", fake);
  const retry = await eng.fix({ parentRef: fixed.id, prompt: "retry preparation", fresh: true });
  await waitFor(() => getTask(db, retry.id)!.state === "running");
  await eng.cancel(retry.id);
});

it("an immediate fix reserves its workspace until the prepared vendor group is persisted", async () => {
  const adapters = createAdapterRegistrySync(process.env);
  const fake = adapters.get("fake")!;
  const eng = engine(adapters);
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  adapters.set("fake", { ...fake, prepare: async (...args) => {
    await held;
    return fake.prepare(...args);
  } });
  let fixed;
  try {
    fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true });
    expect(getTask(db, fixed.id)!.process_group_id).toBeNull();
    await expect(eng.fix({ parentRef: parent.row.id, prompt: "competing retry", fresh: true }))
      .rejects.toThrow(`workspace reuse blocked by task ${fixed.id}: vendor spawn is in progress`);
  } finally {
    release();
  }
  await waitFor(() => getTask(db, fixed.id)!.state === "running");
  const pgid = getTask(db, fixed.id)!.process_group_id;
  await expect(eng.fix({ parentRef: parent.row.id, prompt: "competing retry", fresh: true }))
    .rejects.toThrow(`workspace reuse blocked by task ${fixed.id}: process group ${pgid}`);
  await eng.cancel(fixed.id);
});

it("a plain delegate sharing cwd still starts while a fix is preparing", async () => {
  const adapters = createAdapterRegistrySync(process.env);
  const fake = adapters.get("fake")!;
  const eng = engine(adapters);
  const parent = await delegate(eng);
  await eng.cancel(parent.row.id);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let preparing = false;
  adapters.set("fake", { ...fake, prepare: async (...args) => {
    if (!preparing) {
      preparing = true;
      await held;
    }
    return fake.prepare(...args);
  } });
  const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "retry", fresh: true });
  try {
    const plain = await delegate(eng, false, parent.cwd);
    expect(getTask(db, plain.row.id)!.state).toBe("running");
    await eng.cancel(plain.row.id);
  } finally {
    release();
  }
  await waitFor(() => getTask(db, fixed.id)!.state === "running");
  await eng.cancel(fixed.id);
});

it("answering a stalled task only stops its own group in a shared cwd", async () => {
  const eng = engine();
  const stalled = await delegate(eng);
  await eng.cancel(stalled.row.id);
  writeTaskState(db, stalled.row.id, "stalled");
  const unrelated = await delegate(eng, false, stalled.cwd);
  fs.writeFileSync(path.join(stalled.cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
  await eng.answer(stalled.row.id, "continue");
  await waitFor(() => getTask(db, stalled.row.id)!.state === "running");
  expect(live(unrelated.vendor)).toBe(true);
  expect(live(unrelated.worker)).toBe(true);
  await eng.cancel(stalled.row.id);
  await eng.cancel(unrelated.row.id);
});

it("read-only fan-out siblings start while another sibling's answer is preparing", async () => {
  const workflowDir = path.join(home, "workflows", "shared-review");
  fs.mkdirSync(path.join(workflowDir, "prompts"), { recursive: true });
  fs.writeFileSync(path.join(workflowDir, "prompts", "review.md"), "Review the brief.");
  fs.writeFileSync(path.join(workflowDir, "workflow.json"), JSON.stringify({
    id: "shared-review", version: 1, type: "other", workspace: "scratch",
    inputs: {}, outputs: {}, nodes: [{
      id: "review", kind: "step", sandbox: "read-only", vendor: "fake",
      prompt: "prompts/review.md", slots: { a: {}, b: {} }, in: {}, out: {},
    }],
  }));
  const adapters = createAdapterRegistrySync(process.env);
  const fake = adapters.get("fake")!;
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  let releaseResume!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
  const resumeGate = new Promise<void>((resolve) => { releaseResume = resolve; });
  let preparations = 0;
  let resuming = false;
  adapters.set("fake", { ...fake,
    prepare: async (...args) => {
      await (preparations++ === 0 ? firstGate : secondGate);
      return fake.prepare(...args);
    },
    resume: async (...args) => {
      resuming = true;
      await resumeGate;
      return fake.resume(...args);
    },
  });
  const eng = engine(adapters);
  const result = eng.startRun({ workflow: "shared-review", cwd: home });
  if (result.kind !== "ok") expect.fail(JSON.stringify(result));
  const tasks = listTasksForRun(db, result.run.id);
  expect(tasks).toHaveLength(2);
  expect(tasks[0]!.cwd).toBe(tasks[1]!.cwd);
  const cwd = tasks[0]!.cwd!;
  fs.writeFileSync(path.join(cwd, ".fake-vendor.json"), JSON.stringify([
    { emit: { type: "session", session_id: "review-session" } }, { sleep: 60_000 },
  ]));
  fs.writeFileSync(path.join(cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
  try {
    await waitFor(() => preparations === 2);
    releaseFirst();
    await waitFor(() => getTask(db, tasks[0]!.id)!.session_id !== null);
    await eng.cancel(tasks[0]!.id);
    writeTaskState(db, tasks[0]!.id, "stalled");
    await eng.answer(tasks[0]!.id, "continue review");
    expect(resuming).toBe(true);
    releaseSecond();
    await waitFor(() => getTask(db, tasks[1]!.id)!.state === "running");
    expect(getTask(db, tasks[1]!.id)!.error).toBeNull();
    releaseResume();
    await waitFor(() => getTask(db, tasks[0]!.id)!.state === "running");
    await eng.cancelRun(result.run.id);
  } finally {
    releaseFirst();
    releaseSecond();
    releaseResume();
  }
});

it.each(["fresh fix", "resumed fix", "answer resume", "answer fresh"])(
  "cancelling pending %s releases the workspace before preparation settles", async (mode) => {
    const adapters = createAdapterRegistrySync(process.env);
    const fake = adapters.get("fake")!;
    const eng = engine(adapters);
    const parent = await delegate(eng);
    await eng.cancel(parent.row.id);
    fs.writeFileSync(path.join(parent.cwd, ".fake-vendor.resume.json"), JSON.stringify([{ sleep: 60_000 }]));
    let releaseOld!: () => void;
    let releaseReplacement!: () => void;
    const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
    const replacementGate = new Promise<void>((resolve) => { releaseReplacement = resolve; });
    let preparations = 0;
    let oldPrepared!: () => void;
    const latePlan = new Promise<void>((resolve) => { oldPrepared = resolve; });
    const heldAdapter = (method: "prepare" | "resume"): typeof fake.prepare => async (...args) => {
      const old = preparations++ === 0;
      await (old ? oldGate : replacementGate);
      const plan = await fake[method](...args);
      if (old) oldPrepared();
      return plan;
    };
    adapters.set("fake", { ...fake, prepare: heldAdapter("prepare"), resume: heldAdapter("resume") });
    let cancelledId: string;
    if (mode.startsWith("answer")) {
      if (mode === "answer fresh") updateTask(db, parent.row.id, { session_id: null });
      writeTaskState(db, parent.row.id, "stalled");
      await eng.answer(parent.row.id, "continue");
      cancelledId = parent.row.id;
    } else {
      const fixed = await eng.fix({ parentRef: parent.row.id, prompt: "cancel this preparation", fresh: mode === "fresh fix" });
      cancelledId = fixed.id;
    }
    try {
      await waitFor(() => preparations === 1);
      const cancelled = await eng.cancel(cancelledId);
      expect(cancelled.state).toBe("cancelled");
      const replacement = await eng.fix({ parentRef: cancelledId, prompt: "replacement", fresh: true });
      await waitFor(() => preparations === 2);
      releaseOld();
      await latePlan;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(getTask(db, cancelledId)!.state).toBe("cancelled");
      expect(getTask(db, cancelledId)!.process_group_id).toBeNull();
      expect(getTask(db, cancelledId)!.launch_command).toBe(cancelled.launch_command);
      expect(getTask(db, replacement.id)!.process_group_id).toBeNull();
      await expect(eng.fix({ parentRef: cancelledId, prompt: "third contender", fresh: true }))
        .rejects.toThrow(`workspace reuse blocked by task ${replacement.id}: vendor spawn is in progress`);
      releaseReplacement();
      await waitFor(() => getTask(db, replacement.id)!.state === "running");
      await eng.cancel(replacement.id);
    } finally {
      releaseOld();
      releaseReplacement();
    }
  },
);

it("child-close group cleanup handles a failed database write without an unhandled rejection", async () => {
  const eng = engine();
  const task = await delegate(eng);
  const prepare = db.prepare.bind(db);
  const writes = vi.spyOn(db, "prepare").mockImplementation((sql) => {
    if (sql.startsWith("UPDATE tasks") && sql.includes("process_group_id")) {
      throw new Error("group cleanup write failed");
    }
    return prepare(sql);
  });
  try {
    process.kill(-task.vendor, "SIGKILL");
    const diagPath = path.join(home, "tasks", task.row.id, "diag.log");
    await waitFor(() => fs.readFileSync(diagPath, "utf8").includes("group cleanup write failed"));
    expect(fs.readFileSync(diagPath, "utf8"))
      .toContain("process group exit check failed: group cleanup write failed");
    expect(getTask(db, task.row.id)!.state).toBe("failed");
  } finally {
    writes.mockRestore();
  }
});

it("workers exiting shortly after their vendor clear the group without a survivor warning", async () => {
  const eng = engine();
  const task = await delegate(eng);
  process.kill(task.vendor, "SIGKILL");
  const workerExit = setTimeout(() => {
    try { process.kill(task.worker, "SIGKILL"); } catch { /* already exited */ }
  }, 100);
  try {
    await waitFor(() => getTask(db, task.row.id)!.state === "failed" &&
      getTask(db, task.row.id)!.process_group_id === null);
    expect(live(task.worker)).toBe(false);
    expect(fs.readFileSync(path.join(home, "tasks", task.row.id, "diag.log"), "utf8"))
      .not.toContain("outlived vendor");
  } finally {
    clearTimeout(workerExit);
  }
});
