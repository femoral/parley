import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyGrokProbeError,
  createGrokAdapter,
  decideGrokPermissionProbe,
  formatGrokSandboxUnenforceableError,
  isGrokSandboxRefusalSignature,
  isSandboxedGrokPosture,
} from "../src/adapters/grok.js";
import type { HubInfo, SandboxMode, TaskSpec } from "../src/adapters/types.js";
import { createWorktree, excludeMaterializedFiles } from "../src/worktree.js";
import { makeGitRepo } from "./helpers.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/grok/", import.meta.url));
const HUB: HubInfo = {
  url: "http://127.0.0.1:54321/mcp",
  headers: { "x-parley-task": "t7" },
};

/** MCP discovery shape observed in grok 1.0.41 (4220f3b224a6). */
const MCP_SERVERS_JSON = JSON.stringify([{
  name: "parley",
  transport: "http",
  target: "http://127.0.0.1:9/mcp",
  // Real output uses an absolute path; keep local paths out of the fixture.
  source: { type: "configToml", path: "<task>/.grok/config.toml" },
}]);

/** A TaskSpec with the given posture; overrides merge over the defaults. */
function spec(overrides: Partial<TaskSpec> = {}): TaskSpec {
  return {
    id: "t7",
    name: null,
    prompt: "do the thing",
    vendor: "grok",
    model: null,
    effort: null,
    cwd: "/work/tree",
    sandbox: "workspace",
    network: true,
    answerTimeoutMs: 30 * 60 * 1000,
    extraArgs: [],
    ...overrides,
  };
}

/** The five Claude-config scanner vars the adapter turns off per child. */
const SCANNERS = [
  "GROK_CLAUDE_SKILLS_ENABLED",
  "GROK_CLAUDE_RULES_ENABLED",
  "GROK_CLAUDE_AGENTS_ENABLED",
  "GROK_CLAUDE_MCPS_ENABLED",
  "GROK_CLAUDE_HOOKS_ENABLED",
];

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * A fake `grok` whose `inspect --json` succeeds (permission probe happy path).
 * Golden prepare/resume tests must not depend on a real grok or bubblewrap
 * (#247: sandboxed probe failures reject prepare on this host).
 */
function happyGrokBin(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parley-grok-happy-"));
  scratch.push(dir);
  const file = path.join(dir, "grok");
  fs.writeFileSync(
    file,
    `#!/bin/sh\nif [ "$1" = "inspect" ]; then echo '{"permissions":{"loaded":0,"sources":[]},"projectTrusted":true,"mcpServers":${MCP_SERVERS_JSON}}'; fi\n`,
    { mode: 0o755 },
  );
  return file;
}

/** Adapter with a successful inspect probe unless the caller overrides the bin. */
function adapter(env: NodeJS.ProcessEnv = {}) {
  if (env.PARLEY_GROK_BIN !== undefined) return createGrokAdapter(env);
  return createGrokAdapter({ ...env, PARLEY_GROK_BIN: happyGrokBin() });
}

describe("grok adapter — prepare argv (golden)", () => {
  it("builds the pinned headless streaming-json invocation", async () => {
    const bin = happyGrokBin();
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(spec(), HUB);
    expect(plan.argv).toEqual([
      bin,
      "-p",
      "do the thing",
      "--output-format",
      "streaming-json",
      "--no-auto-update",
      "--always-approve",
      "--trust",
      "--cwd",
      "/work/tree",
    ]);
    expect(plan.cwd).toBe("/work/tree");
  });

  it("passes the model through with -m when set, omits it otherwise", async () => {
    expect((await adapter().prepare(spec({ model: "grok-4.5" }), HUB)).argv).toContain("-m");
    expect((await adapter().prepare(spec({ model: "grok-4.5" }), HUB)).argv).toContain("grok-4.5");
    expect((await adapter().prepare(spec({ model: null }), HUB)).argv).not.toContain("-m");
  });

  it("passes reasoning effort through with --reasoning-effort when set, omits it otherwise", async () => {
    const bin = happyGrokBin();
    const withEffort = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ effort: "high" }),
      HUB,
    );
    expect(withEffort.argv).toEqual([
      bin,
      "-p",
      "do the thing",
      "--output-format",
      "streaming-json",
      "--no-auto-update",
      "--always-approve",
      "--trust",
      "--cwd",
      "/work/tree",
      "--reasoning-effort",
      "high",
    ]);
    const withoutEffort = await adapter().prepare(spec({ effort: null }), HUB);
    expect(withoutEffort.argv).not.toContain("--reasoning-effort");
  });

  it("carries reasoning effort through resume identically to prepare", async () => {
    const plan = await adapter().resume(
      spec({ prompt: "the answer", sessionId: "sess-1", effort: "low" }),
      HUB,
    );
    expect(plan.argv).toContain("--reasoning-effort");
    expect(plan.argv).toContain("low");
  });

  it("honours PARLEY_GROK_BIN override", async () => {
    // Probe is fail-open on missing binary, so argv is still produced.
    const a = createGrokAdapter({ PARLEY_GROK_BIN: "/opt/grok/grok" });
    expect((await a.prepare(spec({ sandbox: "full" }), HUB)).argv[0]).toBe("/opt/grok/grok");
  });

  it("declares OS-sandbox enforcement including workspace gitdir grants (#279/#278)", () => {
    const a = createGrokAdapter({ PARLEY_GROK_BIN: "/opt/grok/grok" });
    expect(a.enforcement["read-only"].level).toBe("enforced");
    expect(a.enforcement.workspace.level).toBe("enforced");
    expect(a.enforcement.full.level).toBe("enforced");
    expect(a.enforcement["network:false"].level).toBe("enforced");
    expect(a.enforcement.workspace.via).toMatch(/gitdir/);
    expect(a.writableGitMetadata).toBe(true);
  });
});

describe("grok adapter — resume argv (golden)", () => {
  it("resumes the persisted session with -r and the answer prompt", async () => {
    const bin = happyGrokBin();
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).resume(
      spec({ prompt: "the answer", sessionId: "sess-abc" }),
      HUB,
    );
    expect(plan.argv).toEqual([
      bin,
      "-p",
      "the answer",
      "-r",
      "sess-abc",
      "--output-format",
      "streaming-json",
      "--no-auto-update",
      "--always-approve",
      "--trust",
      "--cwd",
      "/work/tree",
    ]);
  });

  it("re-materializes the MCP config on resume", async () => {
    const plan = await adapter().resume(spec({ sessionId: "sess-abc" }), HUB);
    expect(plan.files.map((f) => f.path)).toContain(".grok/config.toml");
  });

  it("rejects a resume without a session id (would silently start a fresh session)", async () => {
    await expect(adapter().resume(spec(), HUB)).rejects.toThrow(/no session id/);
  });
});

describe("grok adapter — env across the sandbox-posture matrix (golden)", () => {
  it.each(["read-only", "workspace", "full"] as const)(
    "trusts the task directory on fresh and resumed %s spawns (#408)",
    async (sandbox) => {
      const a = adapter();
      const task = spec({ sandbox, sessionId: "sess-trust" });
      expect((await a.prepare(task, HUB)).argv).toContain("--trust");
      expect((await a.resume(task, HUB)).argv).toContain("--trust");
    },
  );

  /** Default gitdirs used by matrix content assertions (worktree-shaped task). */
  const GIT_DIR = "/repo/.git/worktrees/t7";
  const GIT_COMMON = "/repo/.git";

  const cases: {
    sandbox: SandboxMode;
    network: boolean;
    expectSandbox: string;
    extra: Record<string, string>;
    /** Custom profile materializes for every sandboxed posture (#278). */
    sandboxToml: boolean;
    /** Built-in base the custom profile must extend (when present). */
    extendsBase?: string;
    /** Whether the profile must set restrict_network = true. */
    restrictNetwork?: boolean;
    /** Whether the profile must grant both gitdirs via read_write. */
    readWrite?: boolean;
  }[] = [
    {
      sandbox: "workspace",
      network: true,
      expectSandbox: "parley-restricted",
      extra: { GROK_SANDBOX_AUTO_ALLOW_BASH: "1" },
      sandboxToml: true,
      extendsBase: "workspace",
      restrictNetwork: false,
      readWrite: true,
    },
    {
      sandbox: "workspace",
      network: false,
      expectSandbox: "parley-restricted",
      extra: { GROK_SANDBOX_AUTO_ALLOW_BASH: "1" },
      sandboxToml: true,
      extendsBase: "workspace",
      restrictNetwork: true,
      readWrite: true,
    },
    {
      sandbox: "read-only",
      network: true,
      expectSandbox: "parley-restricted",
      extra: { GROK_WRITE_FILE: "0" },
      sandboxToml: true,
      extendsBase: "read-only",
      restrictNetwork: false,
      // read-only grants no writes (same as codex writable_roots).
      readWrite: false,
    },
    {
      sandbox: "read-only",
      network: false,
      expectSandbox: "parley-restricted",
      extra: { GROK_WRITE_FILE: "0" },
      sandboxToml: true,
      extendsBase: "read-only",
      restrictNetwork: true,
      readWrite: false,
    },
    { sandbox: "full", network: true, expectSandbox: "off", extra: {}, sandboxToml: false },
    // full ignores network:false — danger-full-access is inherently network-on.
    { sandbox: "full", network: false, expectSandbox: "off", extra: {}, sandboxToml: false },
  ];

  for (const c of cases) {
    it(`${c.sandbox} + network:${c.network} → GROK_SANDBOX=${c.expectSandbox}`, async () => {
      const plan = await adapter().prepare(
        spec({
          sandbox: c.sandbox,
          network: c.network,
          gitDir: GIT_DIR,
          gitCommonDir: GIT_COMMON,
        }),
        HUB,
      );
      expect(plan.env.GROK_SANDBOX).toBe(c.expectSandbox);
      for (const [k, v] of Object.entries(c.extra)) expect(plan.env[k]).toBe(v);
      // Claude scanners always disabled.
      for (const key of SCANNERS) expect(plan.env[key]).toBe("0");
      // Every sandboxed posture materializes a custom profile; full never does.
      const sb = plan.files.find((f) => f.path === ".grok/sandbox.toml");
      expect(Boolean(sb)).toBe(c.sandboxToml);
      if (c.sandboxToml && sb !== undefined) {
        expect(sb.contents).toContain("[profiles.parley-restricted]");
        expect(sb.contents).toContain(`extends = "${c.extendsBase}"`);
        if (c.restrictNetwork) {
          expect(sb.contents).toContain("restrict_network = true");
        } else {
          expect(sb.contents).not.toContain("restrict_network");
        }
        if (c.readWrite) {
          // Neuter proof: delete the read_write emission in sandboxToml and
          // this assertion (plus the dedicated content tests below) fails.
          expect(sb.contents).toContain(
            `read_write = ["${GIT_DIR}", "${GIT_COMMON}"]`,
          );
        } else {
          expect(sb.contents).not.toContain("read_write");
        }
      }
    });
  }

  it("resume carries the identical posture env as prepare", async () => {
    const a = adapter();
    const s = spec({ sandbox: "read-only", network: false, sessionId: "sess-1" });
    const prepared = await a.prepare(s, HUB);
    const resumed = await a.resume(s, HUB);
    expect(resumed.env.GROK_SANDBOX).toBe(prepared.env.GROK_SANDBOX);
    expect(resumed.env.GROK_WRITE_FILE).toBe(prepared.env.GROK_WRITE_FILE);
  });
});

describe("grok adapter — env passthrough & leak control", () => {
  it("passes XAI_API_KEY through only when the parent set it", async () => {
    expect((await adapter({ XAI_API_KEY: "xai-secret" }).prepare(spec(), HUB)).env.XAI_API_KEY).toBe(
      "xai-secret",
    );
    expect("XAI_API_KEY" in (await adapter().prepare(spec(), HUB)).env).toBe(false);
  });

  it("gates the Claude-settings permission import on prepare and resume (#179)", async () => {
    // The scanner vars don't cover grok's permission-rule import from
    // ~/.claude/settings.json; a user-scope NotebookEdit deny otherwise maps to
    // deny-all-edits in the child. Verified against grok 0.2.106.
    const a = adapter();
    const prepared = await a.prepare(spec(), HUB);
    expect(prepared.env._GROK_CLAUDE_MARKER_OVERRIDE).toBe("1");
    const resumed = await a.resume(spec({ sessionId: "sess-1" }), HUB);
    expect(resumed.env._GROK_CLAUDE_MARKER_OVERRIDE).toBe("1");
  });

  it("pins MCP_TIMEOUT so a parent (Claude) value cannot leak into the child", async () => {
    // Even when the parent env exports its own MCP_TIMEOUT, the plan overrides it
    // (the engine spreads SpawnPlan.env over process.env, so ours wins).
    expect((await adapter({ MCP_TIMEOUT: "600000" }).prepare(spec(), HUB)).env.MCP_TIMEOUT).toBe(
      "30000",
    );
  });

  it("sets GROK_XAI_API_BASE_URL to the daemon proxy path when parent did not override (#95)", async () => {
    const plan = await adapter().prepare(spec({ id: "t7" }), HUB);
    expect(plan.env.GROK_XAI_API_BASE_URL).toBe("http://127.0.0.1:54321/xai/t7/v1");
  });

  it("omits GROK_XAI_API_BASE_URL from plan.env when the parent already set it", async () => {
    // Parent override must not be clobbered: engine spawn is
    // `{...process.env, ...plan.env}`, so omitting the key keeps the parent value.
    const plan = await adapter({
      GROK_XAI_API_BASE_URL: "https://custom.example/v1",
    }).prepare(spec(), HUB);
    expect("GROK_XAI_API_BASE_URL" in plan.env).toBe(false);
  });

  it("derives the proxy URL from the hub origin + task id on resume too", async () => {
    const hub: HubInfo = {
      url: "http://127.0.0.1:9999/mcp",
      headers: { "x-parley-task": "task-r" },
    };
    const plan = await adapter().resume(spec({ id: "task-r", sessionId: "sess-1" }), hub);
    expect(plan.env.GROK_XAI_API_BASE_URL).toBe("http://127.0.0.1:9999/xai/task-r/v1");
  });
});

describe("grok adapter — materialized .grok/config.toml", () => {
  it("carries the MCP endpoint, correlation header, worktree-never, and approval posture", async () => {
    const plan = await adapter().prepare(spec(), HUB);
    const config = plan.files.find((f) => f.path === ".grok/config.toml");
    expect(config).toBeDefined();
    const toml = config!.contents;
    expect(toml).toContain('new_session_worktree_mode = "never"');
    expect(toml).toContain('permission_mode = "always-approve"');
    expect(toml).toContain("[mcp_servers.parley]");
    expect(toml).toContain('type = "http"');
    expect(toml).toContain('url = "http://127.0.0.1:54321/mcp"');
    expect(toml).toContain("[mcp_servers.parley.headers]");
    expect(toml).toContain('"x-parley-task" = "t7"');
  });

  it("escapes quotes, backslashes, and control characters in TOML values", async () => {
    const hub: HubInfo = {
      url: 'http://127.0.0.1:1/mcp?q="x"\\y',
      headers: { "x-parley-task": "t1\nInjected = true" },
    };
    const plan = await adapter().prepare(spec(), hub);
    const toml = plan.files.find((f) => f.path === ".grok/config.toml")!.contents;
    expect(toml).toContain('url = "http://127.0.0.1:1/mcp?q=\\"x\\"\\\\y"');
    // The newline is escaped, so no injected config line appears.
    expect(toml).toContain('"x-parley-task" = "t1\\u000aInjected = true"');
    expect(toml).not.toMatch(/^Injected = true$/m);
  });

  it("the no-network sandbox.toml extends the base built-in with restrict_network", async () => {
    const plan = await adapter().prepare(
      spec({
        sandbox: "workspace",
        network: false,
        gitDir: "/repo/.git/worktrees/t7",
        gitCommonDir: "/repo/.git",
      }),
      HUB,
    );
    const sb = plan.files.find((f) => f.path === ".grok/sandbox.toml");
    expect(sb).toBeDefined();
    expect(sb!.contents).toContain("[profiles.parley-restricted]");
    expect(sb!.contents).toContain('extends = "workspace"');
    expect(sb!.contents).toContain("restrict_network = true");
    expect(sb!.contents).toContain(
      'read_write = ["/repo/.git/worktrees/t7", "/repo/.git"]',
    );
  });
});

describe("grok adapter — sandbox.toml gitdir grants (#278)", () => {
  it("workspace + network-on: profile has read_write for both gitdirs, no restrict_network", async () => {
    const plan = await adapter().prepare(
      spec({
        sandbox: "workspace",
        network: true,
        gitDir: "/repo/.git/worktrees/t7",
        gitCommonDir: "/repo/.git",
      }),
      HUB,
    );
    expect(plan.env.GROK_SANDBOX).toBe("parley-restricted");
    const sb = plan.files.find((f) => f.path === ".grok/sandbox.toml");
    expect(sb).toBeDefined();
    expect(sb!.contents).toContain('extends = "workspace"');
    expect(sb!.contents).not.toContain("restrict_network");
    // Neuter proof: if the read_write line is deleted from sandboxToml, this fails.
    expect(sb!.contents).toContain(
      'read_write = ["/repo/.git/worktrees/t7", "/repo/.git"]',
    );
  });

  it("workspace + network-off: profile has both read_write and restrict_network", async () => {
    const plan = await adapter().prepare(
      spec({
        sandbox: "workspace",
        network: false,
        gitDir: "/repo/.git/worktrees/t7",
        gitCommonDir: "/repo/.git",
      }),
      HUB,
    );
    const sb = plan.files.find((f) => f.path === ".grok/sandbox.toml")!.contents;
    expect(sb).toContain("restrict_network = true");
    expect(sb).toContain('read_write = ["/repo/.git/worktrees/t7", "/repo/.git"]');
  });

  it("workspace with gitDir/gitCommonDir undefined: profile materializes without read_write", async () => {
    // --cwd tasks bypass the worktree; no gitdirs. Empty-of-grants profile is
    // still materialized (pure extends) so GROK_SANDBOX stays uniform.
    const plan = await adapter().prepare(
      spec({ sandbox: "workspace", network: true }),
      HUB,
    );
    expect(plan.env.GROK_SANDBOX).toBe("parley-restricted");
    const sb = plan.files.find((f) => f.path === ".grok/sandbox.toml");
    expect(sb).toBeDefined();
    expect(sb!.contents).toContain('extends = "workspace"');
    expect(sb!.contents).not.toContain("read_write");
    expect(sb!.contents).not.toContain("restrict_network");
  });

  it("deduplicates when gitDir === gitCommonDir", async () => {
    const plan = await adapter().prepare(
      spec({
        sandbox: "workspace",
        network: true,
        gitDir: "/repo/.git",
        gitCommonDir: "/repo/.git",
      }),
      HUB,
    );
    const sb = plan.files.find((f) => f.path === ".grok/sandbox.toml")!.contents;
    expect(sb).toContain('read_write = ["/repo/.git"]');
    // Single entry — the path must not appear twice in the array.
    expect(sb.match(/\/repo\/\.git/g)).toHaveLength(1);
  });

  it("escapes a gitDir path containing a quote or backslash (TOML-safe)", async () => {
    // Mirror codex.test.ts writable_roots escaping (~line 184-190).
    const gitDir = String.raw`/repo/my "worktree"\t1/.git/worktrees/t1`;
    const plan = await adapter().prepare(
      spec({ sandbox: "workspace", network: true, gitDir }),
      HUB,
    );
    const sb = plan.files.find((f) => f.path === ".grok/sandbox.toml")!.contents;
    expect(sb).toContain(
      String.raw`read_write = ["/repo/my \"worktree\"\\t1/.git/worktrees/t1"]`,
    );
  });

  it("full never materializes sandbox.toml even with gitdirs set", async () => {
    const plan = await adapter().prepare(
      spec({
        sandbox: "full",
        gitDir: "/repo/.git/worktrees/t7",
        gitCommonDir: "/repo/.git",
      }),
      HUB,
    );
    expect(plan.files.some((f) => f.path === ".grok/sandbox.toml")).toBe(false);
    expect(plan.env.GROK_SANDBOX).toBe("off");
  });

  it("resume maps gitdir grants identically to prepare", async () => {
    const a = adapter();
    const s = spec({
      sandbox: "workspace",
      network: true,
      gitDir: "/repo/.git/worktrees/t7",
      gitCommonDir: "/repo/.git",
      sessionId: "sess-1",
    });
    const prepared = await a.prepare(s, HUB);
    const resumed = await a.resume(s, HUB);
    const prepToml = prepared.files.find((f) => f.path === ".grok/sandbox.toml")!.contents;
    const resumeToml = resumed.files.find((f) => f.path === ".grok/sandbox.toml")!.contents;
    expect(resumeToml).toBe(prepToml);
    expect(resumed.env.GROK_SANDBOX).toBe(prepared.env.GROK_SANDBOX);
  });
});

describe("grok adapter — parseEvent (tolerant)", () => {
  const adapter = createGrokAdapter({});

  it("maps text chunks to messages and end to session_meta", () => {
    expect(adapter.parseEvent('{"type":"text","data":"Hi"}')).toEqual([
      { kind: "message", text: "Hi" },
    ]);
    expect(
      adapter.parseEvent('{"type":"end","stopReason":"EndTurn","sessionId":"sid-9"}'),
    ).toEqual([{ kind: "session_meta", session_id: "sid-9" }]);
  });

  it("treats thought chunks as opaque (no normalized event)", () => {
    expect(adapter.parseEvent('{"type":"thought","data":"hmm"}')).toEqual([]);
  });

  it("never throws on unknown, changed, or malformed shapes", () => {
    expect(adapter.parseEvent('{"type":"totally_new_kind","x":1}')).toEqual([]);
    expect(adapter.parseEvent('{"no":"type"}')).toEqual([]);
    expect(adapter.parseEvent("not json at all")).toEqual([]);
    expect(adapter.parseEvent("42")).toEqual([]);
    expect(adapter.parseEvent("")).toEqual([]);
    expect(adapter.parseEvent('{"type":"end"}')).toEqual([
      { kind: "session_meta", session_id: undefined },
    ]);
  });

  it("surfaces error/fatal events tagged for diag.log (#186)", () => {
    // Tagged with PARLEY-DIAG so they land in diag.log — grok's stream has no
    // structured tool/denial events, so this is its only anomaly channel.
    expect(adapter.parseEvent('{"type":"error","message":"boom"}')).toEqual([
      { kind: "error", fatal: false, text: "PARLEY-DIAG error: boom" },
    ]);
    expect(adapter.parseEvent('{"type":"fatal","message":"dead"}')).toEqual([
      { kind: "error", fatal: true, text: "PARLEY-DIAG fatal: dead" },
    ]);
  });
});

describe("grok adapter — probe classifier pure functions (#247)", () => {
  const BWRAP_MSG =
    "error: this sandbox could not enforce its mount-namespace deny set on Linux " +
    "(bubblewrap missing/unusable). Refusing to start with denied paths unprotected. " +
    "(bwrap exec failed: No such file or directory (os error 2))";

  it("treats workspace and read-only as sandboxed, full as not", () => {
    expect(isSandboxedGrokPosture("workspace")).toBe(true);
    expect(isSandboxedGrokPosture("read-only")).toBe(true);
    expect(isSandboxedGrokPosture("full")).toBe(false);
  });

  it("matches grok's sandbox-refusal signature and ignores unrelated text", () => {
    expect(isGrokSandboxRefusalSignature(BWRAP_MSG)).toBe(true);
    expect(isGrokSandboxRefusalSignature("Command failed: grok inspect --json")).toBe(false);
    expect(isGrokSandboxRefusalSignature("some other error")).toBe(false);
  });

  it("classifies ENOENT and timeout as unavailable, other errors as failed", () => {
    const enoent = Object.assign(new Error("spawn grok ENOENT"), { code: "ENOENT" });
    expect(classifyGrokProbeError(enoent)).toEqual({
      kind: "unavailable",
      reason: "missing_binary",
      message: "spawn grok ENOENT",
    });
    const timeout = Object.assign(new Error("Command timed out"), { killed: true });
    expect(classifyGrokProbeError(timeout)).toEqual({
      kind: "unavailable",
      reason: "timeout",
      message: "Command timed out",
    });
    expect(classifyGrokProbeError(new Error("Command failed: exit 3"))).toEqual({
      kind: "failed",
      message: "Command failed: exit 3",
    });
  });

  it("fail-open: permission hit, shape drift, missing binary, timeout, full+failure", () => {
    expect(decideGrokPermissionProbe({ kind: "ok", loaded: 0, sources: "" }, "workspace")).toEqual({
      action: "quiet",
    });
    const hit = decideGrokPermissionProbe(
      { kind: "ok", loaded: 2, sources: "a" },
      "workspace",
    );
    expect(hit.action).toBe("diagnostic");
    if (hit.action === "diagnostic") {
      expect(hit.text).toMatch(/^PARLEY-DIAG claude_permission_import loaded=2/);
    }

    const shape = decideGrokPermissionProbe(
      { kind: "shape_drift", message: "unrecognized shape" },
      "workspace",
    );
    expect(shape).toEqual({
      action: "diagnostic",
      text: "PARLEY-DIAG permission_probe failed: unrecognized shape",
    });

    const missing = decideGrokPermissionProbe(
      { kind: "unavailable", reason: "missing_binary", message: "ENOENT" },
      "workspace",
    );
    expect(missing.action).toBe("diagnostic");

    const timedOut = decideGrokPermissionProbe(
      { kind: "unavailable", reason: "timeout", message: "timeout" },
      "read-only",
    );
    expect(timedOut.action).toBe("diagnostic");

    const fullFail = decideGrokPermissionProbe(
      { kind: "failed", message: BWRAP_MSG },
      "full",
    );
    expect(fullFail.action).toBe("diagnostic");
  });

  it("fatal path: sandboxed + sandbox-refusal signature → sharp actionable error", () => {
    for (const sandbox of ["workspace", "read-only"] as const) {
      const decision = decideGrokPermissionProbe({ kind: "failed", message: BWRAP_MSG }, sandbox);
      expect(decision.action).toBe("fatal");
      if (decision.action === "fatal") {
        expect(decision.error).toContain(`sandbox posture "${sandbox}"`);
        expect(decision.error).toMatch(/bubblewrap missing or unusable/i);
        expect(decision.error).toContain('sandbox: "full"');
        expect(decision.error).not.toMatch(/apt install/);
        expect(decision.error).toBe(
          formatGrokSandboxUnenforceableError(sandbox, {
            signatureMatched: true,
            probeMessage: BWRAP_MSG,
          }),
        );
      }
    }
  });

  it("drift fallback: sandboxed + failed without signature still fails prepare", () => {
    const raw = "Command failed: grok inspect --json\nsome new refusal wording";
    const decision = decideGrokPermissionProbe({ kind: "failed", message: raw }, "workspace");
    expect(decision.action).toBe("fatal");
    if (decision.action === "fatal") {
      expect(decision.error).toContain('sandbox posture "workspace"');
      expect(decision.error).toContain(raw);
      expect(decision.error).toContain('sandbox: "full"');
      expect(decision.error).not.toMatch(/apt install/);
    }
  });
});

describe("grok adapter — preflight permission probe (#186 / #247)", () => {
  /** Private temp cwd for probe tests — never write into shared $TMPDIR (#334 D2). */
  function probeCwd(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parley-grok-probe-cwd-"));
    scratch.push(dir);
    return dir;
  }

  /** A fake `grok` binary whose `inspect --json` prints the given JSON. */
  function stubBin(script: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parley-grok-stub-"));
    scratch.push(dir);
    const file = path.join(dir, "grok");
    fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return file;
  }

  function inspectStub(json: string): string {
    return stubBin(`if [ "$1" = "inspect" ]; then echo '${json}'; fi`);
  }

  /** Stub that fails inspect with the given stderr (exit 1). */
  function inspectFailStub(stderr: string): string {
    // Escape for single-quoted shell string.
    const escaped = stderr.replace(/'/g, `'\\''`);
    return stubBin(`if [ "$1" = "inspect" ]; then echo '${escaped}' >&2; exit 1; fi`);
  }

  const BWRAP_REFUSAL =
    "error: this sandbox could not enforce its mount-namespace deny set on Linux " +
    "(bubblewrap missing/unusable). Refusing to start with denied paths unprotected. " +
    "(bwrap exec failed: No such file or directory (os error 2))";

  it.each([true, false])(
    "reports missing parley config on fresh/resumed spawns with projectTrusted=%s (#408)",
    async (projectTrusted) => {
      const bin = inspectStub(JSON.stringify({
        permissions: { loaded: 0, sources: [] },
        projectTrusted,
        mcpServers: [{
          name: "other",
          transport: "http",
          target: "http://127.0.0.1:9/mcp",
          source: { type: "configToml", path: "<task>/.grok/config.toml" },
        }],
      }));
      const a = createGrokAdapter({ PARLEY_GROK_BIN: bin });
      for (const sandbox of ["read-only", "workspace", "full"] as const) {
        const task = spec({ cwd: probeCwd(), sandbox, sessionId: "sess-mcp" });
        for (const plan of [await a.prepare(task, HUB), await a.resume(task, HUB)]) {
          expect(plan.diagnostics).toHaveLength(1);
          expect(plan.diagnostics![0]).toMatch(/^PARLEY-DIAG mcp_probe missing parley server/);
          expect(plan.diagnostics![0]).toContain("grok inspect --json");
          expect(plan.diagnostics![0]).not.toContain("--trust");
        }
      }
    },
  );

  it.each(["read-only", "workspace", "full"] as const)(
    "preflight omits unsupported --trust with the generated config and the %s child env (#408)",
    async (sandbox) => {
      const bin = stubBin(`if [ "$1" = "inspect" ]; then
  printf "%s\\n" "$@" >> inspect-argv.log
  case " $* " in
    *" --trust "*) echo "error: unexpected argument '--trust' found" >&2; exit 2 ;;
  esac
  if [ ! -f .grok/config.toml ] || ! grep -q '\\[mcp_servers.parley\\]' .grok/config.toml; then
    echo '{"projectTrusted":true,"mcpServers":[],"permissions":{"loaded":0}}'; exit 0
  fi
  if [ "$MCP_TIMEOUT" != "30000" ] || [ "$_GROK_CLAUDE_MARKER_OVERRIDE" != "1" ]; then exit 3; fi
  if [ "$GROK_SANDBOX" != "${sandbox === "full" ? "off" : "parley-restricted"}" ]; then exit 3; fi
  echo '{"projectTrusted":false,"mcpServers":${MCP_SERVERS_JSON},"permissions":{"loaded":0}}'
fi`);
      const a = createGrokAdapter({ PARLEY_GROK_BIN: bin });
      const task = spec({ cwd: probeCwd(), sandbox, sessionId: "sess-trust" });
      for (const plan of [await a.prepare(task, HUB), await a.resume(task, HUB)]) {
        expect(plan.diagnostics).toEqual([]);
        expect(plan.argv).toContain("--trust");
      }
      expect(fs.readFileSync(path.join(task.cwd, "inspect-argv.log"), "utf8").trim().split("\n"))
        .toEqual(["inspect", "--json", "inspect", "--json"]);
    },
  );

  it("reports missing parley config even when the permission shape drifts (#408)", async () => {
    const bin = inspectStub(`{"projectTrusted":false,"mcpServers":[]}`);
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ cwd: probeCwd() }), HUB,
    );
    expect(plan.diagnostics).toEqual([
      expect.stringMatching(/^PARLEY-DIAG permission_probe failed:/),
      expect.stringMatching(/^PARLEY-DIAG mcp_probe missing parley server/),
    ]);
  });

  it("does not flag odd entries beside a parley server (#408)", async () => {
    const bin = inspectStub(JSON.stringify({
      permissions: { loaded: 0 },
      mcpServers: [{ transport: "http" }, { name: "parley", transport: "http" }],
    }));
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ cwd: probeCwd() }), HUB,
    );
    expect(plan.diagnostics).toEqual([]);
  });

  it.each([
    { name: "absent field", mcpServers: undefined },
    { name: "null", mcpServers: null },
    { name: "name-keyed map", mcpServers: { parley: { type: "http" } } },
    { name: "string", mcpServers: "parley" },
    { name: "non-server entries", mcpServers: [null] },
    { name: "nameless server", mcpServers: [{ transport: "http" }] },
    { name: "non-string name", mcpServers: [{ name: 1 }] },
  ])("stays fail-open with one shape-drift diagnostic for $name (#408)", async ({ mcpServers }) => {
    const bin = inspectStub(JSON.stringify({ permissions: { loaded: 0 }, mcpServers }));
    const a = createGrokAdapter({ PARLEY_GROK_BIN: bin });
    for (const sandbox of ["read-only", "workspace", "full"] as const) {
      const task = spec({ cwd: probeCwd(), sandbox, sessionId: "sess-shape" });
      for (const plan of [await a.prepare(task, HUB), await a.resume(task, HUB)]) {
        expect(plan.diagnostics).toEqual([
          expect.stringMatching(/^PARLEY-DIAG mcp_probe unrecognized mcpServers shape/),
        ]);
        expect(plan.argv).toContain("--trust");
      }
    }
  });

  it("emits a tagged diagnostic when Claude permission rules would load", async () => {
    const bin = inspectStub(
      `{"permissions":{"loaded":9,"sources":["~/.claude/settings.json (settings)"]},"projectTrusted":true,"mcpServers":${MCP_SERVERS_JSON}}`,
    );
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ cwd: probeCwd() }),
      HUB,
    );
    expect(plan.diagnostics).toHaveLength(1);
    expect(plan.diagnostics![0]).toMatch(/^PARLEY-DIAG claude_permission_import loaded=9/);
    expect(plan.diagnostics![0]).toContain("~/.claude/settings.json (settings)");
  });

  it("stays quiet when zero rules load (the expected post-#179 state)", async () => {
    const bin = inspectStub(`{"permissions":{"loaded":0,"sources":[]},"projectTrusted":true,"mcpServers":${MCP_SERVERS_JSON}}`);
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ cwd: probeCwd() }),
      HUB,
    );
    expect(plan.diagnostics).toEqual([]);
  });

  it("probes resumes with the same tripwire", async () => {
    const bin = inspectStub(`{"permissions":{"loaded":2,"sources":[]},"projectTrusted":true,"mcpServers":${MCP_SERVERS_JSON}}`);
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).resume(
      spec({ cwd: probeCwd(), sessionId: "sess-1" }),
      HUB,
    );
    expect(plan.diagnostics![0]).toMatch(/^PARLEY-DIAG claude_permission_import loaded=2/);
  });

  it("is fail-open: missing binary and shape drift become diagnostics under workspace", async () => {
    const cases = [
      path.join(os.tmpdir(), "parley-no-such-grok"), // ENOENT
      inspectStub(`{"unexpected":true,"projectTrusted":true,"mcpServers":${MCP_SERVERS_JSON}}`), // shape drift must not disarm the tripwire
    ];
    for (const bin of cases) {
      const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd: probeCwd(), sandbox: "workspace" }),
        HUB,
      );
      expect(plan.argv[0]).toBe(bin); // spawn plan intact
      expect(plan.diagnostics).toHaveLength(1);
      expect(plan.diagnostics![0]).toMatch(/^PARLEY-DIAG permission_probe failed: /);
    }
  });

  it("is fail-open: non-zero exit under sandbox:full stays a diagnostic", async () => {
    const bin = stubBin("exit 3");
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ cwd: probeCwd(), sandbox: "full" }),
      HUB,
    );
    expect(plan.argv[0]).toBe(bin);
    expect(plan.diagnostics).toHaveLength(1);
    expect(plan.diagnostics![0]).toMatch(/^PARLEY-DIAG permission_probe failed: /);
  });

  it("fatal: sandbox-refusal under workspace rejects prepare with actionable error", async () => {
    const bin = inspectFailStub(BWRAP_REFUSAL);
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd: probeCwd(), sandbox: "workspace" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "workspace".*sandbox: "full"/);
  });

  it("fatal: sandbox-refusal under read-only rejects prepare", async () => {
    const bin = inspectFailStub(
      "error: this sandbox could not enforce its mount-namespace deny set on Linux " +
        "(bubblewrap missing/unusable). (bwrap exec failed)",
    );
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd: probeCwd(), sandbox: "read-only" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "read-only"/);
  });

  it("drift fallback: non-zero exit under workspace without signature still rejects", async () => {
    const bin = stubBin("echo 'vendor refused for a new reason' >&2; exit 3");
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd: probeCwd(), sandbox: "workspace" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "workspace".*Preflight probe failed/);
  });

  it("fatal path on resume uses the same gate", async () => {
    const bin = inspectFailStub(
      "bubblewrap missing/unusable — refusing to start with denied paths unprotected",
    );
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).resume(
        spec({ cwd: probeCwd(), sandbox: "workspace", sessionId: "sess-1" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "workspace"/);
  });

  /**
   * Fake `grok inspect` that mirrors the real profile-not-found failure mode:
   * exit non-zero unless `.grok/sandbox.toml` already exists in cwd. Proves the
   * probe runs *after* the adapter (or engine) has materialized the profile
   * (#334). Neuter: with pre-fix ordering (probe before any write) this fails
   * prepare under fail-closed sandboxed postures.
   */
  function inspectRequiresSandboxToml(): string {
    return stubBin(
      `if [ "$1" = "inspect" ]; then
  if [ -f .grok/sandbox.toml ]; then
    echo '{"permissions":{"loaded":0,"sources":[]},"projectTrusted":true,"mcpServers":${MCP_SERVERS_JSON}}'
    exit 0
  fi
  echo "Custom sandbox profile 'parley-restricted' not found" >&2
  exit 1
fi`,
    );
  }

  /**
   * Fails with bwrap-refusal only when the profile is on disk — proves write-
   * before-probe ordering even though fatal rollback then removes the files.
   */
  function inspectBwrapIfProfilePresent(): string {
    const escaped = BWRAP_REFUSAL.replace(/'/g, `'\\''`);
    return stubBin(
      `if [ "$1" = "inspect" ]; then
  if [ -f .grok/sandbox.toml ]; then
    echo '${escaped}' >&2
    exit 1
  fi
  echo "Custom sandbox profile 'parley-restricted' not found" >&2
  exit 1
fi`,
    );
  }

  it("prepare: sandboxed probe in a fresh cwd sees .grok/sandbox.toml on disk (#334)", async () => {
    const cwd = probeCwd();
    expect(fs.existsSync(path.join(cwd, ".grok", "sandbox.toml"))).toBe(false);

    const bin = inspectRequiresSandboxToml();
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ cwd, sandbox: "workspace", network: true }),
      HUB,
    );

    // Probe must have succeeded (profile present when inspect ran).
    expect(plan.diagnostics).toEqual([]);
    expect(fs.existsSync(path.join(cwd, ".grok", "sandbox.toml"))).toBe(true);
    // plan.files stays authoritative for the engine's materialize + git-exclude.
    expect(plan.files.map((f) => f.path)).toEqual(
      expect.arrayContaining([".grok/config.toml", ".grok/sandbox.toml"]),
    );
    const onDisk = fs.readFileSync(path.join(cwd, ".grok", "sandbox.toml"), "utf8");
    const declared = plan.files.find((f) => f.path === ".grok/sandbox.toml")!.contents;
    expect(onDisk).toBe(declared);
  });

  it("resume: same on-disk ordering guarantee as prepare (#334)", async () => {
    const cwd = probeCwd();
    expect(fs.existsSync(path.join(cwd, ".grok", "sandbox.toml"))).toBe(false);

    const bin = inspectRequiresSandboxToml();
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).resume(
      spec({ cwd, sandbox: "workspace", network: true, sessionId: "sess-1" }),
      HUB,
    );

    expect(plan.diagnostics).toEqual([]);
    expect(fs.existsSync(path.join(cwd, ".grok", "sandbox.toml"))).toBe(true);
    expect(plan.files.map((f) => f.path)).toContain(".grok/sandbox.toml");
  });

  it("still fails closed when probe fails with the profile present at inspect time (#334)", async () => {
    // Profile is written first (bwrap wording only if file exists); fatal still.
    const bin = inspectBwrapIfProfilePresent();
    const cwd = probeCwd();
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd, sandbox: "workspace" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "workspace".*bubblewrap missing or unusable/);
    // Fatal rollback removes what we created (develop-clean failure path).
    expect(fs.existsSync(path.join(cwd, ".grok"))).toBe(false);
  });

  it("fatal probe in a fresh git worktree leaves status clean and no .grok/ (#334 D1)", async () => {
    const src = makeGitRepo();
    scratch.push(src);
    const worktreesDir = fs.mkdtempSync(path.join(src, "..", "wt-fatal-"));
    scratch.push(worktreesDir);
    const info = createWorktree({
      repoRoot: src,
      worktreesDir,
      taskId: "t334-fatal",
      name: null,
      baseRef: null,
    });

    const beforeStatus = execFileSync("git", ["-C", info.path, "status", "--porcelain"], {
      encoding: "utf8",
    });
    expect(beforeStatus).toBe("");

    const bin = inspectFailStub(BWRAP_REFUSAL);
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd: info.path, sandbox: "workspace" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "workspace"/);

    // Neuter proof: without rollback, status shows `?? .grok/`.
    expect(fs.existsSync(path.join(info.path, ".grok"))).toBe(false);
    const afterStatus = execFileSync("git", ["-C", info.path, "status", "--porcelain"], {
      encoding: "utf8",
    });
    expect(afterStatus).toBe("");
  });

  it("fatal probe leaves a pre-existing .grok/ tree byte-identical (#334 D1)", async () => {
    const cwd = probeCwd();
    const grokDir = path.join(cwd, ".grok");
    fs.mkdirSync(grokDir, { recursive: true });
    const priorConfig = "# prior task config\nprior = true\n";
    const priorSandbox = "# prior sandbox\n[profiles.old]\nextends = \"workspace\"\n";
    fs.writeFileSync(path.join(grokDir, "config.toml"), priorConfig);
    fs.writeFileSync(path.join(grokDir, "sandbox.toml"), priorSandbox);
    fs.writeFileSync(path.join(grokDir, "child-kept.txt"), "keep-me\n");

    const bin = inspectFailStub(BWRAP_REFUSAL);
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd, sandbox: "workspace" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "workspace"/);

    // Pre-existing paths restored / left alone — not deleted by fatal rollback.
    expect(fs.readFileSync(path.join(grokDir, "config.toml"), "utf8")).toBe(priorConfig);
    expect(fs.readFileSync(path.join(grokDir, "sandbox.toml"), "utf8")).toBe(priorSandbox);
    expect(fs.readFileSync(path.join(grokDir, "child-kept.txt"), "utf8")).toBe("keep-me\n");
    // No extra files from this prepare left behind.
    expect(fs.readdirSync(grokDir).sort()).toEqual([
      "child-kept.txt",
      "config.toml",
      "sandbox.toml",
    ]);
  });

  it("fatal probe in a non-git cwd removes only what prepare created (#334 D1)", async () => {
    const cwd = probeCwd();
    expect(fs.existsSync(path.join(cwd, ".grok"))).toBe(false);
    const bin = inspectFailStub(BWRAP_REFUSAL);
    await expect(
      createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
        spec({ cwd, sandbox: "workspace" }),
        HUB,
      ),
    ).rejects.toThrow(/sandbox posture "workspace"/);
    expect(fs.readdirSync(cwd)).toEqual([]);
  });
});

describe("grok adapter — golden JSONL fixtures (pins observed 0.2.93)", () => {
  function replay(file: string): { messages: string; sessionId: string | undefined } {
    const adapter = createGrokAdapter({});
    const lines = fs.readFileSync(path.join(FIXTURES, file), "utf8").split("\n").filter(Boolean);
    const events = lines.flatMap((line) => adapter.parseEvent(line));
    const messages = events
      .filter((e) => e.kind === "message")
      .map((e) => e.text ?? "")
      .join("");
    return { messages, sessionId: adapter.sessionId(events) };
  }

  it("reconstructs the assistant message and session id from a fresh run", () => {
    const { messages, sessionId } = replay("v0.2.93-fresh.jsonl");
    expect(messages).toBe("Hi. How can I help?");
    expect(sessionId).toBe("019f49ce-3e6a-72b2-b5a3-2ed48e513384");
  });

  it("reconstructs a resume turn and its (stable) session id", () => {
    const { messages, sessionId } = replay("v0.2.93-resume.jsonl");
    expect(messages).toBe("PLATYPUS");
    expect(sessionId).toBe("019f49cf-09e0-7123-82df-3084a05b6ebd");
  });
});

describe("grok adapter — worktree git-exclude seam (#19)", () => {
  it("keeps materialized .grok plumbing out of the worktree's git status", () => {
    const src = makeGitRepo();
    scratch.push(src);
    const worktreesDir = fs.mkdtempSync(path.join(src, "..", "wt-"));
    scratch.push(worktreesDir);
    const info = createWorktree({
      repoRoot: src,
      worktreesDir,
      taskId: "t1",
      name: null,
      baseRef: null,
    });

    // Simulate what the engine does: exclude, then materialize the vendor files.
    excludeMaterializedFiles(info.path, [".grok/config.toml", ".grok/sandbox.toml"]);
    fs.mkdirSync(path.join(info.path, ".grok"), { recursive: true });
    fs.writeFileSync(path.join(info.path, ".grok", "config.toml"), "x = 1\n");
    fs.writeFileSync(path.join(info.path, ".grok", "sandbox.toml"), "y = 2\n");

    const status = execFileSync("git", ["-C", info.path, "status", "--porcelain"], {
      encoding: "utf8",
    });
    expect(status).toBe("");

    // A resume re-materializes the same files: excluding again must not grow
    // the exclude file (idempotent across respawns).
    const gitDir = execFileSync("git", ["-C", info.path, "rev-parse", "--absolute-git-dir"], {
      encoding: "utf8",
    }).trim();
    const excludeFile = path.join(gitDir, "parley-exclude");
    const before = fs.readFileSync(excludeFile, "utf8");
    excludeMaterializedFiles(info.path, [".grok/config.toml", ".grok/sandbox.toml"]);
    expect(fs.readFileSync(excludeFile, "utf8")).toBe(before);
  });

  it("engine git-exclude of plan.files still hides adapter pre-written probe files (#334)", async () => {
    // Adapter may write sandbox/config before the probe; the engine still
    // git-excludes plan.files before spawn. Pre-write + exclude must leave
    // status clean (child cannot stage the plumbing).
    const src = makeGitRepo();
    scratch.push(src);
    const worktreesDir = fs.mkdtempSync(path.join(src, "..", "wt-"));
    scratch.push(worktreesDir);
    const info = createWorktree({
      repoRoot: src,
      worktreesDir,
      taskId: "t334",
      name: null,
      baseRef: null,
    });

    const bin = happyGrokBin();
    const plan = await createGrokAdapter({ PARLEY_GROK_BIN: bin }).prepare(
      spec({ cwd: info.path, sandbox: "workspace", network: true }),
      HUB,
    );
    // After prepare (#334), files already exist on disk.
    expect(fs.existsSync(path.join(info.path, ".grok", "sandbox.toml"))).toBe(true);

    // Engine path: exclude plan.files (then re-write — identical content).
    excludeMaterializedFiles(
      info.path,
      plan.files.map((f) => f.path),
    );
    for (const file of plan.files) {
      fs.mkdirSync(path.dirname(path.join(info.path, file.path)), { recursive: true });
      fs.writeFileSync(path.join(info.path, file.path), file.contents);
    }

    const status = execFileSync("git", ["-C", info.path, "status", "--porcelain"], {
      encoding: "utf8",
    });
    expect(status).toBe("");
  });

  it("excludes the exact file paths, not whole directories (child work stays visible)", () => {
    const src = makeGitRepo();
    scratch.push(src);
    const worktreesDir = fs.mkdtempSync(path.join(src, "..", "wt-"));
    scratch.push(worktreesDir);
    const info = createWorktree({
      repoRoot: src,
      worktreesDir,
      taskId: "t1",
      name: null,
      baseRef: null,
    });

    excludeMaterializedFiles(info.path, [".grok/config.toml"]);
    fs.mkdirSync(path.join(info.path, ".grok"), { recursive: true });
    fs.writeFileSync(path.join(info.path, ".grok", "config.toml"), "x = 1\n");
    // A file the CHILD writes into the same directory must still show up.
    fs.writeFileSync(path.join(info.path, ".grok", "child-artifact.txt"), "work\n");

    const status = execFileSync(
      "git",
      ["-C", info.path, "status", "--porcelain", "--untracked-files=all"],
      { encoding: "utf8" },
    );
    expect(status).toContain(".grok/child-artifact.txt");
    expect(status).not.toContain("config.toml");
  });
});
