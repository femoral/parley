---
name: parley-delegate
description: Delegate tasks to other agent CLIs (e.g codex, grok, opencode, pi, etc) with the parley CLI. Use when the user asks to delegate to other agents, or mentions parley.
disable-model-invocation: true
---

# Delegating to parley

Parley runs a child agent CLI in an isolated git worktree and hands you back a schema-validated **report envelope**. You are the orchestrator: you write the brief, answer the child's questions, and review/merge the branch. Parley never merges.

**Orchestrate directly — don't wrap parley in subagents.** Unless the user explicitly asks for subagents, the session reading this skill is the orchestrator: it calls `delegate`, blocks on `watch`, answers questions, and reviews branches itself. Per-task babysitter subagents add a token layer, lose the question-answering context you already have, and tend to idle-stop waiting for notifications that never come.

## Step 0 — load live config

At session start, before the first `delegate`:

```
parley info
```

Treat that output as **authoritative** for this project: vendors and profiles, valid `--type` ids, size/difficulty classification, whether evaluation is on (and how to record evals), and fix/retry policy with error codes. Do not invent those values; re-run `parley info` if the project may have changed.

**When evaluation is on**, install the harness plugin for your orchestrator (exports `PARLEY_SESSION_ID` / `PARLEY_HARNESS` / `PARLEY_MODEL` / `PARLEY_EFFORT`), then register (or re-anchor after crash/restart):

```
parley session
# re-anchor a known id (or rely on PARLEY_SESSION_ID from the plugin):
parley session -s <id>
```

Provenance is env-only — models must not invent model/effort values. Missing env vars register as unknown. Prefer `PARLEY_SESSION_ID` from the plugin for later commands; `--session` is a fallback. See [sessions.md](sessions.md).

**Setup problems** (missing vendors, unconfigured project, eval misconfig): stop and run `/parley-wizard` with the user. Do not invent config mid-orchestration.

## The delegate loop

There is **one** flow for one task or many: `delegate` always returns immediately; `watch` is the only wait. The single-task case is the fan-out loop with n=1.

1. **Write a self-contained brief.** The child sees only its worktree, your prompt, and `--context` files — none of your conversation. State the goal, constraints, and definition of done (including the project's real typecheck/test commands) in the prompt; pass supporting files with `--context <file>` (repeatable). Done when a stranger could execute the brief without asking you what it means.

2. **Delegate** (returns immediately with pending-task JSON):

   ```
   parley delegate -v <vendor> -m <model> -n <short-name> --session <id> \
     [--type <id>] [--size <id>] [--difficulty <id>] "<brief>"
   ```

   (`-` as the prompt reads stdin — use a heredoc for long briefs.) A vendor (`-v`, or a `--profile` that names one) and a session id (`--session <id>`, or `PARLEY_SESSION_ID` in the environment) are both required — missing either is a usage error (exit 2). `delegate` and `answer` exit only `0` (accepted) or `2` (usage).

   Choose vendor, profile, model, and classification from what `parley info` listed:

   - **`--type <id>`** — work-domain type; valid ids come from info (omit ⇒ the automatic fallback listed there).
   - **`--size <id>` / `--difficulty <id>`** — optional classification for metrics; ids and guidance from info.
   - **`--profile <name>`** — prefer a named profile when the user has them (tracked per task; makes `parley metrics` comparisons meaningful). Explicit flags win over profile defaults.
   - **`--runner <name>`** — targets a configured remote runner; the task's commits come back as a pushed branch (no local worktree to review — fetch it).

3. **Run the watch ack-loop** until exit 0 — even for a single task. This is a workflow you step through, not a script: each `watch` call returns one event, you do the real work it demands (answer, review, merge), then call `watch` again.

   ```
   run `parley watch --json`
   repeat:
     if exit 0            → all-done: every task terminal, every event acked. Stop.
     otherwise            → one event arrived; note its `.seq` (the event id)
       handle it per the table below (answer / triage / review-and-merge)
       questions (3/4)    → run `parley watch --json`            (answering acked it)
       failed/completed (5/6) → run `parley watch --json --ack <seq>`  (you ack it, now that it's handled)
   ```

What each exit code means and what you must do before acking:

| `$?` | event | your move | how it gets acked |
|---|---|---|---|
| 3 | `task.question` | `parley answer <task> "<answer>"` | **automatic** — answering moves the task out of `awaiting_answer`, which resolves the event. Do not pass `--ack` for it. |
| 4 | `task.stalled` | `parley answer <task> "…"` resumes it | **automatic** on resume, same as 3 |
| 5 | `task.failed` | triage (see "When a task fails") | **explicit**: next `watch --ack <seq>` — only after you've triaged |
| 6 | `task.completed` | review the branch, merge-or-reject, typecheck, `parley clean` (step 4) | **explicit**: next `watch --ack <seq>` — only after the review is done |
| 0 | — (all-done) | stop looping; nothing is pending and nothing is running | — |
| 2 | usage error | fix your invocation | — |
| 1 | watch itself failed (not a task state) | inspect stderr; re-running is safe after transport retries are exhausted | no new ack |

Rules that leave no room for interpretation:

- Watch retries transient transport failures up to three times (250ms, 500ms, 1s), reporting each retry on stderr. This applies to inbox and `--follow`; JSON stdout stays clean. HTTP/usage errors are not retried. After transport retries are exhausted, exit 1 means watch itself failed and re-running is safe.

- **Ack means "I handled this", never "I saw this".** Ack a `completed` event only after its branch is reviewed and merged-or-rejected; ack a `failed` event only after triage. Acking early deletes your only reminder — the task drops out of the inbox and nothing will resurface it.
- **Un-acked events redeliver.** If you crash or forget between delivery and ack, the next `watch` hands you the same event again. That is the safety net — lean on it; never ack defensively "to clear the queue".
- **Exit 6 is not "done".** A completed task is *work for you* (review, merge, verify, clean). The loop is finished only at exit 0.
- **Level-triggered, race-free.** An event already pending when `watch` starts returns immediately. There is no startup race and no sequence bookkeeping on your side; the only seq you ever touch is the one you pass back to `--ack`.
- **Always watch a named session.** `watch` reads `PARLEY_SESSION_ID` or `--session <id>`, and exits 2 with neither — it never adopts the daemon's newest session, which on a shared daemon is another agent's work you would be acking.
- Positional task refs (`parley watch t1 t2`) narrow the inbox to those tasks; the default is every task in the session.

4. **Review and integrate.** On exit 6 the envelope carries the worktree path, branch (`parley/<id>-<name>`), and the report body. Review the diff on the branch, merge if it holds up, then `parley clean <task>` (removes the worktree, keeps the branch). Ack only after that review. Done when the branch is merged-or-rejected and the worktree cleaned.

   **A green report isn't proof correctness.** `outcome: success` only means the child's own verification passed. Verify yourself after every merge, not once at the end of a fan-out unless instructed. A later branch can reintroduce what an earlier one had cleared.

   **Eval when expected.** When step 0 showed evaluation on, record an eval on every reviewed task:

   ```
   parley eval <task> --answers '<json>' --feedback "<one line per criterion>"
   ```

   Map every rubric criterion id (from `parley info`) to a boolean. The daemon computes score and baseline — do not pass a free-form score. Answer honestly, including failures. A later call overwrites the previous result for that task.

5. **Fix loop.** When a completed task needs more work (review found gaps, or you have a concrete fix brief):

   ```
   parley fix <task> "<what to fix>"
   ```

   That creates a linked reattempt (inherits profile/workspace; may resume the parent vendor session — policy from `parley info`). Both resumed and fresh fixes inherit the original delegation's `--context` files, including binary files, unchanged under `.parley/context/`, even after the parent's worktree was cleaned. Drive it with the same watch loop.

   A local worktree resume requires the parent's worktree to still exist. If it was cleaned or removed, `fix` recreates a checkout on the parent's branch and runs fresh: a blank vendor session with the composed brief below, uncapped by resume budget or window. The ack says `resumed: false` with `resume_skipped_reason: "workspace_recreated"`; CLI stderr and the attempt's `diag.log` explain why resume was skipped.

   If `parley fix` exits with `retry_limit_exceeded` (exit 7) or `reattempt_window_expired` (exit 8):

   ```
   parley fix --fresh <task> "<what to fix>"
   ```

   Fresh fixes read the original brief, full attempt history, and fix request from `.parley/TASK.md`; the vendor prompt points there so deep chains cannot exceed the OS argument-size limit. Large resumed fix requests also use the on-disk brief; smaller requests remain conversation continuations. No extra flags are required.

   `--fresh` starts a blank session, is uncapped by resume retry limits, and stays in the attempt chain. Exact limits and window live in `parley info` — re-read them when unsure.

## Fan-out: several tasks in parallel

`parley run status <run> --json` includes `inputs`, the frozen effective input values keyed by declared name, alongside the existing outputs index. Forks expose their effective values without provenance labels. Values are returned verbatim with no redaction: inputs are already stored in the workspace and are not a place for credentials. No-input workflows return `{}`; an unavailable workspace input copy returns `null`. This read surface works at any run state and adds no verb or flag.

`watch` resolves its scope on the daemon using lightweight task identities and states; startup no longer downloads every task report. No additional watch flags are needed.

Every non-follow watch prints its resolved session, flag/environment source, task/run counts, terminal count, and excluded unowned-task count to stderr before polling. JSON stdout remains event-only. Session-wide watches pick up newly created tasks and runs while waiting; explicit task/run references keep their named scope. There is no inferred session: provide `--session` or `PARLEY_SESSION_ID`; `--session latest` remains an explicit opt-in.

Each task gets its own worktree, so parallel tasks never collide. Batch them however it makes sense, then drive the **entire** set with the same watch loop above:

```
parley delegate -v <vendor> -n task-a --session <id> --type <id> "<brief A>"
parley delegate -v <vendor> -n task-b --session <id> --type <id> "<brief B>"
```

Do not poll `status` on an interval and do not sleep-and-check. One mechanism for n=1 and n=N.

## Context files

`--context <file>` is repeatable; each file lands in the worktree under `.parley/context/`, materialized by **basename**.

Any file type, including binary archives, is carried verbatim by value to local or remote workspaces. Each file is limited to 25 MiB of raw bytes; an oversized file is a usage error (exit 2) naming its path and byte size, before task creation. The daemon independently limits the encoded request body to 128 MiB (HTTP 413); base64 context uses roughly 4/3 of its raw size. Split large supporting material across tasks when necessary. No new flags are needed.

```
parley delegate -v <vendor> -n task-a --session <id> \
  --context /path/to/config.json \
  --context /path/to/other.json \
  "<brief A>"
```

### Integrating fan-out branches

When several branches share a fork point, review each branch on its own and resolve conflicts at merge time. When tasks share files or one builds on another, prefer **dependency waves** over blind parallelism: merge task A first, then delegate task B with `--base-ref` on the freshly-merged target so it forks from its actual prerequisite.

## Beyond the golden path

One-liner pointers — read the linked file only when its condition fires:

- **Non-default task shapes** — structured `--report-schema` results, no git worktree `--cwd`, sandbox postures: read [task-shaping.md](task-shaping.md).
- **Harness plugins and session provenance** (`PARLEY_SESSION_ID` / `HARNESS` / `MODEL` / `EFFORT`): read [sessions.md](sessions.md).
- **`watch` erroring instead of delivering events** — daemon unreachable vs. alive-but-slow: read [troubleshooting.md](troubleshooting.md).

## When a task fails

`parley status <task> --json` returns one task envelope with `task_id`,
`logs_dir`, and `posture`, plus `session`, `eval_detail`, `attempts`, and
decoded inspector fields (`prompt`, `launch_command`, `eval_*`). Read
`task_id`; `id` is a deprecated alias. `status`/`list` accept at most one
ref, and `logs` requires one; extra refs and unknown refs exit 2. Use
`watch t1 t2` for several tasks. Bare `status --json` returns an array
without the `id` alias or detail sections.

Check the task's `error` field first (`parley status <task> --json | jq '.error'`), then `diag.log` in its `logs_dir`, before touching the raw vendor stream — full order and what each layer means: [troubleshooting.md](troubleshooting.md). `parley logs <task>` is the last resort; it burns a lot of context on long tasks.

After triage, if the failure is fixable with a clearer brief, use the fix loop above (`parley fix` / `parley fix --fresh`) rather than starting an unrelated new delegate when you want a linked attempt chain.

## Reporting parley bugs

Parley is in early testing — when parley itself misbehaves (wrong state transition, lost report, worktree damage, a `PARLEY-DIAG` you can't act on), file it upstream after the triage above, whether or not you found a workaround: open an issue on [github.com/femoral/parley](https://github.com/femoral/parley) labelled `needs-triage`, body per [bug-report.md](bug-report.md). Done when the issue URL exists and you've told the user.
