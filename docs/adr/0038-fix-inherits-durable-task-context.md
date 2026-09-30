# ADR-0038: Fix attempts inherit durable task context

`parley fix` inherits the first delegation's `--context` files by basename and
byte-for-byte, for fresh sessions and resumes on every placement. Context is
input to the attempt chain; edits in a child's workspace do not redefine it.

Each task with context or a managed worktree stores a snapshot in its log
directory, extending the existing `runner-meta.json` sidecar to local tasks. A fix copies its parent's
snapshot into its own logs before dispatch and uses it at enqueue and spawn.
Keeping a copy per attempt costs disk space but lets retention remove earlier
attempts without breaking later fixes. Workspace cleanup preserves snapshots;
gc and retention remove them with the owning task's logs.

Sidecars are written by temporary file and rename. An unreadable parent
snapshot produces a diagnostic in the fix task's log. A legacy task without
a snapshot can recover its materialized files from a reused managed worktree;
user-owned `--cwd` directories are excluded because they may contain another
task's context. Worktree tasks therefore write a snapshot even when it is
empty, so a missing one reliably means a pre-snapshot task rather than a task
delegated without context. `--cwd` tasks with no context or executor
bookkeeping omit the sidecar.

Materialization still clears the destination context directory before writing
the inherited files, so unrelated tasks sharing `--cwd` cannot leak stale
context. Fix-specific briefs and protocol pointers remain separate from the
snapshot. Adding or overriding context with `parley fix` remains out of scope.

A local-mirror fix inherits the mirror's location for checkout recreation and
cleanup, with `push_to_origin` and `preflight_pushed` both false. It neither
publishes on completion nor removes the parent's published branch on failure,
matching behavior before #409. Only a preflight performed by the current
attempt authorizes orphan-branch cleanup; context inheritance grants no push
or deletion authority.
