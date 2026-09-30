/** #405: process containment through the real CLI/daemon boundary. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ParleyClient } from "@useparley/core";
import {
  cleanupHome, makeHome, makeGitRepo, readDiscovery, runCli,
  waitForState, writeFiles,
} from "./helpers.js";

let home: string;
const repos: string[] = [];
const pids: number[] = [];
beforeEach(() => { home = makeHome(); });
afterEach(() => {
  cleanupHome(home);
  for (const pid of pids.splice(0)) {
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  }
  for (const repo of repos.splice(0)) fs.rmSync(repo, { recursive: true, force: true });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for worker");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function live(pid: number): boolean {
  try {
    const stat = execFileSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" }).trim();
    return stat !== "" && !stat.startsWith("Z");
  } catch { return false; }
}

it.each([false, true])("fix (fresh=%s) blocks on an earlier task's persisted group across daemon restart", async (fresh) => {
  const repo = makeGitRepo([
    { emit: { type: "session", session_id: "worker-session" } },
    { start_worker: true }, { sleep: 200 }, { exit: 1 },
  ], { ".fake-vendor.resume.json": JSON.stringify([{ exit: 1 }]) });
  repos.push(repo);
  const delegated = await runCli(["delegate", "-v", "fake", "worker"], home, { cwd: repo });
  expect(delegated.code, delegated.stderr).toBe(0);
  const parentId = JSON.parse(delegated.stdout).task_id;
  const parent = await waitForState(home, parentId, "failed");
  expect(parent).not.toHaveProperty("process_group_id");
  const cwd = parent.worktree as string;
  await waitFor(() => fs.existsSync(path.join(cwd, "worker.log")));
  const worker = Number(fs.readFileSync(path.join(cwd, "worker.pid")));
  const group = Number(fs.readFileSync(path.join(cwd, "vendor.pid")));
  pids.push(worker);
  const args = ["fix", ...(fresh ? ["--fresh"] : []), parentId, "try again"];
  const refused = await runCli(args, home);
  expect(refused.code).toBe(2);
  expect(refused.stdout).toBe("");
  expect(refused.stderr).toContain(parentId);
  expect(refused.stderr).toContain(`process group ${group}`);

  // Abrupt daemon death preserves the worker. A replacement daemon must read
  // the group ID from SQLite, rather than relying on an in-memory child handle.
  const old = readDiscovery(home)!;
  process.kill(old.pid, "SIGKILL");
  await waitFor(() => !live(old.pid));
  const restarted = await runCli(args, home);
  expect(restarted.code).toBe(2);
  expect(restarted.stderr).toContain(parentId);
  expect(restarted.stderr).toContain(`process group ${group}`);
  expect(readDiscovery(home)!.pid).not.toBe(old.pid);
  expect(live(worker)).toBe(true);
  const attempts = JSON.parse((await runCli(["status", "--all", "--json"], home)).stdout);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({ task_id: parentId, attempt: 1, resumed: false });

  process.kill(worker, "SIGKILL");
  await waitFor(() => !live(worker));
  fs.writeFileSync(path.join(cwd, ".fake-vendor.json"), JSON.stringify([{ exit: 1 }]));
  const fixed = await runCli(args, home);
  expect(fixed.code, fixed.stderr).toBe(0);
  const ack = JSON.parse(fixed.stdout);
  expect(ack.attempt).toBe(2);
  expect(ack.resumed).toBe(!fresh);
  await waitForState(home, ack.task_id, "failed");
});

it.each([false, true])("report fallback stops the group before completed and resumed fix (ignoreTerm=%s, #410)", async (ignoreTerm) => {
  const report = { summary: "accepted result", outcome: "success", files_changed: [] };
  const repo = makeGitRepo([
    ...(ignoreTerm ? [{ ignore_sigterm: true }] : []),
    { emit: { type: "session", session_id: "report-session" } },
    { start_worker: true }, { sleep: 200 },
    { emit: { type: "usage", input_tokens: 11, output_tokens: 3 } },
    { submit_report: report }, { sleep: 60_000 },
  ], { ".fake-vendor.resume.json": JSON.stringify([
    { submit_report: { ...report, summary: "resumed result" } },
  ]) });
  repos.push(repo);
  const delegated = await runCli(["delegate", "-v", "fake", "report then hang"], home, {
    cwd: repo, extraEnv: { PARLEY_REPORT_ACCEPTED_FALLBACK_MS: "200" },
  });
  expect(delegated.code, delegated.stderr).toBe(0);
  const parentId = JSON.parse(delegated.stdout).task_id;
  const parent = await waitForState(home, parentId, "completed");
  const cwd = parent.worktree as string;
  const vendor = Number(fs.readFileSync(path.join(cwd, "vendor.pid")));
  const worker = Number(fs.readFileSync(path.join(cwd, "worker.pid")));
  pids.push(vendor, worker);
  expect(live(vendor)).toBe(false);
  expect(live(worker)).toBe(false);
  expect(parent.report).toEqual(report);
  expect(parent.usage).toEqual({ input_tokens: 11, output_tokens: 3 });
  const client = new ParleyClient({ baseUrl: `http://127.0.0.1:${readDiscovery(home)!.port}` });
  expect((await client.logs(parentId, 0)).eof).toBe(true);
  const fixed = await runCli(["fix", parentId, "continue"], home);
  expect(fixed.code, fixed.stderr).toBe(0);
  const ack = JSON.parse(fixed.stdout);
  expect(ack.resumed).toBe(true);
  const child = await waitForState(home, ack.task_id, "completed");
  expect(child.session_id).toBe("report-session");
  expect(child.report).toEqual({ ...report, summary: "resumed result" });
  expect(live(vendor)).toBe(false);
  expect(live(worker)).toBe(false);
});

it("cancel preserves its CLI envelope and returns only after the worker stops", async () => {
  const repo = makeGitRepo([{ start_worker: true }, { sleep: 60_000 }]);
  repos.push(repo);
  const delegated = await runCli(["delegate", "-v", "fake", "cancel worker"], home, { cwd: repo });
  const ack = JSON.parse(delegated.stdout);
  const parent = await waitForState(home, ack.task_id, "running");
  await waitFor(() => fs.existsSync(path.join(parent.worktree as string, "worker.log")));
  const worker = Number(fs.readFileSync(path.join(parent.worktree as string, "worker.pid")));
  pids.push(worker);
  const result = await runCli(["cancel", ack.task_id, "--json"], home);
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ task_id: ack.task_id, state: "cancelled" });
  expect(live(worker)).toBe(false);
  expect((await runCli(["daemon", "status", "--json"], home)).code).toBe(0);
});

it("run cancel stops every sibling's worker before the run goes terminal", async () => {
  const repo = makeGitRepo([]);
  repos.push(repo);
  // Each writable scratch sibling has its own cwd. Its prompt writes the
  // fixture script there through a launch template, then runs the fake vendor.
  const actions = JSON.stringify([{ ignore_sigterm: true }, { start_worker: true }, { sleep: 60_000 }]);
  const settledActions = JSON.stringify([{ start_worker: true }, { sleep: 200 }, { exit: 1 }]);
  const launcher = path.join(repo, "launch-worker.mjs");
  writeFiles(repo, {
    "launch-worker.mjs": `import fs from "node:fs"; import { spawn } from "node:child_process";
fs.writeFileSync(".fake-vendor.json", process.cwd().endsWith(".a") ? ${JSON.stringify(settledActions)} : ${JSON.stringify(actions)});
const vendor = spawn(process.execPath, [process.env.PARLEY_FAKE_VENDOR_BIN, process.argv[2]], { stdio: "inherit" });
vendor.on("exit", (code) => process.exit(code ?? 1));`,
    ".parley/workflows/workers/workflow.json": JSON.stringify({
      id: "workers", version: 1, type: "other", workspace: "scratch",
      inputs: {}, outputs: {}, nodes: [{
        id: "work", kind: "step", prompt: "prompts/work.md", sandbox: "workspace",
        slots: { a: { profile: "worker" }, b: { profile: "worker" } },
        in: {}, out: {},
      }, { id: "next", kind: "gate", question: "should never enter", shows: {}, on_reject: "finish" }],
    }),
    ".parley/workflows/workers/prompts/work.md": "start a worker",
  });
  fs.writeFileSync(path.join(home, "parley.json"), JSON.stringify({
    profiles: { worker: { vendor: "fake", template: [process.execPath, launcher, "$PROMPT"] } },
  }));
  const started = await runCli(["run", "start", "workers", "--json"], home, { cwd: repo });
  expect(started.code, started.stderr).toBe(0);
  const runId = JSON.parse(started.stdout).run_id;
  const runDir = path.join(home, "runs", runId);
  const siblings = ["work.1.a", "work.1.b"];
  await waitFor(() => siblings.every((name) => fs.existsSync(path.join(runDir, name, "worker.log"))));
  const workers = siblings.map((name) => Number(fs.readFileSync(path.join(runDir, name, "worker.pid"))));
  pids.push(...workers);
  const settledVendor = Number(fs.readFileSync(path.join(runDir, siblings[0]!, "vendor.pid")));
  await waitFor(() => !live(settledVendor));
  const cancelled = await runCli(["run", "cancel", runId, "--json"], home);
  expect(cancelled.code, cancelled.stderr).toBe(0);
  expect(JSON.parse(cancelled.stdout).state).toBe("cancelled");
  expect(workers.map(live)).toEqual([false, false]);
  const status = await runCli(["run", "status", runId, "--json"], home);
  expect(JSON.parse(status.stdout).run.current_node).toBe("work");
});
