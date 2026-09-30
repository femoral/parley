# ADR-0036: Fix attempts inherit durable task context

`parley fix` inherits the first delegation's `--context` files by basename and
byte-for-byte, for fresh sessions and resumes on every placement. Context is
input to the attempt chain; edits in a child's workspace do not redefine it.

Each task with context stores a snapshot in its log directory, extending the
existing `runner-meta.json` sidecar to local tasks. A fix copies its parent's
snapshot into its own logs before dispatch and uses it at enqueue and spawn.
Keeping a copy per attempt costs disk space but lets retention remove earlier
attempts without breaking later fixes. Workspace cleanup preserves snapshots;
gc and retention remove them with the owning task's logs.

Materialization still clears the destination context directory before writing
the inherited files, so unrelated tasks sharing `--cwd` cannot leak stale
context. Fix-specific briefs and protocol pointers remain separate from the
snapshot. Adding or overriding context with `parley fix` remains out of scope.
