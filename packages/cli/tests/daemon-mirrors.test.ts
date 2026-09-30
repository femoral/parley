/**
 * #318 — daemon local-mirror execution, same-host fast path, clones list/prune.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { homePaths } from "@useparley/core";
import {
  cleanupHome,
  FAKE_VENDOR_BIN,
  git,
  makeGitRepo,
  makeHome,
  runCli,
  waitFor,
  withFakeAllowlist,
} from "./helpers.js";

let home: string;
const repos: string[] = [];

beforeEach(() => {
  home = makeHome();
  fs.writeFileSync(
    path.join(home, "parley.json"),
    JSON.stringify(withFakeAllowlist({})),
  );
});

afterEach(async () => {
  cleanupHome(home);
  for (const repo of repos.splice(0)) {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

async function bootDaemon(): Promise<void> {
  const boot = await runCli(["daemon", "start"], home, {
    extraEnv: {
      PARLEY_LONG_POLL_MS: "300",
      PARLEY_REPORT_ACCEPTED_FALLBACK_MS: "500",
    },
  });
  expect(boot.code).toBe(0);
  await waitFor(
    () => fs.existsSync(path.join(home, "daemon.json")),
    "daemon discovery",
  );
}

async function waitTerminal(
  taskId: string,
  timeoutMs = 25_000,
): Promise<{ state: string; branch: string | null; error: string | null; worktree: string | null }> {
  const deadline = Date.now() + timeoutMs;
  let last = {
    state: "",
    branch: null as string | null,
    error: null as string | null,
    worktree: null as string | null,
  };
  while (Date.now() < deadline) {
    const status = await runCli(["status", taskId, "--json"], home);
    if (status.code === 0) {
      last = JSON.parse(status.stdout) as typeof last;
      if (last.state === "completed" || last.state === "failed") return last;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

describe("daemon mirror execution (#318)", () => {
  it.each(["failed", "completed"])("a %s fix preserves its mirror parent's published commit (#409)", async (state) => {
    await bootDaemon();
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "parley-fix-published-"));
    repos.push(bare);
    execFileSync("git", ["init", "--bare", "-b", "main"], { cwd: bare, stdio: "ignore" });
    const repo = makeGitRepo([
      { write_file: { path: "parent.txt", contents: "published work" } },
      { git_commit: { message: "publish parent work" } },
      { submit_report: { summary: "published parent", outcome: "success", files_changed: ["parent.txt"] } },
    ], {}, { origin: bare });
    repos.push(repo);
    git(repo, ["push", "-u", "origin", "main"]);
    const discovery = JSON.parse(fs.readFileSync(path.join(home, "daemon.json"), "utf8"));
    const daemonUrl = discovery.url ?? `http://127.0.0.1:${discovery.port}`;
    const created = await fetch(`${daemonUrl}/tasks`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "publish mirror work", vendor: "fake",
        cwd: path.join(home, "absent-client-checkout"), use_worktree: true,
        repo_fetch_url: bare, base_sha: git(repo, ["rev-parse", "HEAD"]),
        contexts: [{ name: "spec.md", contents: "original context\n" }],
      }),
    });
    expect(created.status).toBe(201);
    const parentId = ((await created.json()) as { task_id: string }).task_id;
    const parent = await waitTerminal(parentId);
    expect(parent.state, parent.error ?? "").toBe("completed");
    const ref = `refs/heads/${parent.branch}`;
    const publishedCommit = git(bare, ["rev-parse", ref]);
    git(parent.worktree!, ["switch", parent.branch!]);
    fs.writeFileSync(path.join(parent.worktree!, ".fake-vendor.json"), JSON.stringify([
      { write_file: { path: "fix.txt", contents: "fix work" } },
      { git_commit: { message: "fix work" } },
      state === "failed" ? { exit: 1 } : {
        submit_report: { summary: "fixed", outcome: "success", files_changed: ["fix.txt"] },
      },
    ]));

    const fixed = await runCli(["fix", "--fresh", parentId, "fix published work"], home);
    expect(fixed.code, fixed.stderr).toBe(0);
    const fixId = JSON.parse(fixed.stdout).task_id as string;
    const row = await waitTerminal(fixId);
    expect(row.state, row.error ?? "").toBe(state);
    expect(git(row.worktree!, ["rev-parse", "HEAD"])).not.toBe(publishedCommit);
    expect(git(bare, ["rev-parse", ref])).toBe(publishedCommit);
  });

  it.each([false, true])("fix inherits context in a local mirror (cleaned=%s) (#409)", async (cleaned) => {
    await bootDaemon();
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "parley-fix-origin-"));
    repos.push(bare);
    execFileSync("git", ["init", "--bare", "-b", "main"], { cwd: bare, stdio: "ignore" });
    const repo = makeGitRepo([
      { write_file: { path: "keep.txt", contents: "x" } },
      { submit_report: { summary: "mirror attempt", outcome: "success", files_changed: ["keep.txt"] } },
    ], {}, { origin: bare });
    repos.push(repo);
    git(repo, ["push", "-u", "origin", "main"]);
    const discovery = JSON.parse(fs.readFileSync(path.join(home, "daemon.json"), "utf8"));
    const daemonUrl = discovery.url ?? `http://127.0.0.1:${discovery.port}`;
    const res = await fetch(`${daemonUrl}/tasks`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "original mirror brief", vendor: "fake",
        cwd: path.join(home, "absent-client-checkout"), use_worktree: true,
        repo_fetch_url: bare, base_sha: git(repo, ["rev-parse", "HEAD"]),
        contexts: [
          { name: "spec.md", contents: "original context\n" },
          { name: "archive.bin", contents: "AP+ACg0=", encoding: "base64" },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const parentId = ((await res.json()) as { task_id: string }).task_id;
    const parent = await waitTerminal(parentId);
    expect(parent.state, parent.error ?? "").toBe("completed");
    expect(parent.worktree).toBeTruthy();
    if (cleaned) {
      const clean = await runCli(["clean", "--force", parentId], home);
      expect(clean.code, clean.stderr).toBe(0);
      expect(fs.existsSync(parent.worktree!)).toBe(false);
    }

    const fixed = await runCli(["fix", "--fresh", parentId, "fix mirror task"], home);
    expect(fixed.code, fixed.stderr).toBe(0);
    const fixId = JSON.parse(fixed.stdout).task_id as string;
    const row = await waitTerminal(fixId);
    expect(row.state, row.error ?? "").toBe("completed");
    expect(row.worktree === parent.worktree).toBe(!cleaned);
    expect(fs.readFileSync(path.join(row.worktree!, ".parley/context/spec.md"), "utf8")).toBe("original context\n");
    expect(fs.readFileSync(path.join(row.worktree!, ".parley/context/archive.bin"))).toEqual(Buffer.from([0, 255, 128, 10, 13]));
    const log = fs.readFileSync(path.join(home, "tasks", fixId, "vendor.jsonl"), "utf8");
    const hello = JSON.parse(log.split("\n").find((line) => line.includes('"hello"'))!);
    expect(hello.prompt).toContain(".parley/context/spec.md");
    expect(hello.prompt).toContain(".parley/context/archive.bin");
    // Each attempt must retain the mirror owner for subsequent cleanup too.
    const clean = await runCli(["clean", "--force", fixId], home);
    expect(clean.code, clean.stderr).toBe(0);
    expect(fs.existsSync(row.worktree!)).toBe(false);
  });

  it("remote-daemon case: missing path + fetch URL → mirror + branch on origin", async () => {
    await bootDaemon();

    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "parley-bare-origin-"));
    repos.push(bare);
    execFileSync("git", ["init", "--bare", "-b", "main"], {
      cwd: bare,
      stdio: "ignore",
    });
    const repo = makeGitRepo(
      [
        { emit: { type: "session", session_id: "daemon-mirror-sess" } },
        {
          submit_report: {
            summary: "daemon mirror e2e",
            outcome: "success",
            files_changed: [],
          },
        },
      ],
      {},
      { origin: bare },
    );
    repos.push(repo);
    git(repo, ["push", "-u", "origin", "main"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);

    // Fabricated path: does not exist on the daemon host.
    const fabricated = path.join(os.tmpdir(), `parley-missing-${Date.now()}`);
    expect(fs.existsSync(fabricated)).toBe(false);

    const discovery = JSON.parse(
      fs.readFileSync(path.join(home, "daemon.json"), "utf8"),
    ) as { port: number; url?: string };
    const daemonUrl =
      discovery.url ?? `http://127.0.0.1:${discovery.port}`;

    const res = await fetch(`${daemonUrl}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "run via daemon mirror",
        vendor: "fake",
        name: "daemon-mirror",
        cwd: fabricated,
        use_worktree: true,
        repo_fetch_url: bare,
        base_sha: baseSha,
        ancestry_chain: [],
        workspace_root: fabricated,
        contexts: [],
      }),
    });
    expect(res.status).toBe(201);
    const ack = (await res.json()) as { task_id: string };
    const row = await waitTerminal(ack.task_id);
    expect(row.state).toBe("completed");
    expect(row.branch).toMatch(/^parley\//);

    // Managed mirror was created under the daemon home.
    const clonesDir = homePaths(home).clones;
    expect(fs.existsSync(clonesDir)).toBe(true);
    const mirrors = fs
      .readdirSync(clonesDir)
      .filter((n) => !n.startsWith(".") && !n.endsWith(".lock"));
    expect(mirrors.length).toBeGreaterThanOrEqual(1);

    // Branch on bare origin.
    const remoteBranches = execFileSync("git", ["-C", bare, "branch"], {
      encoding: "utf8",
    });
    expect(remoteBranches).toContain(row.branch!);
  }, 60_000);

  it("same-host fast path: no clones dir entry, branch in local repo", async () => {
    await bootDaemon();

    const repo = makeGitRepo([
      { emit: { type: "session", session_id: "fast-path-sess" } },
      {
        submit_report: {
          summary: "fast path",
          outcome: "success",
          files_changed: [],
        },
      },
    ]);
    repos.push(repo);

    const del = await runCli(
      ["delegate", "-v", "fake", "-n", "fast-local", "run local"],
      home,
      { cwd: repo },
    );
    expect(del.code).toBe(0);
    const { task_id: taskId } = JSON.parse(del.stdout) as { task_id: string };
    const row = await waitTerminal(taskId);
    expect(row.state).toBe("completed");
    expect(row.branch).toMatch(/^parley\//);
    expect(row.error).toBeNull();

    // Fast path: no managed clones created (no origin push either).
    const clonesDir = homePaths(home).clones;
    if (fs.existsSync(clonesDir)) {
      const mirrors = fs
        .readdirSync(clonesDir)
        .filter((n) => !n.startsWith(".") && !n.endsWith(".lock"));
      expect(mirrors).toEqual([]);
    }

    // Branch exists in the local repo (not pushed — no origin on this fixture).
    const localBranches = execFileSync("git", ["-C", repo, "branch"], {
      encoding: "utf8",
    });
    expect(localBranches).toContain(row.branch!);
  }, 45_000);

  it("three sequential mirror tasks reuse the same mirror; worktrees survive (#318 BLOCKER-1)", async () => {
    await bootDaemon();

    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "parley-bare-reuse-"));
    repos.push(bare);
    execFileSync("git", ["init", "--bare", "-b", "main"], {
      cwd: bare,
      stdio: "ignore",
    });
    // Dirty the worktree so auto-remove keeps it linked (tests bare-mirror
    // reuse while prior worktrees remain; clean completion would reclaim).
    const repo = makeGitRepo(
      [
        { emit: { type: "session", session_id: "reuse-sess" } },
        { write_file: { path: "dirty-reuse.txt", contents: "keep" } },
        {
          submit_report: {
            summary: "reuse mirror",
            outcome: "success",
            files_changed: ["dirty-reuse.txt"],
          },
        },
      ],
      {},
      { origin: bare },
    );
    repos.push(repo);
    git(repo, ["push", "-u", "origin", "main"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);

    const discovery = JSON.parse(
      fs.readFileSync(path.join(home, "daemon.json"), "utf8"),
    ) as { port: number; url?: string };
    const daemonUrl =
      discovery.url ?? `http://127.0.0.1:${discovery.port}`;

    const clonesDir = homePaths(home).clones;
    const worktrees: string[] = [];
    const branches: string[] = [];
    let mirrorInode: number | null = null;

    for (let i = 0; i < 3; i++) {
      const fabricated = path.join(
        os.tmpdir(),
        `parley-missing-reuse-${Date.now()}-${i}`,
      );
      const res = await fetch(`${daemonUrl}/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: `sequential mirror task ${i}`,
          vendor: "fake",
          name: `reuse-${i}`,
          cwd: fabricated,
          use_worktree: true,
          repo_fetch_url: bare,
          base_sha: baseSha,
          ancestry_chain: [],
          workspace_root: fabricated,
          contexts: [],
        }),
      });
      expect(res.status).toBe(201);
      const ack = (await res.json()) as { task_id: string };
      const row = await waitTerminal(ack.task_id);
      expect(row.state, `task ${i} should complete: ${row.error}`).toBe(
        "completed",
      );
      expect(row.branch).toMatch(/^parley\//);
      expect(row.worktree).toBeTruthy();
      expect(fs.existsSync(row.worktree!)).toBe(true);
      worktrees.push(row.worktree!);
      branches.push(row.branch!);

      // Branch on bare origin.
      const remoteBranches = execFileSync("git", ["-C", bare, "branch"], {
        encoding: "utf8",
      });
      expect(remoteBranches).toContain(row.branch!);

      // Same mirror directory (inode) across all three tasks.
      expect(fs.existsSync(clonesDir)).toBe(true);
      const mirrors = fs
        .readdirSync(clonesDir)
        .filter((n) => !n.startsWith(".") && !n.endsWith(".lock"));
      expect(mirrors.length).toBe(1);
      const st = fs.statSync(path.join(clonesDir, mirrors[0]!));
      if (mirrorInode === null) mirrorInode = st.ino;
      else expect(st.ino).toBe(mirrorInode);
    }

    // All three worktrees still present for review (daemon keeps them).
    expect(new Set(worktrees).size).toBe(3);
    for (const wt of worktrees) {
      expect(fs.existsSync(wt)).toBe(true);
      // Detached so the bare mirror can keep fetching (BLOCKER-1 fix).
      const head = execFileSync(
        "git",
        ["-C", wt, "rev-parse", "--abbrev-ref", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      expect(head).toBe("HEAD");
    }
    expect(new Set(branches).size).toBe(3);
  }, 120_000);

  it("wrong-repo at path: client key mismatch uses mirror, not silent path (#318 BLOCKER-2)", async () => {
    await bootDaemon();

    // Origin A (client-declared) and origin B (what actually sits at the path).
    const bareA = fs.mkdtempSync(path.join(os.tmpdir(), "parley-bare-a-"));
    const bareB = fs.mkdtempSync(path.join(os.tmpdir(), "parley-bare-b-"));
    repos.push(bareA, bareB);
    for (const bare of [bareA, bareB]) {
      execFileSync("git", ["init", "--bare", "-b", "main"], {
        cwd: bare,
        stdio: "ignore",
      });
    }

    const markerA = "CONTENT_FROM_REPO_A";
    const markerB = "CONTENT_FROM_REPO_B";

    // Dirty so the worktree is retained for the MARKER assertion (auto-remove
    // now correctly reclaims clean mirror worktrees — #318 HIGH-A).
    const seedA = makeGitRepo(
      [
        { emit: { type: "session", session_id: "wrong-a-sess" } },
        { write_file: { path: "dirty-a.txt", contents: "keep" } },
        {
          submit_report: {
            summary: "from A",
            outcome: "success",
            files_changed: ["dirty-a.txt"],
          },
        },
      ],
      {},
      { origin: bareA },
    );
    repos.push(seedA);
    fs.writeFileSync(path.join(seedA, "MARKER"), markerA);
    git(seedA, ["add", "-A"]);
    git(seedA, ["commit", "-m", "a"]);
    git(seedA, ["push", "-u", "origin", "main"]);
    const baseShaA = git(seedA, ["rev-parse", "HEAD"]);

    const pathB = makeGitRepo(
      [
        { emit: { type: "session", session_id: "wrong-b-sess" } },
        {
          submit_report: {
            summary: "from B",
            outcome: "success",
            files_changed: [],
          },
        },
      ],
      {},
      { origin: bareB },
    );
    repos.push(pathB);
    fs.writeFileSync(path.join(pathB, "MARKER"), markerB);
    git(pathB, ["add", "-A"]);
    git(pathB, ["commit", "-m", "b"]);
    git(pathB, ["push", "-u", "origin", "main"]);

    // Point pathB's origin at a network-style URL for key A so the client can
    // declare a key that pathB's real origin does not match after we re-point.
    // Client declares repo A (fetch=bareA, key from network URL); path is B.
    const clientKey = "github.com/org/repo-a";
    // Ensure pathB resolves to a different key than clientKey.
    git(pathB, ["remote", "set-url", "origin", "https://github.com/org/repo-b.git"]);

    const discovery = JSON.parse(
      fs.readFileSync(path.join(home, "daemon.json"), "utf8"),
    ) as { port: number; url?: string };
    const daemonUrl =
      discovery.url ?? `http://127.0.0.1:${discovery.port}`;

    const res = await fetch(`${daemonUrl}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "must run in A not B",
        vendor: "fake",
        name: "wrong-repo",
        cwd: pathB,
        use_worktree: true,
        repo_key: clientKey,
        repo_fetch_url: bareA,
        base_sha: baseShaA,
        ancestry_chain: [],
        workspace_root: pathB,
        contexts: [],
      }),
    });
    expect(res.status).toBe(201);
    const ack = (await res.json()) as { task_id: string };
    const row = await waitTerminal(ack.task_id);
    expect(row.state, row.error ?? "").toBe("completed");
    expect(row.worktree).toBeTruthy();

    // Worktree must contain A's marker, never B's (silent wrong-repo would use B).
    const markerPath = path.join(row.worktree!, "MARKER");
    expect(fs.existsSync(markerPath)).toBe(true);
    expect(fs.readFileSync(markerPath, "utf8")).toBe(markerA);
    expect(fs.readFileSync(markerPath, "utf8")).not.toBe(markerB);

    // Status identity is the client-declared key, not rewritten to B.
    const status = await runCli(["status", ack.task_id, "--json"], home);
    expect(status.code).toBe(0);
    const st = JSON.parse(status.stdout) as {
      repo_key: string | null;
      worktree: string | null;
    };
    expect(st.repo_key).toBe(clientKey);

    // A managed mirror was used (not the fast path on pathB).
    const clonesDir = homePaths(home).clones;
    expect(fs.existsSync(clonesDir)).toBe(true);
    const mirrors = fs
      .readdirSync(clonesDir)
      .filter((n) => !n.startsWith(".") && !n.endsWith(".lock"));
    expect(mirrors.length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("wrong-repo without fetch URL fails at create (no silent execution)", async () => {
    await bootDaemon();

    const pathB = makeGitRepo([
      { emit: { type: "session", session_id: "nofetch-sess" } },
      {
        submit_report: {
          summary: "should not run",
          outcome: "success",
          files_changed: [],
        },
      },
    ]);
    repos.push(pathB);
    git(pathB, [
      "remote",
      "add",
      "origin",
      "https://github.com/org/repo-b.git",
    ]);

    const discovery = JSON.parse(
      fs.readFileSync(path.join(home, "daemon.json"), "utf8"),
    ) as { port: number; url?: string };
    const daemonUrl =
      discovery.url ?? `http://127.0.0.1:${discovery.port}`;

    const res = await fetch(`${daemonUrl}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "must fail",
        vendor: "fake",
        name: "wrong-no-url",
        cwd: pathB,
        use_worktree: true,
        repo_key: "github.com/org/repo-a",
        // no repo_fetch_url
        ancestry_chain: [],
        workspace_root: pathB,
        contexts: [],
      }),
    });
    // Create-time diagnosis (deferLocalMirror + no fetch URL).
    expect(res.status).toBeGreaterThanOrEqual(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error ?? JSON.stringify(body)).toMatch(
      /no origin fetch URL|managed mirror|not usable|base_sha is required|does not match/i,
    );
  }, 30_000);

  it("clean reclaims worktrees for completed + failed mirror tasks (#318 HIGH-A)", async () => {
    await bootDaemon();

    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "parley-bare-clean-"));
    repos.push(bare);
    execFileSync("git", ["init", "--bare", "-b", "main"], {
      cwd: bare,
      stdio: "ignore",
    });
    // Seed origin once; both tasks clone from the same bare.
    const seed = makeGitRepo(
      [
        { emit: { type: "session", session_id: "clean-seed" } },
        {
          submit_report: {
            summary: "seed",
            outcome: "success",
            files_changed: [],
          },
        },
      ],
      {},
      { origin: bare },
    );
    repos.push(seed);
    git(seed, ["push", "-u", "origin", "main"]);

    const discovery = JSON.parse(
      fs.readFileSync(path.join(home, "daemon.json"), "utf8"),
    ) as { port: number; url?: string };
    const daemonUrl =
      discovery.url ?? `http://127.0.0.1:${discovery.port}`;

    async function postMirrorTask(
      name: string,
      actions: Record<string, unknown>[],
    ): Promise<{ taskId: string; worktree: string; state: string }> {
      // Vendor script is read from the worktree (cut from bare at base_sha).
      // Push an updated .fake-vendor.json to the bare tip for each task.
      const fabricated = path.join(
        os.tmpdir(),
        `parley-missing-clean-${name}-${Date.now()}`,
      );
      fs.writeFileSync(
        path.join(seed, ".fake-vendor.json"),
        JSON.stringify(actions, null, 2),
      );
      git(seed, ["add", "-A"]);
      git(seed, ["commit", "-m", `script ${name}`]);
      git(seed, ["push", "origin", "main"]);
      const tip = git(seed, ["rev-parse", "HEAD"]);

      const res = await fetch(`${daemonUrl}/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: `mirror clean ${name}`,
          vendor: "fake",
          name,
          cwd: fabricated,
          use_worktree: true,
          repo_fetch_url: bare,
          base_sha: tip,
          ancestry_chain: [],
          workspace_root: fabricated,
          contexts: [],
        }),
      });
      expect(res.status).toBe(201);
      const ack = (await res.json()) as { task_id: string };
      const row = await waitTerminal(ack.task_id);
      expect(row.worktree).toBeTruthy();
      return {
        taskId: ack.task_id,
        worktree: row.worktree!,
        state: row.state,
      };
    }

    // Completed with committed work: porcelain clean, HEAD diverged so
    // auto-remove keeps the worktree for explicit clean (#318 / #336).
    const completed = await postMirrorTask("mirror-clean-ok", [
      { emit: { type: "session", session_id: "clean-ok-sess" } },
      { write_file: { path: "dirty-ok.txt", contents: "keep me" } },
      { git_commit: { message: "completed mirror work" } },
      {
        submit_report: {
          summary: "completed mirror",
          outcome: "success",
          files_changed: ["dirty-ok.txt"],
        },
      },
    ]);
    expect(completed.state).toBe("completed");
    expect(fs.existsSync(completed.worktree)).toBe(true);

    // Failed after committing child work — worktree retained for diagnosis.
    const failed = await postMirrorTask("mirror-clean-fail", [
      { emit: { type: "session", session_id: "clean-fail-sess" } },
      {
        write_file: {
          path: "child-work.txt",
          contents: "failed child payload",
        },
      },
      { git_commit: { message: "child failed work" } },
      { exit: 1 },
    ]);
    expect(failed.state).toBe("failed");
    expect(fs.existsSync(failed.worktree)).toBe(true);

    const clonesDir = homePaths(home).clones;
    const mirrors = fs
      .readdirSync(clonesDir)
      .filter((n) => !n.startsWith(".") && !n.endsWith(".lock"));
    expect(mirrors.length).toBe(1);
    const mirrorPath = path.join(clonesDir, mirrors[0]!);

    // Before clean: both worktrees linked under the bare.
    const beforeList = execFileSync(
      "git",
      ["-C", mirrorPath, "worktree", "list", "--porcelain"],
      { encoding: "utf8" },
    );
    expect(beforeList).toContain(completed.worktree);
    expect(beforeList).toContain(failed.worktree);

    // Committed-clean mirrors reclaim without --force (#318 / #336 porcelain-only).
    const sweep = await runCli(["clean", "--all-terminal"], home);
    expect(sweep.code).toBe(0);
    expect(fs.existsSync(completed.worktree)).toBe(false);
    expect(fs.existsSync(failed.worktree)).toBe(false);

    // Columns nulled.
    for (const id of [completed.taskId, failed.taskId]) {
      const st = await runCli(["status", id, "--json"], home);
      expect(st.code).toBe(0);
      const body = JSON.parse(st.stdout) as {
        worktree: string | null;
        cwd: string | null;
      };
      expect(body.worktree).toBeNull();
      expect(body.cwd).toBeNull();
    }

    // Mirror's worktree list shows only the bare itself.
    const afterList = execFileSync(
      "git",
      ["-C", mirrorPath, "worktree", "list", "--porcelain"],
      { encoding: "utf8" },
    );
    const worktreeLines = afterList
      .split("\n")
      .filter((l) => l.startsWith("worktree "));
    expect(worktreeLines).toEqual([`worktree ${mirrorPath}`]);
  }, 120_000);

  it("failed mirror worktree stays git-usable for diagnosis (#318 MEDIUM-B)", async () => {
    await bootDaemon();

    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "parley-bare-fail-diag-"));
    repos.push(bare);
    execFileSync("git", ["init", "--bare", "-b", "main"], {
      cwd: bare,
      stdio: "ignore",
    });
    // Child writes + commits then exits non-zero. Identity config is needed
    // inside the worktree (bare-linked checkouts don't inherit seed config).
    const seed = makeGitRepo(
      [
        { emit: { type: "session", session_id: "fail-diag-sess" } },
        {
          write_file: {
            path: "child-work.txt",
            contents: "diagnosable child work",
          },
        },
        // Configure identity then commit via shell-less git actions:
        // fake-vendor's git_commit only runs add+commit; seed identity is not
        // on the bare, so we rely on write_file + dirty tree for diagnosis.
        { exit: 1 },
      ],
      {},
      { origin: bare },
    );
    repos.push(seed);
    git(seed, ["push", "-u", "origin", "main"]);
    const tip = git(seed, ["rev-parse", "HEAD"]);

    const fabricated = path.join(
      os.tmpdir(),
      `parley-missing-fail-diag-${Date.now()}`,
    );
    const discovery = JSON.parse(
      fs.readFileSync(path.join(home, "daemon.json"), "utf8"),
    ) as { port: number; url?: string };
    const daemonUrl =
      discovery.url ?? `http://127.0.0.1:${discovery.port}`;

    const res = await fetch(`${daemonUrl}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "fail for diagnosis",
        vendor: "fake",
        name: "fail-diag",
        cwd: fabricated,
        use_worktree: true,
        repo_fetch_url: bare,
        base_sha: tip,
        ancestry_chain: [],
        workspace_root: fabricated,
        contexts: [],
      }),
    });
    expect(res.status).toBe(201);
    const ack = (await res.json()) as { task_id: string };
    const row = await waitTerminal(ack.task_id);
    expect(row.state).toBe("failed");
    expect(row.worktree).toBeTruthy();
    const wt = row.worktree!;
    expect(fs.existsSync(wt)).toBe(true);

    // Detach-before-delete-remote: HEAD resolves and status is a real checkout
    // (not "everything untracked" from a broken/orphaned worktree).
    const headOk = execFileSync("git", ["-C", wt, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    expect(headOk).toMatch(/^[0-9a-f]{40}$/);

    const log1 = execFileSync("git", ["-C", wt, "log", "-1", "--format=%s"], {
      encoding: "utf8",
    }).trim();
    // At least the base commit is visible (HEAD is not dangling).
    expect(log1.length).toBeGreaterThan(0);

    const status = execFileSync("git", ["-C", wt, "status", "--porcelain"], {
      encoding: "utf8",
    });
    // Child payload is a tracked-tree modification, not a total ?? dump.
    // .fake-vendor.json / tracked files must not all appear as untracked.
    expect(status).not.toMatch(/^\?\? \.fake-vendor\.json$/m);
    expect(fs.readFileSync(path.join(wt, "child-work.txt"), "utf8")).toBe(
      "diagnosable child work",
    );
    // Child's untracked write should show in status (usable diagnosis surface).
    expect(status).toMatch(/child-work\.txt/);
  }, 60_000);

  it("clones list reports sizes; prune removes only unused", async () => {
    await bootDaemon();

    // Seed a real mirror via the remote-daemon path, then leave it unused.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "parley-bare-prune-"));
    repos.push(bare);
    execFileSync("git", ["init", "--bare", "-b", "main"], {
      cwd: bare,
      stdio: "ignore",
    });
    const repo = makeGitRepo(
      [
        { emit: { type: "session", session_id: "prune-sess" } },
        {
          submit_report: {
            summary: "seed mirror",
            outcome: "success",
            files_changed: [],
          },
        },
      ],
      {},
      { origin: bare },
    );
    repos.push(repo);
    git(repo, ["push", "-u", "origin", "main"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);
    const fabricated = path.join(os.tmpdir(), `parley-missing-prune-${Date.now()}`);

    const discovery = JSON.parse(
      fs.readFileSync(path.join(home, "daemon.json"), "utf8"),
    ) as { port: number; url?: string };
    const daemonUrl =
      discovery.url ?? `http://127.0.0.1:${discovery.port}`;

    const res = await fetch(`${daemonUrl}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "seed",
        vendor: "fake",
        name: "seed-mirror",
        cwd: fabricated,
        use_worktree: true,
        repo_fetch_url: bare,
        base_sha: baseSha,
        ancestry_chain: [],
        workspace_root: fabricated,
        contexts: [],
      }),
    });
    expect(res.status).toBe(201);
    const ack = (await res.json()) as { task_id: string };
    const row = await waitTerminal(ack.task_id);
    expect(row.state).toBe("completed");

    const listed = await runCli(["clones", "list", "--json"], home);
    expect(listed.code).toBe(0);
    const listBody = JSON.parse(listed.stdout) as {
      clones: { name: string; size_bytes: number; used: boolean }[];
    };
    expect(listBody.clones.length).toBeGreaterThanOrEqual(1);
    expect(listBody.clones[0]!.size_bytes).toBeGreaterThan(0);
    // Task is terminal → unused.
    expect(listBody.clones.every((c) => c.used === false)).toBe(true);

    const pruned = await runCli(["clones", "prune", "--json"], home);
    expect(pruned.code).toBe(0);
    const pruneBody = JSON.parse(pruned.stdout) as {
      removed: { name: string }[];
      kept: { name: string }[];
    };
    expect(pruneBody.removed.length).toBeGreaterThanOrEqual(1);
    expect(pruneBody.kept).toEqual([]);

    const after = await runCli(["clones", "list", "--json"], home);
    expect(after.code).toBe(0);
    const afterBody = JSON.parse(after.stdout) as { clones: unknown[] };
    expect(afterBody.clones).toEqual([]);
  }, 60_000);
});

// Silence unused import when FAKE_VENDOR_BIN is only needed via env defaults.
void FAKE_VENDOR_BIN;
