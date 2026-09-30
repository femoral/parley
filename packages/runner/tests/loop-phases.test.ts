import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SpawnPlan, VendorAdapter } from "@useparley/core";
import { createOpencodeAdapter } from "@useparley/daemon/adapters/opencode.js";
import { RunnerLoop } from "../src/loop.js";
import type { RunnerConfig } from "../src/config.js";
import { prepareClaimRepo } from "../src/mirror.js";
import {
  createFakeLeaseTransport,
  sampleLease,
  type FakeLeaseTransport,
} from "./lease-transport.fake.js";

const temps: string[] = [];

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function baseConfig(overrides: Partial<RunnerConfig> = {}): RunnerConfig {
  return {
    daemonUrl: "http://127.0.0.1:9",
    name: "gpu",
    token: "secret",
    repos: {},
    worktreesDir: tmp("parley-runner-wt-"),
    ...overrides,
  };
}

function failCalls(transport: FakeLeaseTransport): string[] {
  return transport.calls
    .filter((c): c is Extract<typeof c, { verb: "fail" }> => c.verb === "fail")
    .map((c) => c.error);
}

function stubAdapter(id = "fake"): VendorAdapter {
  return {
    id,
    childChannel: "mcp",
    writableGitMetadata: false,
    enforcement: {
      "read-only": { level: "enforced", via: "test" },
      workspace: { level: "enforced", via: "test" },
      full: { level: "enforced", via: "test" },
      "network:false": { level: "enforced", via: "test" },
    },
    async prepare(spec, _hub): Promise<SpawnPlan> {
      return {
        argv: ["true"],
        env: {},
        files: [],
        cwd: spec.cwd,
      };
    },
    async resume(spec, hub) {
      return this.prepare(spec, hub);
    },
    parseEvent() {
      return [];
    },
    sessionId() {
      return undefined;
    },
  };
}

const emptyCaps = {
  vendors: [] as { id: string; models: never[] }[],
};

/** Host that never touches git or network — enough to finish execute. */
function noopHost(overrides: {
  prepareClaimRepo?: () => {
    repoLocal: string;
    baseRef: string;
    branch: string;
    pushToOrigin: boolean;
    preflightPushed: boolean;
    source: "mirror" | "override" | "local";
  };
  createWorktree?: () => { path: string; branch: string; baseSha: string };
  pushBranch?: () => void;
  spawnExitCode?: number | null;
  /** When true, omit spawnAndStream so tests can assert it was never set/called. */
  noSpawn?: boolean;
} = {}) {
  const wt = tmp("parley-fake-wt-");
  const repo = tmp("parley-fake-repo-");
  const host: {
    prepareClaimRepo: () => {
      repoLocal: string;
      baseRef: string;
      branch: string;
      pushToOrigin: boolean;
      preflightPushed: boolean;
      source: "mirror" | "override" | "local";
    };
    createWorktree: () => { path: string; branch: string; baseSha: string };
    removeWorktree: () => void;
    pushBranch: () => void;
    startHubProxy: () => Promise<{
      url: string;
      port: number;
      close: () => Promise<void>;
    }>;
    materializeContext: () => void;
    materializeChildHub: () => void;
    spawnAndStream?: () => Promise<number | null>;
  } = {
    prepareClaimRepo:
      overrides.prepareClaimRepo ??
      (() => ({
        repoLocal: repo,
        baseRef: "abc",
        branch: "parley/task-1",
        pushToOrigin: true,
        preflightPushed: true,
        source: "mirror" as const,
      })),
    createWorktree:
      overrides.createWorktree ??
      (() => ({
        path: wt,
        branch: "parley/task-1",
        baseSha: "abc",
      })),
    removeWorktree: () => {
      /* noop */
    },
    pushBranch:
      overrides.pushBranch ??
      (() => {
        /* noop */
      }),
    startHubProxy: async () => ({
      url: "http://127.0.0.1:1",
      port: 1,
      close: async () => {
        /* noop */
      },
    }),
    materializeContext: () => {
      /* noop */
    },
    materializeChildHub: () => {
      /* noop */
    },
  };
  if (!overrides.noSpawn) {
    host.spawnAndStream = async () => overrides.spawnExitCode ?? 0;
  }
  return host;
}

/** Drain one lease (or shutdown fail) then stop when transport is idle. */
async function runUntilIdle(loop: RunnerLoop, transport: FakeLeaseTransport): Promise<void> {
  const runPromise = loop.run();
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (transport.calls.some((c) => c.verb === "fail" || c.verb === "branch")) {
      // Let execute's finally run, then stop leasing.
      await new Promise((r) => setTimeout(r, 5));
      break;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  loop.stop();
  await runPromise;
}

async function waitFor(
  predicate: () => boolean,
  message: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for: ${message}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function waitForRegister(transport: FakeLeaseTransport): Promise<void> {
  await waitFor(
    () => transport.calls.some((c) => c.verb === "register"),
    "register call",
  );
}

function loopOpts(
  transport: FakeLeaseTransport,
  overrides: {
    config?: Partial<RunnerConfig>;
    host?: Parameters<typeof noopHost>[0];
    adapters?: Map<string, VendorAdapter>;
    fingerprint?: () => typeof emptyCaps | Promise<typeof emptyCaps>;
  } = {},
): ConstructorParameters<typeof RunnerLoop>[0] {
  return {
    config: baseConfig(overrides.config),
    transport,
    adapters: overrides.adapters ?? new Map([["fake", stubAdapter()]]),
    host: noopHost(overrides.host),
    fingerprint: overrides.fingerprint ?? (() => emptyCaps),
    log: () => {},
  };
}

describe("RunnerLoop registration (fake transport)", () => {
  it("registers before leasing", async () => {
    const transport = createFakeLeaseTransport({ leases: [] });
    const loop = new RunnerLoop(
      loopOpts(transport, {
        fingerprint: () => ({
          vendors: [
            {
              id: "fake",
              models: [
                { id: "fake-model", efforts: ["low"], default_effort: "low" },
              ],
            },
          ],
        }),
      }),
    );
    const runPromise = loop.run();
    await waitForRegister(transport);
    loop.stop();
    await runPromise;
    const reg = transport.calls.filter((c) => c.verb === "register");
    expect(reg.length).toBeGreaterThanOrEqual(1);
    const first = reg[0]!;
    expect(first.verb).toBe("register");
    if (first.verb === "register") {
      expect(first.request.runner).toBe("gpu");
      expect(first.request.protocol_version).toBe(1);
      expect(first.request.capabilities.vendors.map((v) => v.id)).toEqual(["fake"]);
    }
    // Lease is attempted only after register.
    const firstLeaseIdx = transport.calls.findIndex((c) => c.verb === "lease");
    const firstRegIdx = transport.calls.findIndex((c) => c.verb === "register");
    expect(firstRegIdx).toBeLessThan(firstLeaseIdx);
  });

  it("re-registers on the periodic timer with updated capabilities", async () => {
    process.env.PARLEY_RUNNER_REFINGERPRINT_MS = "50";
    try {
      let vendors = ["fake"];
      const transport = createFakeLeaseTransport({ leases: [] });
      const loop = new RunnerLoop(
        loopOpts(transport, {
          fingerprint: () => ({
            vendors: vendors.map((id) => ({ id, models: [] })),
          }),
        }),
      );
      const runPromise = loop.run();
      await waitForRegister(transport);
      vendors = ["fake", "codex"];
      await waitFor(
        () =>
          transport.calls.some(
            (c) =>
              c.verb === "register" &&
              c.request.capabilities.vendors.some((v) => v.id === "codex"),
          ),
        "re-fingerprint with codex",
        3_000,
      );
      loop.stop();
      await runPromise;
      const regCalls = transport.calls.filter((c) => c.verb === "register");
      expect(regCalls.length).toBeGreaterThanOrEqual(2);
    } finally {
      delete process.env.PARLEY_RUNNER_REFINGERPRINT_MS;
    }
  });
});

describe("RunnerLoop failure branches (fake transport)", () => {
  it("fails at claim time when prepareClaimRepo throws (vendor never spawned)", async () => {
    const lease = sampleLease({ repo: "/unknown/repo" });
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop(
      loopOpts(transport, {
        host: {
          prepareClaimRepo: () => {
            throw new Error("base_sha not resolvable from origin: deadbeef");
          },
          noSpawn: true,
          createWorktree: () => {
            throw new Error("should not create worktree");
          },
        },
      }),
    );
    await runUntilIdle(loop, transport);
    expect(
      failCalls(transport).some((e) => /base_sha not resolvable from origin/.test(e)),
    ).toBe(true);
    // Claim-time fail: no branch record, and noSpawn means vendor was not launched.
    expect(transport.calls.some((c) => c.verb === "branch")).toBe(false);
  });

  it("fails when repos override path does not exist", async () => {
    const missing = path.join(tmp("parley-missing-parent-"), "no-such-repo");
    const lease = sampleLease({
      repo: "/orch/repo",
      repo_key: "github.com/org/repo",
    });
    const transport = createFakeLeaseTransport({ leases: [lease] });
    // Use real prepareClaimRepo with override pointing at missing path.
    const loop = new RunnerLoop({
      config: baseConfig({
        repos: { "github.com/org/repo": missing },
      }),
      transport,
      adapters: new Map([["fake", stubAdapter()]]),
      fingerprint: () => emptyCaps,
      log: () => {},
      host: {
        // keep default prepareClaimRepo (real); stub only post-claim host bits
        createWorktree: () => {
          throw new Error("should not reach worktree");
        },
        removeWorktree: () => {},
        pushBranch: () => {},
        startHubProxy: async () => ({
          url: "http://127.0.0.1:1",
          port: 1,
          close: async () => {},
        }),
        materializeContext: () => {},
        materializeChildHub: () => {},
        spawnAndStream: async () => {
          throw new Error("vendor must not spawn");
        },
      },
    });
    await runUntilIdle(loop, transport);
    expect(
      failCalls(transport).some((e) => /repos override path does not exist/.test(e)),
    ).toBe(true);
    expect(transport.calls.some((c) => c.verb === "branch")).toBe(false);
  });

  it("fails on unknown vendor after successful claim-time prepare", async () => {
    const lease = sampleLease({ vendor: "nope" });
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop(loopOpts(transport, {}));
    await runUntilIdle(loop, transport);
    expect(failCalls(transport).some((e) => /unknown vendor on runner: nope/.test(e))).toBe(
      true,
    );
  });

  it("fails when worktree create throws", async () => {
    const lease = sampleLease();
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop(
      loopOpts(transport, {
        host: {
          createWorktree: () => {
            throw new Error("git worktree add failed");
          },
        },
      }),
    );
    await runUntilIdle(loop, transport);
    expect(
      failCalls(transport).some((e) =>
        /failed to create worktree: git worktree add failed/.test(e),
      ),
    ).toBe(true);
  });

  it("heartbeats phase=worktree_created after worktree succeeds (#319)", async () => {
    const lease = sampleLease();
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop(
      loopOpts(transport, {
        host: { spawnExitCode: 0 },
      }),
    );
    await runUntilIdle(loop, transport);
    const phaseHb = transport.calls.filter(
      (c): c is Extract<typeof c, { verb: "heartbeat" }> =>
        c.verb === "heartbeat" && c.body?.phase === "worktree_created",
    );
    expect(phaseHb.length).toBeGreaterThanOrEqual(1);
    // Branch record still happens on the success path after spawn.
    expect(transport.calls.some((c) => c.verb === "branch")).toBe(true);
  });

  it("fails with branch handoff message when push throws", async () => {
    const lease = sampleLease();
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop(
      loopOpts(transport, {
        host: {
          pushBranch: () => {
            throw new Error("permission denied");
          },
        },
      }),
    );
    await runUntilIdle(loop, transport);
    expect(
      failCalls(transport).some((e) => /branch handoff failed: permission denied/.test(e)),
    ).toBe(true);
  });

  it("safety-net fails when child exits without a report", async () => {
    const lease = sampleLease();
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop(
      loopOpts(transport, {
        host: { spawnExitCode: 7 },
      }),
    );
    await runUntilIdle(loop, transport);
    expect(
      failCalls(transport).some((e) =>
        /vendor child exited \(code 7\) without submitting a report/.test(e),
      ),
    ).toBe(true);
    // Branch was still recorded on success path before safety-net fail.
    expect(transport.calls.some((c) => c.verb === "branch")).toBe(true);
  });

  it("claim-time failure ordering: fail before createWorktree and spawn", async () => {
    const order: string[] = [];
    const lease = sampleLease();
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop(
      loopOpts(transport, {
        host: {
          prepareClaimRepo: () => {
            order.push("prepare");
            throw new Error("push denied at claim time (branch parley/task-1): denied");
          },
          createWorktree: () => {
            order.push("worktree");
            return { path: tmp("x-"), branch: "parley/task-1", baseSha: "abc" };
          },
          noSpawn: true,
        },
      }),
    );
    await runUntilIdle(loop, transport);
    expect(order).toEqual(["prepare"]);
    expect(failCalls(transport).some((e) => /push denied at claim time/.test(e))).toBe(
      true,
    );
  });

  it("best-effort deletes preflight branch when worktree fails after preflight (F3)", async () => {
    const { execFileSync } = await import("node:child_process");
    const bare = tmp("parley-bare-f3-");
    execFileSync("git", ["init", "--bare", "-b", "main"], {
      cwd: bare,
      stdio: "ignore",
    });
    const seed = tmp("parley-seed-f3-");
    const run = (args: string[]): string =>
      execFileSync("git", args, { cwd: seed, encoding: "utf8" }).trim();
    run(["init", "-b", "main"]);
    run(["config", "user.email", "test@parley.test"]);
    run(["config", "user.name", "parley test"]);
    fs.writeFileSync(path.join(seed, "f"), "x\n");
    run(["add", "-A"]);
    run(["commit", "-m", "i"]);
    const sha = run(["rev-parse", "HEAD"]);
    run(["remote", "add", "origin", bare]);
    run(["push", "-u", "origin", "main"]);

    // Real prepareClaimRepo so preflight actually pushes.
    const clones = tmp("parley-clones-f3-");
    const lease = sampleLease({
      task_id: "t-f3",
      name: null,
      repo: "/orch/missing",
      repo_key: "test.local/f3",
      repo_fetch_url: bare,
      base_sha: sha,
    });
    const transport = createFakeLeaseTransport({ leases: [lease] });
    const loop = new RunnerLoop({
      config: baseConfig({ repos: {} }),
      transport,
      adapters: new Map([["fake", stubAdapter()]]),
      fingerprint: () => emptyCaps,
      log: () => {},
      env: { ...process.env, PARLEY_HOME: tmp("parley-home-f3-") },
      host: {
        prepareClaimRepo: (l, cfg) =>
          prepareClaimRepo(l, { repos: cfg.repos, clonesDir: clones }),
        createWorktree: () => {
          throw new Error("simulated worktree failure");
        },
        removeWorktree: () => {},
        pushBranch: () => {},
        startHubProxy: async () => ({
          url: "http://127.0.0.1:1",
          port: 1,
          close: async () => {},
        }),
        materializeContext: () => {},
        materializeChildHub: () => {},
        spawnAndStream: async () => {
          throw new Error("vendor must not spawn");
        },
      },
    });
    await runUntilIdle(loop, transport);
    expect(
      failCalls(transport).some((e) => /failed to create worktree: simulated worktree failure/.test(e)),
    ).toBe(true);
    // Preflight branch should be gone from origin (best-effort cleanup).
    expect(() =>
      execFileSync("git", ["-C", bare, "rev-parse", "parley/t-f3"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ).toThrow();
  });

  it("fails a claimed lease when shutting down before execute", async () => {
    const lease = sampleLease();
    // The transport closes over the loop it stops, so the loop can only be
    // constructed after it — hand the callback a box to read through.
    const running: { loop: RunnerLoop | null } = { loop: null };
    const transport = createFakeLeaseTransport({
      leases: [
        () => {
          running.loop!.stop();
          return lease;
        },
      ],
    });
    const loop = new RunnerLoop(loopOpts(transport));
    running.loop = loop;
    await loop.run();
    expect(
      failCalls(transport).some((e) => /runner shutting down before execute/.test(e)),
    ).toBe(true);
  });
});


describe("opencode host-local database (#411)", () => {
  it("keeps recently modified chains missing from another runner's snapshot", async () => {
    const home = tmp("parley-opencode-runner-grace-");
    const dir = path.join(home, "vendors", "opencode", "runners", "gpu", "test-daemon", "chains", "t1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.db"), "fake");
    const transport = createFakeLeaseTransport();
    const register = transport.register.bind(transport);
    transport.register = async (req) => ({ ...await register(req), retained_attempt_roots: [] });
    const loop = new RunnerLoop({ config: baseConfig(), env: { PARLEY_HOME: home }, transport,
      adapters: new Map(), fingerprint: () => emptyCaps, log: () => {} });
    await loop.register();
    expect(fs.existsSync(dir)).toBe(true);
  });

  it.each([false, true])("discards a delayed registration snapshot spanning a complete lease execution (URL fallback: %s)", async (fallback) => {
    const home = tmp("parley-opencode-runner-generation-");
    let release!: () => void;
    let pendingRegistration!: Promise<void>;
    let calls = 0;
    let database!: string;
    const transport = createFakeLeaseTransport({ leases: [
      () => { pendingRegistration = loop.register(); return sampleLease({ task_id: "t1", vendor: "opencode" }); },
      () => { loop.stop(); return null; },
    ] });
    const register = transport.register.bind(transport);
    transport.register = async (req) => {
      const response = await register(req);
      if (++calls === 1 && fallback) delete response.opencode_namespace_id;
      if (calls === 2) await new Promise<void>((resolve) => { release = resolve; });
      return { ...response, retained_attempt_roots: [] };
    };
    const loop = new RunnerLoop({ config: baseConfig(), env: { PARLEY_HOME: home }, transport,
      adapters: new Map([["opencode", createOpencodeAdapter({ PARLEY_HOME: home })]]),
      fingerprint: () => emptyCaps, log: () => {}, host: { ...noopHost(),
        async spawnAndStream(_id, plan) {
          database = plan.env.OPENCODE_DB!;
          fs.writeFileSync(plan.env.OPENCODE_DB!, "fake");
          // Older than the grace window, so this test isolates the generation guard.
          fs.utimesSync(path.dirname(plan.env.OPENCODE_DB!), new Date(0), new Date(0));
          return 0;
        },
      },
    });
    await loop.run();
    release();
    await pendingRegistration;
    expect(fs.existsSync(database)).toBe(true);
  });

  it("resolves the lease chain on the runner host and protects it from lease env overrides", async () => {
    const home = tmp("parley-opencode-runner-home-");
    const transport = createFakeLeaseTransport({ leases: [sampleLease({
      task_id: "t2", vendor: "opencode", attempt_root_id: "t1",
      env: { OPENCODE_DB: "daemon-path.db" },
    })] });
    const loop = new RunnerLoop({
      config: baseConfig(), env: { PARLEY_HOME: home }, transport,
      adapters: new Map([["opencode", createOpencodeAdapter({ PARLEY_HOME: home })]]),
      fingerprint: () => emptyCaps, log: () => {},
      host: {
        ...noopHost(),
        async spawnAndStream(_id, plan) {
          loop.stop();
          expect(plan.env.OPENCODE_DB).toBe(path.join(home, "vendors", "opencode", "runners", "gpu", "test-daemon", "chains", "t1", "opencode.db"));
          expect(fs.existsSync(path.dirname(plan.env.OPENCODE_DB!))).toBe(true);
          return 0;
        },
      },
    });
    await loop.run();
    expect(failCalls(transport)).toEqual(["vendor child exited (code 0) without submitting a report"]);
  });

  it("scopes older daemons by URL when registration omits the namespace id", async () => {
    const home = tmp("parley-opencode-old-daemon-");
    const databases: string[] = [];
    for (const daemonUrl of ["http://daemon-a.example:9", "http://daemon-b.example:9", "http://daemon-a.example:9/"]) {
      const transport = createFakeLeaseTransport({ leases: [sampleLease({ task_id: "t1", vendor: "opencode" })] });
      const register = transport.register.bind(transport);
      transport.register = async (req) => {
        const response = await register(req);
        delete response.opencode_namespace_id;
        return response;
      };
      const loop = new RunnerLoop({ config: baseConfig({ daemonUrl }), env: { PARLEY_HOME: home }, transport,
        adapters: new Map([["opencode", createOpencodeAdapter({ PARLEY_HOME: home })]]),
        fingerprint: () => emptyCaps, log: () => {}, host: { ...noopHost(),
          async spawnAndStream(_id, plan) { databases.push(plan.env.OPENCODE_DB!); loop.stop(); return 0; },
        },
      });
      await loop.run();
    }
    expect(databases[0]).not.toBe(databases[1]);
    expect(databases[0]).toBe(databases[2]);
    for (const database of databases) {
      expect(path.relative(home, database)).toMatch(/^vendors\/opencode\/runners\/gpu\/[a-f0-9]{64}\/chains\/t1\/opencode.db$/);
    }
  });

  it.each(["legacy", "failed"])("retains then purges URL-hash chains after persistent-id registration (initial register: %s)", async (initial) => {
    const home = tmp("parley-opencode-runner-upgrade-");
    let database!: string;
    let upgraded = false;
    let retained = ["t1"];
    const transport = createFakeLeaseTransport({ leases: [
      sampleLease({ task_id: "t1", vendor: "opencode" }),
      () => { loop.stop(); return null; },
    ] });
    const register = transport.register.bind(transport);
    transport.register = async (request) => {
      if (!upgraded && initial === "failed") throw new Error("initial registration unavailable");
      const response = await register(request);
      if (!upgraded) delete response.opencode_namespace_id;
      return { ...response, retained_attempt_roots: retained };
    };
    const loop = new RunnerLoop({ config: baseConfig(), env: { PARLEY_HOME: home }, transport,
      adapters: new Map([["opencode", createOpencodeAdapter({ PARLEY_HOME: home })]]),
      fingerprint: () => emptyCaps, log: () => {}, host: { ...noopHost(),
        async spawnAndStream(_id, plan) {
          database = plan.env.OPENCODE_DB!;
          fs.writeFileSync(database, "session marker");
          return 0;
        },
      },
    });
    await loop.run();
    expect(path.relative(home, database)).toMatch(/^vendors\/opencode\/runners\/gpu\/[a-f0-9]{64}\/chains\/t1\/opencode.db$/);
    const directory = path.dirname(database);
    fs.utimesSync(directory, new Date(0), new Date(0));
    upgraded = true;
    await loop.register();
    expect(fs.readFileSync(database, "utf8")).toBe("session marker");
    retained = [];
    // The same grace window protects recent fallback directories after upgrade.
    fs.utimesSync(directory, new Date(), new Date());
    await loop.register();
    expect(fs.existsSync(database)).toBe(true);
    fs.utimesSync(directory, new Date(0), new Date(0));
    await loop.register();
    expect(fs.existsSync(directory)).toBe(false);
  });

  it("reports chain provenance with the fake opencode session stream", async () => {
    const home = tmp("parley-opencode-runner-provenance-");
    const bin = path.join(home, "fake-opencode.mjs");
    fs.writeFileSync(bin, `#!/usr/bin/env node
console.log(JSON.stringify({type: "step_start", sessionID: "ses_remote", part: {type: "step-start"}}));
`, { mode: 0o755 });
    const transport = createFakeLeaseTransport({ leases: [
      sampleLease({ task_id: "t1", vendor: "opencode" }),
      () => { loop.stop(); return null; },
    ] });
    const loop = new RunnerLoop({ config: baseConfig(), env: { PARLEY_HOME: home }, transport,
      adapters: new Map([["opencode", createOpencodeAdapter({ PARLEY_HOME: home, PARLEY_OPENCODE_BIN: bin })]]),
      fingerprint: () => emptyCaps, log: () => {}, host: noopHost({ noSpawn: true }),
    });
    await loop.run();
    const stream = transport.calls.filter((call) => call.verb === "events" && call.lines.some((line) => line.includes("ses_remote")));
    expect(stream).toHaveLength(1);
    expect(stream[0]).toMatchObject({ provenance: { opencode_chain_session: true } });
  });

  it("re-registration purges only orphaned databases and never sweeps during an in-flight task", async () => {
    const home = tmp("parley-opencode-runner-gc-");
    const chains = path.join(home, "vendors", "opencode", "runners", "gpu", "test-daemon", "chains");
    const local = path.join(home, "vendors", "opencode", "chains", "t9");
    const otherRunner = path.join(home, "vendors", "opencode", "runners", "other", "test-daemon", "chains", "t9");
    const otherDaemon = path.join(home, "vendors", "opencode", "runners", "gpu", "other-daemon", "chains", "t9");
    for (const dir of [local, otherRunner, otherDaemon]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "opencode.db"), "keep");
      fs.utimesSync(dir, new Date(0), new Date(0));
    }
    for (const id of ["t1", "t9"]) {
      fs.mkdirSync(path.join(chains, id), { recursive: true });
      fs.writeFileSync(path.join(chains, id, "opencode.db"), "fake");
      fs.utimesSync(path.join(chains, id), new Date(0), new Date(0));
    }
    const transport = createFakeLeaseTransport({ leases: [
      sampleLease({ task_id: "t2", vendor: "opencode", attempt_root_id: "t1" }),
      () => { loop.stop(); return null; },
    ] });
    const register = transport.register.bind(transport);
    let retained = ["t1"];
    transport.register = async (request) => ({ ...await register(request), retained_attempt_roots: retained });
    const loop = new RunnerLoop({
      config: baseConfig(), env: { PARLEY_HOME: home }, transport,
      adapters: new Map([["opencode", createOpencodeAdapter({ PARLEY_HOME: home })]]),
      fingerprint: () => emptyCaps, log: () => {},
      host: {
        ...noopHost(),
        async spawnAndStream(_id, plan) {
          fs.writeFileSync(plan.env.OPENCODE_DB!, "fake");
          retained = [];
          await loop.register();
          expect(fs.existsSync(plan.env.OPENCODE_DB!)).toBe(true);
          return 0;
        },
      },
    });
    await loop.register();
    expect(fs.existsSync(path.join(chains, "t1"))).toBe(true);
    expect(fs.existsSync(path.join(chains, "t9"))).toBe(false);
    for (const dir of [local, otherRunner, otherDaemon]) {
      expect(fs.readFileSync(path.join(dir, "opencode.db"), "utf8")).toBe("keep");
    }
    await loop.run();
    expect(failCalls(transport)).toEqual(["vendor child exited (code 0) without submitting a report"]);
    fs.utimesSync(path.join(chains, "t1"), new Date(0), new Date(0));
    await loop.register();
    expect(fs.existsSync(path.join(chains, "t1"))).toBe(false);
  });
});
