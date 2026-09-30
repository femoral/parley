# parley — domain glossary

Parley delegates work to child agent CLIs (codex, grok) — one brief to one
**task**, or one brief to a **run** of a multi-step **workflow** — each isolated
in a parley-owned workspace and coordinated by one global daemon. The
human/agent driving parley is the **orchestrator**.

## Terms

- **Orchestrator** — the agent (or human) that writes briefs, answers child
  questions, and reviews/merges branches. Parley never merges.
- **Orchestrator session** — the grouping id (`orchestrator_session_id`,
  set via `PARLEY_SESSION_ID` env > `--session` flag > ancestry; ADR-0013)
  tying together the tasks one orchestrator run spawned. The unit of listing
  filters *and* of inbox consumption.
- **Session liveness** — a registered session is *live* while its anchor
  process (`machine_id` + `pid` + `start_time`) is verifiably alive on the
  daemon's machine; unverifiable anchors (foreign machine, degraded `"0"`
  start-time) stay live until an idle TTL (default 7 days since `updated_at`,
  refreshed on every successful bind) lapses. Only live sessions count for
  workspace-fallback binding and ambiguity; `parley gc` deletes dead/expired
  rows — provenance is already snapshotted onto tasks/runs (ADR-0024).
- **Attempt chain** — the original delegation plus all tasks created by
  `parley fix` from it or its descendants. A fresh fix starts a new vendor
  session while remaining in the same chain. The chain keeps its identity
  even after its original task expires.
- **Chain database** — the opencode session store owned by an attempt chain on
  its execution host. Sessions created with chain isolation share that store;
  other chains and the operator's interactive sessions have separate stores.
  Local daemon chains and each runner's chains are independent, including
  runners serving different daemons. A store survives as long as any task in
  the chain remains. Session database provenance belongs to each session:
  legacy sessions keep the operator database even after a fresh fix creates a
  chain database. Unreported runner provenance means legacy (ADR-0037).
- **Task state** — exact vocabulary: `pending`, `running`, `awaiting_answer`,
  `stalled`, `completed`, `failed`, `cancelled`. Terminal states: `completed`,
  `failed`, `cancelled`.
- **Completed task** — a task whose report was accepted and whose vendor
  workload has exited, or whose surviving processes were reported. Survivors
  block any fresh or resumed `fix` in the attempt chain until they exit
  (ADR-0039).
- **Cancelled task** — a task stopped by the orchestrator whose process group
  is empty, or whose surviving members were reported. Survivors block any
  fresh or resumed `fix` in the attempt chain until they exit (ADR-0036,
  ADR-0039).
- **Actionable state** — a state demanding orchestrator action:
  `awaiting_answer`, `stalled`, `failed`, `completed`. Not actionable:
  `pending`, `running` (nothing to do), `cancelled` (orchestrator caused it).
- **Pending event** — a task currently in an actionable state whose state the
  orchestrator has not yet **acked**. Identified by the transition seq that
  produced the state. At most one pending event per task (see *collapse*).
- **Inbox** — the per-orchestrator-session set of pending events, delivered
  one at a time by `parley watch` in **priority order**:
  `awaiting_answer` > `stalled` > `failed` > `completed`, FIFO (oldest seq)
  within a tier. A derived view over task states + acks, not a stored queue.
- **Ack** — the orchestrator's mark that it handled a task's current
  actionable state (`watch --ack <event-id>`). Acking a **superseded** event
  is a no-op. Delivery without ack leaves the event pending — redelivered on
  the next `watch` (at-least-once).
- **Collapse / supersession** — a task leaving an actionable state
  auto-resolves that state's pending event (e.g. answering a question consumes
  its `awaiting_answer` event); the task's *new* actionable state, if any,
  becomes its pending event. Invariant: inbox size ≤ task count.
- **All-done** — the inbox exit condition: every watched task terminal *and*
  every pending event acked. `watch` exits 0; the orchestrator loop ends.
- **Firehose** — `watch --follow`: every transition streamed as JSONL, no
  ack, no priority; for UIs and debugging, not orchestration.
- **Attention** — shorthand for the states that interrupt an orchestrator:
  `awaiting_answer` and `stalled`. Exit codes 3 and 4 on `watch`
  (the only wait primitive; ADR-0008).
- **Report envelope** — the schema-validated result object a completed task
  hands back (worktree path, branch, report body).
- **Task context** — the supporting files supplied with `--context` on the
  first delegation, inherited unchanged by every `parley fix` attempt in its
  chain. Each attempt retains its own copy until its logs expire, independently
  of workspace cleanup (ADR-0038).
- **Untouched worktree** — the auto-remove predicate: no commit past
  `base_sha`, nothing uncommitted or untracked, **and no child-authored
  ignored artifact**. Anything else is *touched* and is retained for the
  orchestrator (ADR-0005 as amended, #401). Same predicate gates the `parley
  clean` refusal and run-terminal checkout retention; retention/gc expiry is
  unaffected and purges whatever the worktree holds.
- **Child-authored ignored artifact** — a gitignored file in a worktree that
  the *child* wrote, not parley: an entry from `git status --ignored` that is
  neither registered in the worktree-scoped exclude file (translated config,
  `.parley/`, adapter-materialized files) nor attributed by
  `git check-ignore` to that file. Both legs are required — git attributes a
  path ignored by *both* the repo `.gitignore` and parley's exclude file to
  `.gitignore`, so attribution alone would read parley's own vendor config as
  the child's work. The `out/` leg of a run's cross-step handoff
  (`.parley/tmp/<address>/out`) is the child's output surface, not plumbing
  (ADR-0018); the step brief and `in/` beside it are parley's own writes.
  Build output counts as the child's too, so a task that installs or builds
  keeps its worktree until `clean --force` or expiry — accepted, not a bug.
- **Session provenance** — the identity of the orchestrator run parley records
  for eval/traceability: session id, harness, model, effort. Injected
  deterministically by a **harness plugin** as `PARLEY_SESSION_ID` /
  `PARLEY_HARNESS` / `PARLEY_MODEL` / `PARLEY_EFFORT` (primary), or via an
  **INTERIM** session-state file under
  `~/.parley/vendors/<vendor>/sessions/<id>/state.json` when env injection is
  incomplete; never self-reported by the model. Resolution is env > state file
  > unknown for harness/model/effort, and env > `--session` > state file >
  ancestry for session id (ADR-0013). Sessions without a plugin carry explicit
  *unknown* provenance and are evaluated under an unknown bucket.
- **Launch template** — a profile's opt-in full argv replacing adapter
  composition, with shell-like `$VAR` expansion from the spawn env
  (`$PROMPT` = the task prompt). Parley still wraps the process (workspace,
  sandbox, env, child channel); the profile's vendor/model/effort become
  **declared provenance** — tracked but unverified, exempt from the model
  allowlist (ADR-0015). May name a vendor outside the adapter registry.
- **Model allowlist** — the per-vendor map of permitted model+effort combos
  (explicit efforts, optional *default* combo, optional orchestrator-facing
  *hint*). Vendors are **deny-by-default** until one is configured; every
  spawn path validates against it, rejecting out-of-list combos with a
  nearest-combo suggestion (ADR-0014). The model catalog remains advisory.
- **Model catalog / discovery** — advisory only (never gates spawn). Three
  channels feed `~/.parley/models.json` via `parley models --refresh` /
  `parley init`, in precedence **disk → probe → shipped**:
  1. **`readModels()`** — optional adapter method that reads the vendor's
     own on-disk config/state under the **operator vendor home** (no
     subprocess).
  2. **`listModels()`** — optional CLI probe (subprocess).
  3. **Shipped catalog** — point-in-time snapshot in
     `packages/core/src/shipped-model-catalog.ts`.
  Disk + probe merge is **union / richest-wins** (per-field; never shrink
  the id set). Fail-soft: bad files never crash refresh.
- **Selected model (CLI drift guard)** — optional `readSelectedModel()` on an
  adapter returns at most one model (+ optional effort) the operator has
  already chosen inside that vendor CLI. **Not a catalog channel** — never
  written to `models.json`. Surfaces only as (1) a setup allowlist pre-fill
  (empty-catalog vendors may become delegatable from a validated selection —
  ADR-0014 amendment) and (2) an advisory line on allowlist rejections
  (`not_allowed` and `no_allowlist`) when the CLI selection is outside the
  allowlist. Used by vendors that persist a selection but no enumerable
  catalog (goose, cline, openhands) (#284).
- **Operator vendor home** — the directory the *operator* uses when they run
  a vendor CLI interactively (`~/.codex`, `~/.kimi-code`, `~/.gemini` for
  antigravity, …, honouring the CLI's env override when set). Distinct from a
  **per-task isolated home** that some adapters write into `SpawnPlan.env` for
  children when isolation does not sever auth (e.g. openclaw's
  `<cwd>/.openclaw-state`).
  kimi, codex, antigravity, and cursor are flags-only: they spawn against the
  operator home (ADR-0025; antigravity's rejected per-task-home recipe is
  recorded in [ADR-0026](docs/adr/0026-antigravity-replaces-gemini-vendor.md);
  cursor's opaque model ids in
  [ADR-0027](docs/adr/0027-cursor-vendor-opaque-model-ids.md)). Discovery and selected-model reads must use the operator home and
  refuse parley-provisioned isolation markers so a delegated child cannot inject
  task-controlled model ids into the global catalog
  (`resolveOperatorVendorHome`, #281).
- **Posture enforcement declaration** — an adapter's self-declared ability to
  enforce the normalized sandbox surface (per posture: *enforced* / *advisory*
  / *none*, plus network-off). A requested posture is best-effort, not a
  guarantee: tasks still run when the adapter can't enforce it; `parley init`
  discloses the gap at vendor setup, and the README enforcement matrix derives
  from the declarations. Adapters that don't declare (third-party plugins)
  read as unknown → not enforced (ADR-0023).
- **Harness plugin** — a per-vendor package installed into the orchestrator's
  own harness (via that harness's native hook/plugin system) that exports
  session provenance at session start (env vars and/or INTERIM state file).
  Distinct from a parley vendor **adapter** (ADR-0009), which is daemon-side
  spawn/parse plumbing.

## Workflow terms

- **Workflow** — the *definition*: a directory `.parley/workflows/<id>/`
  (with `prompts/` and `types/`) declaring `inputs`, `outputs`, named `types`,
  and an ordered list of nodes. Resolved in two layers — `~/.parley/workflows/`
  and a local layer based at `repoRoot(cwd) ?? cwd` — nearest wins by `id`,
  deduped when both resolve to the same directory. `parley lint` stays
  project-scoped: it lints the local layer and warns when a local id shadows a
  global one; to lint the global layer, run from the parley home's parent so
  layers dedupe (e.g. `cd ~ && parley lint` when home is `~/.parley`). Never a
  single execution of one; that is a *run* (ADR-0016).
- **Run** — one execution of a workflow. Holds **nodes**, stores a small status
  (`current_node`, `iteration`) and, unlike a step, a state of its own.
- **Definition snapshot** — the parsed workflow plus every prompt body it
  references (workflow-level, node, authored slot `prompt_append`), captured
  once at `run start` from the *client's* cwd and owned by the run. It is the
  only definition a run ever reads: advance, status, output-port resolution and
  retention all read it, so nothing on the run path touches the authoring
  filesystem after start, and editing a workflow mid-run cannot swap the
  definition under a live run. A **fork inherits it by copy** (ADR-0017).
- **Run state** — exact vocabulary: `running`, `blocked`, `completed`,
  `failed`, `cancelled`. **`blocked` = the daemon cannot advance it** (a gate,
  loop-budget exhaustion, a spawn error, an unloadable definition snapshot);
  **`failed` = nobody can** (workspace gone, definition unparseable). A run
  never auto-fails (ADR-0017).
- **Node** — one declaration in a workflow, alive for the run's whole life.
  Either a **step** or a **gate**; nothing else.
- **Step** — a node owning 1..n **tasks**. Stores no status — a step's state is
  a projection over its tasks, settled on `isSettledState` (so `stalled`
  counts), never over `terminal` alone.
- **Gate** — a node that spawns nothing and waits for the orchestrator. Its
  *position in the sequence is its meaning*, which is why it is a node and not
  a flag. Carries a mandatory author-declared `on_reject` and four verbs:
  **approve / reject / redirect / finish**. Never acked — only actioned.
- **Port** — a node's typed input or output. Six atoms (`text`, `url`, `file`,
  `dir`, a named enum, a named schema) under `T[]` and `dict<string,V>`.
  Compared structurally over containers, nominally over atoms.
- **Deliverable** — the value filling an **output** port, stored as a row: an
  opaque id plus its address, its producing task, and either an inline JSON
  value or a path. Kinds: `inline` (the default), `file`, `dir` — the latter
  two are references parley never copies on submit.
- **Address** — the structural coordinates of a deliverable
  (**node/port/iteration/slot**) and, as `<node>.<iteration>[.<slot>][-r<n>]`,
  of a run's branches, scratch directories and tmp dirs. One string, read
  alike everywhere (ADR-0018). A **run output** is the one exception: addressed
  `run.<name>` by declared name, taking no iteration or slot (ADR-0035).
- **Iteration** — one pass of a node. Backwards data reach resolves to a node's
  **most recent completed** iteration; iteration 0 additionally marks a node
  *inherited* by a fork.
- **Slot** — a named authored fan-out sibling, each able to override
  vendor/model/profile/sandbox and append a prompt fragment. Distinct from a
  **data** fan-out, whose width and keys come only from the data and which must
  declare itself with `over`.
- **Run inputs** — the values filling the workflow's declared **input** ports,
  bound once at run start and **frozen** for the run's life (written to
  `.parley/inputs.json` in the workspace; a fork inherits the parent's set).
  Read by `run.<name>` **refs** (distinct from the identically-spelled run
  *output* address — a ref reads what went in, an address what came out). Bound
  from a JSON file and/or repeated flags, the flags carrying scalar atoms only;
  validated against the compiled port schema *before* the run exists, so a
  binding error leaves nothing behind.
- **Run outputs** — the run's declared product, a top-level block naming
  earlier node ports. What `parley run eval` judges and what gc retains; a
  run's product is not always on its last node. A **view**, never a stored row:
  read at the **address** `run.<name>` at any run state, resolved by following
  the output's `from` to that node's **most recent completed iteration**. Exact
  vocabulary for one output's state: `produced`, `pending`, `purged`. `run` is
  not a legal node id (ADR-0035).
- **Accumulator port** — an input port declared `accumulate`, filled from *all*
  completed iterations instead of the most recent, on `from`-wired ports and
  loop-filled (`from`-less) ports alike. A fill rule that never changes a type,
  so containers only; colliding dict keys resolve to the later iteration.
- **Workspace mode** — `repo` (run checkout + branch + checkpoints) or
  `scratch` (a parley-owned plain directory, no git). Declared on the
  definition, not overridable at run start.
- **Base ref** — what a `repo` run branches from, given as `--base-ref` and
  defaulting to `HEAD`. Recorded twice: the **ref as asked for** and the
  **commit it resolved to** at start. The resolved commit is what a fork
  rebuilds from, so a run reproduces even after the branch has moved. A
  `scratch` run refuses a base ref outright.
- **Checkpoint commit** — `parley: <node>.<iteration>`, authored by parley on a
  step settling (complete *or* failed) in `repo` mode. Parley authors commits;
  it still never merges.
- **Panicked** — a session state the daemon *enforces* (effective concurrency
  cap 0, sticky across restarts, cleared only by a human) when the delivery
  breaker trips: the same inbox event delivered n times without ack-or-action
  (ADR-0019).

## Avoided synonyms

- "queue" for the inbox (it is derived, not stored; no strict FIFO overall)
- "question" as a state name (the state is `awaiting_answer`)
- "done"/"finished" for individual states (say the exact state; *all-done* is
  only the inbox exit condition)
- "attempt" for a fan-out sibling or a loop pass (the words are *slot* and
  *iteration*; `attempt` is reserved for `parley fix` chains, and reusing it
  would make `metrics.ts` count parallel searches as fix retries)
- "workflow" for a single execution (that is a *run*), and "run" for the file
- "task_type" as a step's role selector (a step selects vendor/model/profile
  through the ordinary config chain; `type` selects a *rubric*)
- "DAG" for a workflow (execution is a line plus fan-out and bounded loops;
  only *data flow* between ports is a graph)
- "none" or "cwd" for a workspace mode (a `scratch` run has a workspace, and
  `cwd` already means something else for a single task)
- "`--base`" for the base ref (the flag is `--base-ref` everywhere, matching
  `delegate`; the short form appears only in prose that predates the surface)
- "voyage" for a run — with one carve-out: decorative UI **flavour** copy
  (marginalia, taglines) may say *voyage*, *hands*, *route*, *seal*. No
  label, column header, state string, empty-state guidance or error copy may;
  those stay `run` / `node` / `task`. Flavour is allowed to be decorative;
  status never is (ADR-0021). Package design docs own register-specific
  flavour rules — see each UI package's `CLAUDE.md`.
