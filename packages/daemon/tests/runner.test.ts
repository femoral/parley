import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { homePaths, readConfig } from "@useparley/core";
import {
  getRunner,
  opencodeChainSession,
  openDatabase,
  setRunnerLastSeen,
  touchRunnerLastSeen,
  upsertRunner,
} from "../src/db.js";
import { startServer, type DaemonServer } from "../src/server.js";
import { makeGitRepo, withFakeAllowlist } from "./helpers.js";

const homes: string[] = [];
const repos: string[] = [];
let server: DaemonServer | null = null;

function makeHome(config: Record<string, unknown> = {}): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "parley-runner-api-"));
  homes.push(home);
  fs.writeFileSync(
    path.join(home, "parley.json"),
    JSON.stringify(
      withFakeAllowlist({
        runners: { gpu: { token: "secret-gpu" } },
        ...config,
      }),
    ),
  );
  return home;
}

async function boot(home: string): Promise<{ base: string; port: number }> {
  server = await startServer(homePaths(home));
  return { base: `http://127.0.0.1:${server.port}`, port: server.port };
}

async function json(
  base: string,
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return { status: 204, body: null };
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    /* leave as text */
  }
  return { status: res.status, body: parsed };
}

const auth = { authorization: "Bearer secret-gpu" };

/** Minimal successful register body for tests (ADR-0029). */
function registerBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    runner: "gpu",
    protocol_version: 1,
    build_version: "0.0.4-test",
    capabilities: {
      vendors: [
        {
          id: "fake",
          models: [
            {
              id: "fake-model",
              efforts: ["low", "medium", "high"],
              default_effort: "medium",
            },
          ],
        },
      ],
    },
    ...overrides,
  };
}

async function registerRunner(
  base: string,
  overrides: Record<string, unknown> = {},
  headers: Record<string, string> = auth,
): Promise<{ status: number; body: unknown }> {
  return json(base, "POST", "/runner/register", registerBody(overrides), headers);
}

/** Ensure the fixture repo has an origin (required for --runner pin, #315). */
function ensureOrigin(repo: string, url = "https://github.com/org/parley.git"): void {
  try {
    execFileSync("git", ["-C", repo, "remote", "get-url", "origin"], { stdio: "ignore" });
  } catch {
    execFileSync("git", ["-C", repo, "remote", "add", "origin", url], { stdio: "ignore" });
  }
}

async function createRunnerTask(
  base: string,
  repo: string,
  overrides: Record<string, unknown> = {},
): Promise<{ task_id: string }> {
  ensureOrigin(repo);
  // #315: pin requires a registered runner that advertises the vendor.
  await registerRunner(base);
  const res = await json(base, "POST", "/tasks", {
    prompt: "do the remote thing",
    vendor: "fake",
    orchestrator_session_id: "orch-1",
    cwd: repo,
    use_worktree: true,
    runner: "gpu",
    contexts: [{ name: "notes.md", contents: "context body\n" }],
    ...overrides,
  });
  expect(res.status).toBe(201);
  return res.body as { task_id: string };
}

beforeEach(() => {
  // Fast heartbeat for sweep tests.
  process.env.PARLEY_RUNNER_HEARTBEAT_MS = "200";
  process.env.PARLEY_LONG_POLL_MS = "300";
  process.env.PARLEY_RUNNER_PRESENCE_GRACE_MS = "200";
  process.env.PARLEY_FAKE_VENDOR_BIN = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    "../../cli/tests/fake-vendor.mjs",
  );
});

afterEach(async () => {
  if (server) {
    await server.close();
    server = null;
  }
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true });
  }
  for (const repo of repos.splice(0)) {
    fs.rmSync(repo, { recursive: true, force: true });
  }
  delete process.env.PARLEY_RUNNER_HEARTBEAT_MS;
  delete process.env.PARLEY_LONG_POLL_MS;
  delete process.env.PARLEY_RUNNER_PRESENCE_GRACE_MS;
});

describe("runner API auth", () => {
  it("returns 401 without bearer token", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const res = await json(base, "POST", "/runner/lease", { runner: "gpu" });
    expect(res.status).toBe(401);
  });

  it("returns 401 with wrong token", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const res = await json(
      base,
      "POST",
      "/runner/lease",
      { runner: "gpu" },
      { authorization: "Bearer wrong" },
    );
    expect(res.status).toBe(401);
  });

  it("returns 401 when token does not match the named runner", async () => {
    const home = makeHome({
      runners: {
        gpu: { token: "secret-gpu" },
        cpu: { token: "secret-cpu" },
      },
    });
    const { base } = await boot(home);
    const res = await json(
      base,
      "POST",
      "/runner/lease",
      { runner: "gpu" },
      { authorization: "Bearer secret-cpu" },
    );
    expect(res.status).toBe(401);
  });
});

describe("runner registration", () => {
  it("registers with capabilities and appears in GET /runners", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const reg = await registerRunner(base);
    expect(reg.status).toBe(200);
    const body = reg.body as {
      ok: true;
      name: string;
      registered_at: string;
      last_seen: string;
      retained_attempt_roots: string[];
    };
    expect(body.retained_attempt_roots).toEqual([]);
    expect(body.ok).toBe(true);
    expect(body.name).toBe("gpu");
    expect(body.registered_at).toMatch(/^\d{4}-/);

    const listed = await json(base, "GET", "/runners");
    expect(listed.status).toBe(200);
    const runners = (listed.body as { runners: { name: string; vendors: string[]; status: string }[] })
      .runners;
    expect(runners).toHaveLength(1);
    expect(runners[0]!.name).toBe("gpu");
    expect(runners[0]!.vendors).toEqual(["fake"]);
    expect(runners[0]!.status).toBe("online"); // within grace of register
  });

  it("rejects wrong protocol version with a precise error", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const reg = await registerRunner(base, { protocol_version: 0 });
    expect(reg.status).toBe(400);
    expect(JSON.stringify(reg.body)).toMatch(/incompatible runner protocol version/);
    expect(JSON.stringify(reg.body)).toMatch(/protocol_version_mismatch/);
  });

  it("registration database namespace survives restart and distinguishes daemon databases", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const first = await registerRunner(base);
    const namespace = (first.body as { opencode_namespace_id?: string }).opencode_namespace_id;
    expect(namespace).toMatch(/^[0-9a-f-]{36}$/);
    await server!.close(); server = null;
    const restarted = await boot(home);
    expect((await registerRunner(restarted.base)).body).toMatchObject({ opencode_namespace_id: namespace });
    await server!.close(); server = null;
    const other = await boot(makeHome());
    const second = (await registerRunner(other.base)).body as { opencode_namespace_id: string };
    expect(second.opencode_namespace_id).not.toBe(namespace);
  });

  it("rejects unknown runner name on register (401)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const reg = await registerRunner(base, { runner: "nope" });
    expect(reg.status).toBe(401);
  });

  it("rejects malformed held_mirrors on register (400) (#318 HIGH-3 / LOW-D)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const bad = await registerRunner(base, {
      capabilities: {
        vendors: [{ id: "fake", models: [] }],
        held_mirrors: { k: 1 },
      },
    });
    expect(bad.status).toBe(400);
    // Distinct message naming the held_mirrors rule — not the generic vendors one.
    expect(JSON.stringify(bad.body)).toMatch(/held_mirrors/i);
    expect(JSON.stringify(bad.body)).toMatch(/array of strings/i);
    expect(JSON.stringify(bad.body)).not.toMatch(
      /capabilities is required \(\{ vendors/,
    );

    // Lease still works after a hostile registration attempt (no 500 fleet-wide).
    const ok = await registerRunner(base);
    expect(ok.status).toBe(200);
    const lease = await json(
      base,
      "POST",
      "/runner/lease",
      { runner: "gpu" },
      auth,
    );
    // 204 empty or 200 with lease — not 500.
    expect(lease.status).not.toBe(500);
    expect([200, 204]).toContain(lease.status);
  });

  it("rejects oversized held_mirrors on register (400) (#318 HIGH-3 / LOW-D)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const tooMany = Array.from(
      { length: 257 },
      (_, i) => `github.com/org/r${i}`,
    );
    const reg = await registerRunner(base, {
      capabilities: {
        vendors: [{ id: "fake", models: [] }],
        held_mirrors: tooMany,
      },
    });
    expect(reg.status).toBe(400);
    expect(JSON.stringify(reg.body)).toMatch(/held_mirrors/i);
    expect(JSON.stringify(reg.body)).toMatch(/≤256 entries|256 entries/i);

    const tooLong = await registerRunner(base, {
      capabilities: {
        vendors: [{ id: "fake", models: [] }],
        held_mirrors: ["x".repeat(513)],
      },
    });
    expect(tooLong.status).toBe(400);
    expect(JSON.stringify(tooLong.body)).toMatch(/held_mirrors/i);
    expect(JSON.stringify(tooLong.body)).toMatch(/≤512 chars|512 chars/i);

    // Valid bounded list is accepted.
    const good = await registerRunner(base, {
      capabilities: {
        vendors: [{ id: "fake", models: [] }],
        held_mirrors: ["github.com/org/ok"],
      },
    });
    expect(good.status).toBe(200);
  });

  it("rejects lease without prior registration", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const lease = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(lease.status).toBe(403);
    expect(JSON.stringify(lease.body)).toMatch(/not registered/);
    expect(JSON.stringify(lease.body)).toMatch(/runner_not_registered/);
  });

  it("upsert re-register refreshes capabilities without losing registered_at", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const first = await registerRunner(base);
    expect(first.status).toBe(200);
    const firstAt = (first.body as { registered_at: string }).registered_at;
    await new Promise((r) => setTimeout(r, 20));
    const second = await registerRunner(base, {
      capabilities: {
        vendors: [
          { id: "fake", models: [] },
          { id: "codex", models: [{ id: "gpt", efforts: [], default_effort: null }] },
        ],
      },
    });
    expect(second.status).toBe(200);
    expect((second.body as { registered_at: string }).registered_at).toBe(firstAt);
    const listed = await json(base, "GET", "/runners");
    const runners = (listed.body as { runners: { vendors: string[] }[] }).runners;
    expect(runners[0]!.vendors).toEqual(["fake", "codex"]);
  });

  it("persists runner rows across daemon restart", async () => {
    // Default 50s grace keeps a just-registered row online after restart
    // (no open poll; last_seen from register is still recent).
    delete process.env.PARLEY_RUNNER_PRESENCE_GRACE_MS;
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    await server!.close();
    server = null;
    const { base: base2 } = await boot(home);
    const listed = await json(base2, "GET", "/runners");
    expect(listed.status).toBe(200);
    const runners = (listed.body as { runners: { name: string; status: string }[] }).runners;
    expect(runners).toHaveLength(1);
    expect(runners[0]!.name).toBe("gpu");
    expect(runners[0]!.status).toBe("online");
  });

  it("just-registered runner is online with default presence grace (no env override)", async () => {
    // Regression pin for HIGH-1: Number("") === 0 must not collapse grace to 0ms.
    delete process.env.PARLEY_RUNNER_PRESENCE_GRACE_MS;
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const listed = await json(base, "GET", "/runners");
    expect(listed.status).toBe(200);
    const runners = (listed.body as { runners: { status: string }[] }).runners;
    expect(runners).toHaveLength(1);
    expect(runners[0]!.status).toBe("online");
  });

  it("becomes offline after grace with no open poll and no further contact", async () => {
    process.env.PARLEY_RUNNER_PRESENCE_GRACE_MS = "80";
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    // No lease poll — only the register last_seen bump. Wait past grace.
    await new Promise((r) => setTimeout(r, 150));
    const listed = await json(base, "GET", "/runners");
    expect(listed.status).toBe(200);
    const runners = (listed.body as { runners: { status: string }[] }).runners;
    expect(runners[0]!.status).toBe("offline");
  });

  it("task-traffic heartbeat refreshes last_seen so status stays online mid-execute", async () => {
    // Serial lease→execute leaves no open poll; heartbeat must keep presence.
    process.env.PARLEY_RUNNER_PRESENCE_GRACE_MS = "80";
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    const lease = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(lease.status).toBe(200);
    // Lease poll ended; wait past grace with no traffic → would go offline.
    await new Promise((r) => setTimeout(r, 150));
    const before = await json(base, "GET", "/runners");
    expect(
      (before.body as { runners: { status: string }[] }).runners[0]!.status,
    ).toBe("offline");
    // Heartbeat (task traffic) must refresh last_seen without an open poll.
    const hb = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      {},
      auth,
    );
    expect(hb.status).toBe(200);
    const after = await json(base, "GET", "/runners");
    expect(
      (after.body as { runners: { status: string }[] }).runners[0]!.status,
    ).toBe("online");
  });
});

describe("runner lease", () => {
  it("rejects unknown runner on delegate with 400", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const repo = makeGitRepo();
    repos.push(repo);
    const res = await json(base, "POST", "/tasks", {
      prompt: "x",
      vendor: "fake",
      orchestrator_session_id: "o",
      cwd: repo,
      use_worktree: true,
      runner: "nope",
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/unknown runner/);
  });

  it("leases oldest pending task and transitions to running", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    // Token-clone style origin: lease must carry stripped fetch URL + key (#313).
    execFileSync(
      "git",
      [
        "-C",
        repo,
        "remote",
        "add",
        "origin",
        "https://x-access-token:ghp_LEASE_SECRET@github.com/org/parley.git",
      ],
      { stdio: "ignore" },
    );
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);

    const registration = await registerRunner(base);
    expect((registration.body as { retained_attempt_roots: string[] }).retained_attempt_roots).toContain(task_id);

    // Still pending until leased.
    const before = await json(base, "GET", `/tasks/${task_id}`);
    expect((before.body as { row: { state: string; runner: string } }).row.state).toBe(
      "pending",
    );
    expect((before.body as { row: { runner: string } }).row.runner).toBe("gpu");
    expect((before.body as { task: { worktree: string | null } }).task.worktree).toBeNull();

    const lease = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(lease.status).toBe(200);
    const spec = lease.body as {
      task_id: string;
      prompt: string;
      vendor: string;
      repo: string;
      repo_key: string | null;
      repo_fetch_url: string | null;
      contexts: { name: string; contents: string }[];
      extra_args: string[];
      base_sha: string | null;
    };
    expect(spec).toMatchObject({ attempt_root_id: task_id });
    expect(spec.task_id).toBe(task_id);
    expect(spec.vendor).toBe("fake");
    expect(spec.prompt).toBe("do the remote thing");
    expect(spec.repo).toBe(repo);
    // Producer pins: lease carries identity from the task's origin (MEDIUM-2 / HIGH-1).
    expect(spec.repo_key).toBe("github.com/org/parley");
    expect(spec.repo_fetch_url).toBe("https://github.com/org/parley.git");
    expect(spec.repo_fetch_url).not.toContain("ghp_");
    expect(spec.repo_fetch_url).not.toMatch(/:\/\/[^/]*:[^/]*@/);
    expect(spec.contexts).toEqual([{ name: "notes.md", contents: "context body\n" }]);
    expect(spec.base_sha).toMatch(/^[0-9a-f]{40}$/);

    const after = await json(base, "GET", `/tasks/${task_id}`);
    expect((after.body as { row: { state: string } }).row.state).toBe("running");
    const row = (
      after.body as {
        row: { repo_key: string | null; repo_fetch_url: string | null };
      }
    ).row;
    expect(row.repo_key).toBe("github.com/org/parley");
    expect(row.repo_fetch_url).toBe("https://github.com/org/parley.git");
  });

  it("long-poll returns 204 when no task is pending", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const started = Date.now();
    const res = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(res.status).toBe(204);
    // Window is 300ms in tests; allow some slack.
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  });

  it("never locally spawns a runner-affine task (stays pending)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await new Promise((r) => setTimeout(r, 400));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    expect((status.body as { row: { state: string } }).row.state).toBe("pending");
    // No vendor log from a local child.
    const logPath = path.join(home, "tasks", task_id, "vendor.jsonl");
    expect(fs.existsSync(logPath)).toBe(false);
  });
});

describe("runner heartbeat / events / branch / fail", () => {
  it.each([true, false])("fix leases inherit contexts without a daemon-side workspace (leased=%s) (#409)", async (leased) => {
    const home = makeHome();
    const { base } = await boot(home);
    const repo = makeGitRepo();
    repos.push(repo);
    const contexts = [
      { name: "spec.md", contents: "original context\n" },
      { name: "archive.bin", contents: "AP+ACg0=", encoding: "base64" },
    ];
    const { task_id } = await createRunnerTask(base, repo, { contexts, runner: leased ? "gpu" : null });
    if (leased) {
      await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
      const failed = await json(base, "POST", `/runner/tasks/${task_id}/fail`, {
        runner: "gpu", error: "fixture failure",
      }, auth);
      expect(failed.status).toBe(200);
    } else {
      const cancelled = await json(base, "POST", `/tasks/${task_id}/cancel`, {});
      expect(cancelled.status).toBe(200);
    }
    // The client checkout need not exist on the daemon when a runner fixes it.
    fs.rmSync(repo, { recursive: true, force: true });

    const fixed = await json(base, "POST", `/tasks/${task_id}/fix`, {
      prompt: "fix the failure", fresh: true,
    });
    expect(fixed.status).toBe(201);
    const fixId = (fixed.body as { task_id: string }).task_id;
    const lease = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(lease.status).toBe(200);
    expect((lease.body as { task_id: string }).task_id).toBe(fixId);
    expect((lease.body as { contexts: unknown }).contexts).toEqual(contexts);
    expect((lease.body as { prompt: string }).prompt).toContain("do the remote thing");
    expect((lease.body as { prompt: string }).prompt).toContain("fix the failure");
    expect((lease.body as { prompt: string }).prompt).not.toContain(`### Attempt 2 (${fixId})`);
    expect(fs.existsSync(repo)).toBe(false);
  });

  it("fails a silent leased task when heartbeat window elapses", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    const lease = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(lease.status).toBe(200);

    // Wait past the 200ms heartbeat window without heartbeating.
    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (status.body as { row: { state: string; error: string | null } }).row;
    expect(row.state).toBe("failed");
    expect(row.error).toMatch(/runner lost/);
  });

  it("lost-runner failure names runner, phase=leased, and last_event_age_ms=none (#319)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (
      status.body as { row: { state: string; error: string | null; attempt: number } }
    ).row;
    expect(row.state).toBe("failed");
    expect(row.error).toMatch(/runner lost: no heartbeat within \d+ms/);
    expect(row.error).toMatch(/runner=gpu/);
    expect(row.error).toMatch(/phase=leased/);
    expect(row.error).toMatch(/last_event_age_ms=none/);
    expect(row.error).not.toMatch(/branch=/);
    // Envelope surfaces the same error string (task detail / inbox).
    const env = (status.body as { task: { error: string | null } }).task;
    expect(env.error).toBe(row.error);
  });

  it("lost-runner after events names phase=events_streamed and a finite last-event age (#319)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const events = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/events`,
      {
        lines: [
          JSON.stringify({ type: "session", session_id: "sess-lost-1" }),
          JSON.stringify({ type: "text", text: "working" }),
        ],
      },
      auth,
    );
    expect(events.status).toBe(200);

    // Small pause so last_event_age_ms is strictly > 0, then wait past heartbeat.
    await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (status.body as { row: { state: string; error: string | null } }).row;
    expect(row.state).toBe("failed");
    expect(row.error).toMatch(/runner=gpu/);
    expect(row.error).toMatch(/phase=events_streamed/);
    expect(row.error).toMatch(/last_event_age_ms=\d+/);
    expect(row.error).not.toMatch(/last_event_age_ms=none/);
  });

  it("lost-runner after branch record includes branch name and phase=branch_pushed (#319)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/events`,
      { lines: [JSON.stringify({ type: "session", session_id: "sess-br" })] },
      auth,
    );
    const br = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/branch`,
      { branch: "parley/lost-branch-319" },
      auth,
    );
    expect(br.status).toBe(200);

    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (
      status.body as {
        row: { state: string; error: string | null; branch: string | null };
      }
    ).row;
    expect(row.state).toBe("failed");
    expect(row.branch).toBe("parley/lost-branch-319");
    expect(row.error).toMatch(/runner=gpu/);
    expect(row.error).toMatch(/phase=branch_pushed/);
    expect(row.error).toMatch(/branch=parley\/lost-branch-319/);
    expect(row.error).toMatch(/last_event_age_ms=\d+/);
  });

  it("heartbeat phase=worktree_created advances lost-runner phase (#319)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const hb = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      { phase: "worktree_created" },
      auth,
    );
    expect(hb.status).toBe(200);

    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (status.body as { row: { state: string; error: string | null } }).row;
    expect(row.state).toBe("failed");
    expect(row.error).toMatch(/phase=worktree_created/);
    expect(row.error).toMatch(/last_event_age_ms=none/);
  });

  it("phase is monotonic: worktree_created after events_streamed does not regress (#319 F4)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const events = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/events`,
      {
        lines: [JSON.stringify({ type: "session", session_id: "sess-mono" })],
      },
      auth,
    );
    expect(events.status).toBe(200);

    // Lower wire phase after a higher daemon-derived phase must not regress.
    const hb = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      { phase: "worktree_created" },
      auth,
    );
    expect(hb.status).toBe(200);

    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (status.body as { row: { state: string; error: string | null } }).row;
    expect(row.state).toBe("failed");
    expect(row.error).toMatch(/phase=events_streamed/);
    expect(row.error).not.toMatch(/phase=worktree_created/);
    expect(row.error).toMatch(/last_event_age_ms=\d+/);
  });

  it("heartbeat rejects daemon-derived and unknown phase on the wire (#319 F3/F4)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const derived = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      { phase: "branch_pushed" },
      auth,
    );
    expect(derived.status).toBe(400);
    expect((derived.body as { error: string }).error).toMatch(/worktree_created/);

    const leased = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      { phase: "leased" },
      auth,
    );
    expect(leased.status).toBe(400);

    const bad = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      { phase: "not-a-phase" },
      auth,
    );
    expect(bad.status).toBe(400);

    // Empty / missing phase still refreshes the timer.
    const ok = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      {},
      auth,
    );
    expect(ok.status).toBe(200);
  });

  it("prepare diagnostics go only to diag.log without advancing vendor progress", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    const dir = path.join(home, "tasks", task_id);
    const before = fs.readFileSync(path.join(dir, "runner-progress.json"), "utf8");
    const line = "PARLEY-DIAG opencode database selected before spawn";
    const result = await json(base, "POST", `/runner/tasks/${task_id}/events`, { lines: [line] }, auth);
    expect(result.status).toBe(200);
    expect(fs.readFileSync(path.join(dir, "diag.log"), "utf8")).toContain(line);
    expect(fs.existsSync(path.join(dir, "vendor.jsonl"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "runner-progress.json"), "utf8")).toBe(before);
  });

  it("events rewrite only runner-progress.json, not the context sidecar (#319 F2)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    // Large context to make accidental meta rewrites obvious by size.
    const big = "x".repeat(64 * 1024);
    const { task_id } = await createRunnerTask(base, repo, {
      contexts: [{ name: "big.md", contents: big }],
    });
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const metaPath = path.join(home, "tasks", task_id, "runner-meta.json");
    const progressPath = path.join(home, "tasks", task_id, "runner-progress.json");
    expect(fs.existsSync(metaPath)).toBe(true);
    expect(fs.existsSync(progressPath)).toBe(true);
    const metaBefore = fs.readFileSync(metaPath);
    const metaMtimeBefore = fs.statSync(metaPath).mtimeMs;

    for (let i = 0; i < 20; i++) {
      const events = await json(
        base,
        "POST",
        `/runner/tasks/${task_id}/events`,
        { lines: [JSON.stringify({ type: "text", text: `chunk-${i}` })] },
        auth,
      );
      expect(events.status).toBe(200);
    }

    const metaAfter = fs.readFileSync(metaPath);
    expect(metaAfter.equals(metaBefore)).toBe(true);
    // mtime should be unchanged (or at worst not rewritten 20 times — byte identity is the pin).
    expect(fs.statSync(metaPath).mtimeMs).toBe(metaMtimeBefore);
    const progress = JSON.parse(fs.readFileSync(progressPath, "utf8")) as {
      phase: string;
      last_event_at: string | null;
    };
    expect(progress.phase).toBe("events_streamed");
    expect(progress.last_event_at).toMatch(/^\d{4}-/);
    // Progress file stays tiny relative to the context sidecar.
    expect(fs.statSync(progressPath).size).toBeLessThan(512);
    expect(fs.statSync(metaPath).size).toBeGreaterThan(60_000);
  });

  it("lost-runner progress survives daemon restart (#319 F2 durability)", async () => {
    const home = makeHome();
    let { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const events = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/events`,
      {
        lines: [
          JSON.stringify({ type: "session", session_id: "sess-restart" }),
          JSON.stringify({ type: "text", text: "pre-restart" }),
        ],
      },
      auth,
    );
    expect(events.status).toBe(200);

    // Progress on disk before restart.
    const progressPath = path.join(home, "tasks", task_id, "runner-progress.json");
    const progressBefore = JSON.parse(fs.readFileSync(progressPath, "utf8")) as {
      phase: string;
      last_event_at: string | null;
    };
    expect(progressBefore.phase).toBe("events_streamed");
    expect(progressBefore.last_event_at).not.toBeNull();

    // Restart daemon — progress file must still drive the lost-runner payload.
    if (server) {
      await server.close();
      server = null;
    }
    // Brief pause so the prior heartbeat timer is definitely gone with the process.
    await new Promise((r) => setTimeout(r, 50));
    ({ base } = await boot(home));
    // Re-register so the runner token path is live; task is still running with
    // re-armed heartbeat from engine constructor.
    await registerRunner(base);

    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (status.body as { row: { state: string; error: string | null } }).row;
    expect(row.state).toBe("failed");
    expect(row.error).toMatch(/runner=gpu/);
    expect(row.error).toMatch(/phase=events_streamed/);
    expect(row.error).toMatch(/last_event_age_ms=\d+/);
    expect(row.error).not.toMatch(/last_event_age_ms=none/);
  });

  it("phase floor uses task.branch when progress is missing (#319 F3)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const br = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/branch`,
      { branch: "parley/floor-branch" },
      auth,
    );
    expect(br.status).toBe(200);

    // Simulate unreadable progress (operator/tool deleted the tiny file).
    const progressPath = path.join(home, "tasks", task_id, "runner-progress.json");
    fs.rmSync(progressPath, { force: true });

    await new Promise((r) => setTimeout(r, 500));
    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (
      status.body as {
        row: { state: string; error: string | null; branch: string | null };
      }
    ).row;
    expect(row.state).toBe("failed");
    expect(row.branch).toBe("parley/floor-branch");
    // Must not claim phase=leased while branch=... is present.
    expect(row.error).toMatch(/phase=branch_pushed/);
    expect(row.error).toMatch(/branch=parley\/floor-branch/);
    expect(row.error).not.toMatch(/phase=leased/);
  });

  it("lost-runner is not auto-retried: stays failed, single attempt row (#319)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    await new Promise((r) => setTimeout(r, 500));
    const first = await json(base, "GET", `/tasks/${task_id}`);
    const row1 = (
      first.body as {
        row: { state: string; error: string | null; attempt: number };
        attempts?: { id: string }[];
      }
    ).row;
    expect(row1.state).toBe("failed");
    expect(row1.error).toMatch(/runner lost/);
    expect(row1.attempt).toBe(1);

    // Wait another window; state must remain failed (no requeue/retry).
    await new Promise((r) => setTimeout(r, 500));
    const second = await json(base, "GET", `/tasks/${task_id}`);
    const row2 = (
      second.body as { row: { state: string; error: string | null; attempt: number } }
    ).row;
    expect(row2.state).toBe("failed");
    expect(row2.error).toBe(row1.error);
    expect(row2.attempt).toBe(1);

    // List must not grow a second attempt row for this failure.
    const listed = await json(base, "GET", "/tasks");
    const tasks = (listed.body as { tasks: { task_id: string; attempt?: number }[] }).tasks;
    const related = tasks.filter(
      (t) => t.task_id === task_id || t.task_id.startsWith(`${task_id}-`),
    );
    expect(related).toHaveLength(1);
  });

  it("heartbeat refreshes the lease", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const hb = await json(
        base,
        "POST",
        `/runner/tasks/${task_id}/heartbeat`,
        {},
        auth,
      );
      expect(hb.status).toBe(200);
    }
    const status = await json(base, "GET", `/tasks/${task_id}`);
    expect((status.body as { row: { state: string } }).row.state).toBe("running");
  });

  it.each([undefined, true, false])("HTTP events persist explicit opencode provenance %s", async (provenance) => {
    const home = makeHome({ vendors: { opencode: { models: { "test-model": { efforts: [], default: true } } } } });
    const { base } = await boot(home);
    await registerRunner(base, { capabilities: { vendors: [{ id: "opencode", models: [{ id: "test-model", efforts: [], default_effort: null }] }] } });
    const repo = makeGitRepo(); repos.push(repo); ensureOrigin(repo);
    const created = await json(base, "POST", "/tasks", { prompt: "remote", vendor: "opencode",
      cwd: repo, use_worktree: true, runner: "gpu", orchestrator_session_id: "orch" });
    expect(created.status).toBe(201);
    const { task_id } = created.body as { task_id: string };
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    const events = await json(base, "POST", `/runner/tasks/${task_id}/events`, {
      lines: [JSON.stringify({ type: "step_start", sessionID: "ses_remote", part: { type: "step-start" } })],
      ...(provenance === undefined ? {} : { opencode_chain_session: provenance }),
    }, auth);
    expect(events.status).toBe(200);
    const db = openDatabase(homePaths(home));
    try { expect(opencodeChainSession(db, task_id)).toBe(provenance === true); }
    finally { db.close(); }
    const invalid = await json(base, "POST", `/runner/tasks/${task_id}/events`, {
      lines: [], opencode_chain_session: "true",
    }, auth);
    expect(invalid.status).toBe(400);
  });

  it("events append JSONL and extract usage/session", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const events = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/events`,
      {
        lines: [
          JSON.stringify({ type: "session", session_id: "sess-remote-1" }),
          JSON.stringify({ type: "usage", input_tokens: 11, output_tokens: 7 }),
          "not json noise",
        ],
      },
      auth,
    );
    expect(events.status).toBe(200);

    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (
      status.body as {
        row: { session_id: string | null; usage: string | null };
      }
    ).row;
    expect(row.session_id).toBe("sess-remote-1");
    expect(JSON.parse(row.usage!)).toEqual({ input_tokens: 11, output_tokens: 7 });

    const logPath = path.join(home, "tasks", task_id, "vendor.jsonl");
    const log = fs.readFileSync(logPath, "utf8");
    expect(log).toContain("sess-remote-1");
    expect(log).toContain("not json noise");
  });

  it("branch records the branch name with worktree null", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const br = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/branch`,
      { branch: "parley/t1-remote" },
      auth,
    );
    expect(br.status).toBe(200);

    const status = await json(base, "GET", `/tasks/${task_id}`);
    const row = (
      status.body as { row: { branch: string | null; worktree: string | null } }
    ).row;
    expect(row.branch).toBe("parley/t1-remote");
    expect(row.worktree).toBeNull();
  });

  it("fail endpoint marks the task failed", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const fail = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/fail`,
      { error: "no local repo mapping" },
      auth,
    );
    expect(fail.status).toBe(200);
    expect((fail.body as { state: string }).state).toBe("failed");

    const status = await json(base, "GET", `/tasks/${task_id}`);
    expect((status.body as { row: { error: string } }).row.error).toBe(
      "no local repo mapping",
    );
  });

  it("fail category: invalid operation/code → 400; nothing hostile persisted (#317)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const ansi = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/fail`,
      {
        error: "x",
        category: {
          kind: "git_auth",
          operation: "push\x1b[31m",
          code: "push_denied",
        },
      },
      auth,
    );
    expect(ansi.status).toBe(400);
    expect(JSON.stringify(ansi.body)).toMatch(/operation/);

    const bogus = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/fail`,
      {
        error: "x",
        category: {
          kind: "git_auth",
          operation: "push",
          code: "not_a_real_code",
        },
      },
      auth,
    );
    expect(bogus.status).toBe(400);
    expect(JSON.stringify(bogus.body)).toMatch(/code/);

    // Task still running — invalid category did not apply.
    const still = await json(base, "GET", `/tasks/${task_id}`);
    expect((still.body as { row: { state: string } }).row.state).toBe("running");
  });

  it("fail category: ignores spoofed repo_key/runner; uses task + auth (#317)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    // ensureOrigin defaults to github.com/org/parley → repo_key github.com/org/parley
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);

    const fail = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/fail`,
      {
        error: "push denied at claim time",
        category: {
          kind: "git_auth",
          operation: "push",
          code: "push_denied",
          // Spoofed identity — must not land in storage or unreachable map.
          repo_key: "evil.com/spoofed/repo",
          runner: "not-gpu",
        },
      },
      auth,
    );
    expect(fail.status).toBe(200);

    const status = await json(base, "GET", `/tasks/${task_id}`);
    const env = (
      status.body as {
        task: {
          error_category: {
            kind: string;
            repo_key: string | null;
            runner: string;
            code: string;
          } | null;
        };
      }
    ).task;
    expect(env.error_category?.kind).toBe("git_auth");
    expect(env.error_category?.code).toBe("push_denied");
    expect(env.error_category?.runner).toBe("gpu");
    expect(env.error_category?.repo_key).toBe("github.com/org/parley");
    expect(env.error_category?.repo_key).not.toBe("evil.com/spoofed/repo");

    const show = await json(base, "GET", "/runners/gpu");
    const unreachable = (
      show.body as {
        unreachable_repos: { repo_key: string; code: string }[];
      }
    ).unreachable_repos;
    expect(unreachable.some((u) => u.repo_key === "github.com/org/parley")).toBe(true);
    expect(unreachable.some((u) => u.repo_key === "evil.com/spoofed/repo")).toBe(false);
  });
});

describe("runner show / remove / stale cleanup (#320)", () => {
  it("GET /runners/:name returns full advertisement + recent tasks", async () => {
    const home = makeHome();
    const { base } = await boot(home);
        const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo, {
      name: "recent-job",
    });

    // Re-advertise custom capabilities AFTER task creation: createRunnerTask
    // re-registers with default capabilities (#315 pin requires capable runner),
    // which would otherwise clobber this advertisement.
    await registerRunner(base, {
      capabilities: {
        vendors: [
          {
            id: "fake",
            models: [
              {
                id: "fake-model",
                efforts: ["low", "medium", "high"],
                default_effort: "medium",
              },
            ],
          },
        ],
        // Optional wire field — mirrors may add formally later.
        repo_reachability: { "github.com/acme/app": true },
      },
    });

    const show = await json(base, "GET", "/runners/gpu");
    expect(show.status).toBe(200);
    const body = show.body as {
      name: string;
      status: string;
      build_version: string;
      last_contact_age_ms: number;
      vendors: { id: string; models: { id: string }[] }[];
      repo_reachability: { repo_key: string; reachable: boolean }[] | null;
      recent_tasks: { id: string; name: string | null; state: string }[];
    };
    expect(body.name).toBe("gpu");
    expect(body.build_version).toBe("0.0.4-test");
    expect(body.last_contact_age_ms).toBeGreaterThanOrEqual(0);
    expect(body.vendors).toEqual([
      {
        id: "fake",
        models: [
          {
            id: "fake-model",
            efforts: ["low", "medium", "high"],
            default_effort: "medium",
          },
        ],
      },
    ]);
    expect(body.repo_reachability).toEqual([
      { repo_key: "github.com/acme/app", reachable: true },
    ]);
    expect(
      (body as { unreachable_repos?: unknown[] }).unreachable_repos,
    ).toEqual([]);
    expect(body.recent_tasks.some((t) => t.id === task_id && t.name === "recent-job")).toBe(
      true,
    );
  });

  it("GET /runners/:name reports reachability as null when not advertised", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const show = await json(base, "GET", "/runners/gpu");
    expect(show.status).toBe(200);
    expect((show.body as { repo_reachability: unknown }).repo_reachability).toBeNull();
    expect(
      (show.body as { unreachable_repos?: unknown[] }).unreachable_repos,
    ).toEqual([]);
  });

  it("GET /runners/:name surfaces recorded unreachable_repos (#317)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);
    await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/fail`,
      {
        error: "push denied",
        category: { kind: "git_auth", operation: "push", code: "push_denied" },
      },
      auth,
    );

    const show = await json(base, "GET", "/runners/gpu");
    expect(show.status).toBe(200);
    const unreachable = (
      show.body as {
        unreachable_repos: { repo_key: string; code: string; at: string }[];
      }
    ).unreachable_repos;
    expect(unreachable.length).toBe(1);
    expect(unreachable[0]!.repo_key).toBe("github.com/org/parley");
    expect(unreachable[0]!.code).toBe("push_denied");
    expect(unreachable[0]!.at).toMatch(/^\d{4}-/);
  });

  it("GET /runners/:name returns 404 for unknown runner", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const show = await json(base, "GET", "/runners/nope");
    expect(show.status).toBe(404);
  });

  it("DELETE /runners/:name drops row + config; re-register is unknown", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);

    const removed = await json(base, "DELETE", "/runners/gpu");
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({
      ok: true,
      name: "gpu",
      deleted_row: true,
      deleted_config: true,
    });

    const listed = await json(base, "GET", "/runners");
    expect((listed.body as { runners: unknown[] }).runners).toHaveLength(0);

    const cfg = readConfig(path.join(home, "parley.json"));
    expect(cfg.runners?.gpu).toBeUndefined();

    // Token no longer matches any configured runner → 401 unknown.
    const reReg = await registerRunner(base);
    expect(reReg.status).toBe(401);
  });

  it("DELETE /runners/:name returns 404 when neither row nor config exists", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const removed = await json(base, "DELETE", "/runners/ghost");
    expect(removed.status).toBe(404);
  });

  it("stale rows auto-delete on list when past runnerSettings.staleWindowMs", async () => {
    // Config floor is DEFAULT_RUNNER_PRESENCE_GRACE_MS (50s); use a valid
    // window and backdate last_seen past it (env override covers short windows).
    const home = makeHome({
      runnerSettings: { staleWindowMs: 60_000 },
    });
    const { base } = await boot(home);
    await registerRunner(base);

    // Backdate last_seen past the stale window while the daemon holds the db.
    // Close server first so we can open the db file, then reopen the server.
    await server!.close();
    server = null;
    const db = openDatabase(homePaths(home));
    setRunnerLastSeen(db, "gpu", new Date(Date.now() - 120_000).toISOString());
    db.close();

    const { base: base2 } = await boot(home);
    const listed = await json(base2, "GET", "/runners");
    expect(listed.status).toBe(200);
    expect((listed.body as { runners: unknown[] }).runners).toHaveLength(0);

    // Config token remains — only the registration row is swept.
    const cfg = readConfig(path.join(home, "parley.json"));
    expect(cfg.runners?.gpu?.token).toBe("secret-gpu");
  });

  it("stale rows auto-delete via PARLEY_RUNNER_STALE_MS env override", async () => {
    process.env.PARLEY_RUNNER_STALE_MS = "30";
    try {
      const home = makeHome();
      const { base } = await boot(home);
      await registerRunner(base);
      await server!.close();
      server = null;
      const db = openDatabase(homePaths(home));
      setRunnerLastSeen(db, "gpu", new Date(Date.now() - 5_000).toISOString());
      db.close();

      const { base: base2 } = await boot(home);
      const listed = await json(base2, "GET", "/runners");
      expect((listed.body as { runners: unknown[] }).runners).toHaveLength(0);
    } finally {
      delete process.env.PARLEY_RUNNER_STALE_MS;
    }
  });

  it("DELETE config-write failure leaves the row intact (M1 atomic)", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const configPath = path.join(home, "parley.json");
    // writeConfig uses temp file + rename in the home dir — make the directory
    // non-writable so the atomic write fails. File mode alone is not enough
    // (rename can still replace a read-only target when the dir is writable).
    fs.chmodSync(home, 0o555);
    try {
      const removed = await json(base, "DELETE", "/runners/gpu");
      expect(removed.status).toBe(500);
      // Row must still be present — config write failed before row delete.
      const listed = await json(base, "GET", "/runners");
      expect((listed.body as { runners: { name: string }[] }).runners).toEqual([
        expect.objectContaining({ name: "gpu" }),
      ]);
    } finally {
      fs.chmodSync(home, 0o755);
    }
    // Credential still live on disk.
    const cfg = readConfig(configPath);
    expect(cfg.runners?.gpu?.token).toBe("secret-gpu");
  });

  it("DELETE removes dotted runner names from config (M2)", async () => {
    const home = makeHome({
      runners: { "gpu.west": { token: "secret-west" } },
    });
    const { base } = await boot(home);
    const westAuth = { authorization: "Bearer secret-west" };
    const reg = await registerRunner(
      base,
      { runner: "gpu.west" },
      westAuth,
    );
    expect(reg.status).toBe(200);

    const removed = await json(base, "DELETE", "/runners/gpu.west");
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({
      ok: true,
      name: "gpu.west",
      deleted_row: true,
      deleted_config: true,
    });

    const listed = await json(base, "GET", "/runners");
    expect((listed.body as { runners: unknown[] }).runners).toHaveLength(0);

    const cfg = readConfig(path.join(home, "parley.json"));
    expect(cfg.runners?.["gpu.west"]).toBeUndefined();

    // Re-register is unknown (401) — credential gone.
    const reReg = await registerRunner(
      base,
      { runner: "gpu.west" },
      westAuth,
    );
    expect(reReg.status).toBe(401);
  });

  it("sweep excludes runners with an open lease poll (M3a)", async () => {
    process.env.PARLEY_RUNNER_STALE_MS = "30";
    try {
      const home = makeHome();
      const { base } = await boot(home);
      await registerRunner(base);

      // Hold an open long-poll so presence excludes the row from the sweep.
      // PARLEY_LONG_POLL_MS is 300 in beforeEach — start without awaiting.
      const leasePromise = json(
        base,
        "POST",
        "/runner/lease",
        { runner: "gpu" },
        auth,
      );
      // Allow the handler to call beginRunnerPoll.
      await new Promise((r) => setTimeout(r, 40));

      // Backdate last_seen past the short env window while the poll is open.
      // WAL allows a second connection against the live daemon db.
      const db = openDatabase(homePaths(home));
      setRunnerLastSeen(db, "gpu", new Date(Date.now() - 5_000).toISOString());
      db.close();

      const listed = await json(base, "GET", "/runners");
      expect(listed.status).toBe(200);
      expect((listed.body as { runners: { name: string }[] }).runners).toEqual([
        expect.objectContaining({ name: "gpu" }),
      ]);

      // Drain the long-poll (204 — no pending task).
      const lease = await leasePromise;
      expect([200, 204]).toContain(lease.status);
    } finally {
      delete process.env.PARLEY_RUNNER_STALE_MS;
    }
  });

  it("re-register after stale sweep restores the row with config kept (M3b)", async () => {
    process.env.PARLEY_RUNNER_STALE_MS = "30";
    try {
      const home = makeHome();
      const { base } = await boot(home);
      await registerRunner(base);
      await server!.close();
      server = null;
      const db = openDatabase(homePaths(home));
      setRunnerLastSeen(db, "gpu", new Date(Date.now() - 5_000).toISOString());
      db.close();

      const { base: base2 } = await boot(home);
      const listed = await json(base2, "GET", "/runners");
      expect((listed.body as { runners: unknown[] }).runners).toHaveLength(0);

      // Config token kept by sweep — re-register succeeds and restores the row.
      const reReg = await registerRunner(base2);
      expect(reReg.status).toBe(200);
      const after = await json(base2, "GET", "/runners");
      expect((after.body as { runners: { name: string }[] }).runners).toEqual([
        expect.objectContaining({ name: "gpu" }),
      ]);
    } finally {
      delete process.env.PARLEY_RUNNER_STALE_MS;
    }
  });

  it("DELETE mid-lease: next poll/heartbeat 401; task fails; daemon serves (M3c)", async () => {
    // PARLEY_RUNNER_HEARTBEAT_MS=200 is set in beforeEach.
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);
    const repo = makeGitRepo();
    repos.push(repo);
    const { task_id } = await createRunnerTask(base, repo);

    const lease = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(lease.status).toBe(200);

    const removed = await json(base, "DELETE", "/runners/gpu");
    expect(removed.status).toBe(200);

    // Credential gone — runner surface rejects with 401.
    const hb = await json(
      base,
      "POST",
      `/runner/tasks/${task_id}/heartbeat`,
      {},
      auth,
    );
    expect(hb.status).toBe(401);

    const poll = await json(base, "POST", "/runner/lease", { runner: "gpu" }, auth);
    expect(poll.status).toBe(401);

    // Heartbeat window eventually fails the leased task; daemon stays up.
    const deadline = Date.now() + 5_000;
    let state = "";
    while (Date.now() < deadline) {
      const status = await json(base, "GET", `/tasks/${task_id}`);
      state = (status.body as { row: { state: string } }).row.state;
      if (state === "failed") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(state).toBe("failed");

    const health = await json(base, "GET", "/health");
    expect(health.status).toBe(200);
  });
});

describe("capabilities_updated_at (#329)", () => {
  const capsJson = JSON.stringify({
    vendors: [{ id: "fake", models: [] }],
  });

  it("upsert sets capabilities_updated_at on insert and refreshes on re-register (incl. byte-identical)", () => {
    const home = makeHome();
    const db = openDatabase(homePaths(home));
    try {
      const first = upsertRunner(db, {
        name: "gpu",
        capabilities: capsJson,
        protocol_version: 1,
        build_version: "a",
      });
      expect(first.capabilities_updated_at).toMatch(/^\d{4}-/);
      const firstAt = first.capabilities_updated_at!;

      // Pin an older advertisement time so the next upsert must advance it.
      db.prepare(
        `UPDATE runners SET capabilities_updated_at = ?, last_seen = ? WHERE name = ?`,
      ).run(
        new Date(Date.now() - 60_000).toISOString(),
        new Date(Date.now() - 60_000).toISOString(),
        "gpu",
      );
      const pinned = getRunner(db, "gpu")!.capabilities_updated_at!;
      expect(pinned).not.toBe(firstAt);

      // Byte-identical capabilities still refresh advertisement time.
      const second = upsertRunner(db, {
        name: "gpu",
        capabilities: capsJson,
        protocol_version: 1,
        build_version: "a",
      });
      expect(second.capabilities_updated_at).toMatch(/^\d{4}-/);
      expect(Date.parse(second.capabilities_updated_at!)).toBeGreaterThan(
        Date.parse(pinned),
      );
      // registered_at is preserved across re-register.
      expect(second.registered_at).toBe(first.registered_at);
    } finally {
      db.close();
    }
  });

  it("touchRunnerLastSeen refreshes last_seen but leaves capabilities_updated_at stable", () => {
    const home = makeHome();
    const db = openDatabase(homePaths(home));
    try {
      upsertRunner(db, {
        name: "gpu",
        capabilities: capsJson,
        protocol_version: 1,
        build_version: "a",
      });
      const adPast = new Date(Date.now() - 120_000).toISOString();
      const seenPast = new Date(Date.now() - 120_000).toISOString();
      db.prepare(
        `UPDATE runners SET capabilities_updated_at = ?, last_seen = ? WHERE name = ?`,
      ).run(adPast, seenPast, "gpu");

      touchRunnerLastSeen(db, "gpu");
      const row = getRunner(db, "gpu")!;
      expect(row.capabilities_updated_at).toBe(adPast);
      expect(Date.parse(row.last_seen)).toBeGreaterThan(Date.parse(seenPast));
    } finally {
      db.close();
    }
  });

  it("GET /runners/:name returns advertisement age; NULL pre-migration row yields null age", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    await registerRunner(base);

    const show = await json(base, "GET", "/runners/gpu");
    expect(show.status).toBe(200);
    const body = show.body as {
      last_contact_age_ms: number;
      capabilities_updated_at: string | null;
      advertisement_age_ms: number | null;
    };
    expect(body.capabilities_updated_at).toMatch(/^\d{4}-/);
    expect(body.advertisement_age_ms).toBeGreaterThanOrEqual(0);
    expect(body.last_contact_age_ms).toBeGreaterThanOrEqual(0);

    // Simulate a pre-migration row: NULL advertisement timestamp.
    await server!.close();
    server = null;
    const db = openDatabase(homePaths(home));
    db.prepare(`UPDATE runners SET capabilities_updated_at = NULL WHERE name = ?`).run(
      "gpu",
    );
    // Presence still recent; only advertisement is unknown.
    setRunnerLastSeen(db, "gpu", new Date().toISOString());
    db.close();

    const { base: base2 } = await boot(home);
    const showNull = await json(base2, "GET", "/runners/gpu");
    expect(showNull.status).toBe(200);
    const nullBody = showNull.body as {
      capabilities_updated_at: string | null;
      advertisement_age_ms: number | null;
      last_contact_age_ms: number;
    };
    expect(nullBody.capabilities_updated_at).toBeNull();
    expect(nullBody.advertisement_age_ms).toBeNull();
    // last_contact remains a finite presence age.
    expect(nullBody.last_contact_age_ms).toBeGreaterThanOrEqual(0);
  });

  it("re-register after contact-only traffic refreshes advertisement while registered_at holds", async () => {
    const home = makeHome();
    const { base } = await boot(home);
    const first = await registerRunner(base);
    const firstAt = (first.body as { registered_at: string }).registered_at;

    await server!.close();
    server = null;
    const db = openDatabase(homePaths(home));
    const adPast = new Date(Date.now() - 90_000).toISOString();
    db.prepare(
      `UPDATE runners SET capabilities_updated_at = ?, last_seen = ? WHERE name = ?`,
    ).run(adPast, adPast, "gpu");
    // Heartbeat-style presence bump must not move advertisement time.
    touchRunnerLastSeen(db, "gpu");
    expect(getRunner(db, "gpu")!.capabilities_updated_at).toBe(adPast);
    db.close();

    const { base: base2 } = await boot(home);
    const second = await registerRunner(base2);
    expect(second.status).toBe(200);
    expect((second.body as { registered_at: string }).registered_at).toBe(firstAt);

    const show = await json(base2, "GET", "/runners/gpu");
    const body = show.body as {
      capabilities_updated_at: string;
      advertisement_age_ms: number;
    };
    expect(Date.parse(body.capabilities_updated_at)).toBeGreaterThan(Date.parse(adPast));
    expect(body.advertisement_age_ms).toBeLessThan(30_000);
  });
});


describe("scheduled retention failure diagnostics (#411)", () => {
  it("logs the chain identity for database removal failures", async () => {
    const home = makeHome();
    const dir = path.join(home, "vendors", "opencode", "chains", "t9");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.db"), "fake");
    const rm = fs.rmSync;
    const spy = vi.spyOn(fs, "rmSync").mockImplementation((file, options) => {
      if (file === dir) throw new Error("chain removal denied");
      return rm(file, options);
    });
    vi.stubEnv("PARLEY_GC_INTERVAL_MS", "60000");
    try {
      await boot(home);
      const diag = path.join(home, "diag.log");
      await vi.waitFor(() => expect(fs.readFileSync(diag, "utf8")).toContain(
        "gc: opencode chain t9 failed: opencode database: chain removal denied"));
      expect(fs.readFileSync(diag, "utf8")).not.toContain("gc: ? failed");
    } finally { spy.mockRestore(); vi.unstubAllEnvs(); }
  });

  it("logs a distinct sweep identity for non-directory chain storage", async () => {
    const home = makeHome();
    fs.mkdirSync(path.join(home, "vendors", "opencode"), { recursive: true });
    fs.writeFileSync(path.join(home, "vendors", "opencode", "chains"), "not a directory");
    vi.stubEnv("PARLEY_GC_INTERVAL_MS", "60000");
    try {
      await boot(home);
      await vi.waitFor(() => expect(fs.readFileSync(path.join(home, "diag.log"), "utf8")).toContain(
        "gc: opencode database sweep failed: opencode database:"));
    } finally { vi.unstubAllEnvs(); }
  });
});
