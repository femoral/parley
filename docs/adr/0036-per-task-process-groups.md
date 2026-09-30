# ADR-0036: Per-task process groups contain vendor workers

**Status**: accepted, **amended by ADR-0039 (#410)** · **Date**: 2026-09-29 · **Decided**: [#405](https://github.com/femoral/parley/issues/405)

## Context

Stopping only a vendor's direct child leaves its workers writing into a workspace
that `fix` can reuse. Task state does not prove those workers have exited.
Shared persisted task rows also cannot establish which daemon owns a group:
a successor may already be running new vendors, and an emptied group's ID may
later be reused by an unrelated process.

## Decision

Each local vendor spawn uses Node's `detached: true`, which calls `setsid()` on
POSIX: the vendor becomes a new session leader and process group leader. Persist
its group ID on the task row. Stop paths signal `process.kill(-pgid, signal)`.
Shutdown signals only groups this engine instance spawned, tracked in memory.
When a group is observed empty, forget its ownership and clear its persisted ID
without clearing a successor's replacement group.

Cancel and answer-timeout send SIGTERM, escalate to SIGKILL after the existing
2-second grace, and poll for up to one further second. Shutdown uses immediate
SIGKILL; graceful shutdown waits, while an exit hook sends signals synchronously.
Group membership is read asynchronously from Linux `/proc`, or via async `ps`
elsewhere, excluding zombies. Enumeration failure falls back to signal-zero
liveness and still escalates; unknown survivors are reported conservatively.
Cancel publishes `cancelled` once, only after the group empties or the deadline
passes. Any survivors are recorded in `diag.log`. Run cancellation also stops
groups of settled tasks and waits for all siblings before releasing its hold.

Fresh and resumed `fix` refuse workspace reuse when an earlier attempt in the
same chain there has a live group, independent of task state. Fix and stalled
answer preparations reserve the workspace for their attempt chain before any
context writes or adapter preparation, through persistence of the spawned group.
Cancellation releases that reservation even if preparation never settles;
ownership tokens keep late completion from releasing a replacement's reservation.
Unrelated delegates and workflow siblings may still share a directory.

Before a stalled `answer` respawns its vendor, stop only that task's persisted
group and refuse the resume if survivors remain. Interrupted task recovery still
marks tasks stalled; it does not reap orphan groups at startup. There is no new
task state or event/wire format.

## Consequences

Ordinary worker descendants remain contained without signalling the daemon or
other task groups. Persisted IDs protect workspace reuse after a daemon restart;
clearing empty IDs avoids retaining known stale group identities.

Per-task cgroup v2 containment (`cgroup.kill`, then `populated 0`) was considered
and deferred: it is Linux-only and requires cgroup delegation. Process groups fit
Parley's POSIX targets without additional operator provisioning. Descendants that
deliberately escape with `setsid()` or a double-fork/daemonization sequence are a
known limitation. A plain fork, including a double fork that remains in the group,
is contained. Full protection against group-ID reuse before emptiness is observed
remains deferred.

The remote runner (`packages/runner`) still spawns without a separate process
group and kills only its direct child. Descendant containment there is a known
gap, outside this issue's scope.
