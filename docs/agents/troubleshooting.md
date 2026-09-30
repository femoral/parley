# Troubleshooting a failed task

When a task fails and the reason isn't obvious from `parley status`, check things
in this order — cheapest and least context-hungry first.

## 1. The task's `error` field

`parley status <task> --json` returns a task envelope with the failure detail
in `error`. HTTP `GET /tasks/:id` carries it in `task.error`; a `watch` exit-5
event carries it in its task envelope too:

```
vendor child exited (code 0) without submitting a report [PARLEY-DIAG mcp_tool_call server=parley tool=submit_report failed: user cancelled MCP tool call]
```

- The base message (`vendor child exited …`) is always present when the child
  died without a schema-valid report.
- A `: <text>` suffix is the vendor's own fatal error (e.g. codex
  `turn.failed`) when one was reported.
- A trailing `[PARLEY-DIAG …]` is a tagged, adapter-surfaced diagnostic (see
  below) — usually the actual root cause when the vendor itself reported no
  fatal error but no report ever landed either.

This is almost always enough. Don't reach for the raw logs unless this string
doesn't explain it.

## 2. `diag.log`

Read `logs_dir` from `parley status <task> --json` (HTTP detail:
`task.logs_dir`). It is an envelope field returned alongside `task_id`,
`posture`, and `error`; `id` is a deprecated alias for `task_id`. The
directory contains a `diag.log` — every
`PARLEY-DIAG`-tagged event for the task, one per line, timestamped. It's a
distilled trail: `grep PARLEY-DIAG` doesn't even apply, the whole file already
is that grep. Read it directly, or across many failed tasks:

```
grep -h PARLEY-DIAG ~/.parley/tasks/*/diag.log
```

Currently tagged: a vendor's own approval/guardian gate silently cancelling an
MCP call to `submit_report`/`ask_orchestrator` (codex: headless `exec` has no
TTY to answer the prompt, so it auto-cancels rather than auto-approving —
`docs/adr/0006-sandbox-workspace-network.md`). If you add a new adapter-level
diagnostic, tag it with `VENDOR_DIAG_PREFIX` (`src/daemon/adapters/types.ts`)
so it lands in this file automatically (`engine.ts` captures any `error` event
whose text starts with the prefix, fatal or not).

## 3. `vendor.jsonl` (last resort)

The untouched raw vendor stream, same `logs_dir`. Only read this when 1 and 2
don't explain the failure — it's the full JSONL event log (`parley logs <id>`
renders it, `--json` for byte-for-byte) and will burn a lot of context on a
long-running task.

## Opencode sessions and database isolation

New local opencode attempt chains keep their sessions at
`$PARLEY_HOME/vendors/opencode/chains/<root-task-id>/opencode.db`
(`PARLEY_HOME` defaults to `~/.parley`). The root is the original task in the
`parley fix` chain, including `fix --fresh`; stall answers and resumed fixes
reuse this database. The selected path appears in the task's `diag.log`.

Remote execution uses
`$PARLEY_HOME/vendors/opencode/runners/<runner-name>/<daemon-namespace-id>/chains/<root-task-id>/opencode.db`
under the **runner host's** parley home. The daemon namespace ID survives
restarts; older daemons use a hash of their configured URL. Runner and daemon
cleanup each sweep only their own namespace, so local CLI use on a runner host
cannot delete remote chains. Take the path from `diag.log` and run inspection
commands on the execution host:

```sh
OPENCODE_DB=<chain-database-path> opencode session list
OPENCODE_DB=<chain-database-path> opencode db path
```

`OPENCODE_DB` was verified on opencode **1.18.32**. If a future version
ignores it, compare `opencode db path` under the same env with the selected
path in `diag.log`; startup lock errors may indicate that isolation stopped
taking effect. Parley records this check in its spawn diagnostic without
launching extra vendor probes.

Credentials and other opencode data remain shared. Sessions without recorded
chain database provenance resume against the inherited/configured database (or
shared default), named in a legacy-fallback diag line. Runners explicitly
report provenance with session events; older runners omitting it remain
legacy. Parley does not migrate or remove those sessions. A stalled runner
task answered locally selects its runner namespace; the session database must
be available under the daemon's parley home, as with a co-located runner.

Gc removes isolated chain databases and SQLite sidecars only once every task
row in the chain has expired and been purged. Runners apply the retained-chain
list at their next idle re-registration, discarding snapshots that span lease
execution and sparing directories modified within ten minutes. This also
cleans URL-hash fallback namespaces after registration starts supplying a
persistent daemon ID. Offline runners keep their databases until reconnecting.
Daemon database resets and runner renames can leave old namespaces requiring
manual cleanup; see ADR-0037. Cleanup failures name the opencode chain, or the
database sweep when enumeration fails; other retention work continues.
