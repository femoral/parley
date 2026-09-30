# ADR-0039: Report fallback stops the vendor workload before completion

**Status**: accepted · **Date**: 2026-09-30 · **Decided**: [#410](https://github.com/femoral/parley/issues/410)

An accepted report used to become `completed` after the 30-second fallback
without stopping its vendor. A resumed fix could then overlap the parent and
lose an attempt to the vendor's session writer lock.

The local fallback now reuses ADR-0036's group stop: SIGTERM, SIGKILL after the
existing grace, then a bounded wait. Completion waits for group emptiness or
the stop deadline; survivors are named in `diag.log`. Stream close during this
stop records trailing usage but defers completion until the stop finishes.
The accepted report remains the result, and work continuing beyond the
fallback is cut off. A vendor exiting before the fallback keeps the existing
stream-close completion path and final usage.

Fresh and resumed fixes reuse ADR-0036's single live-group guard for every
earlier attempt in the chain, including attempts in different workspaces.
The existing preparation reservation also covers the whole chain, so fixes
in different directories cannot both pass the guard before either spawns.
Survivors refuse a fix before it creates an attempt or spends resume budget.
Log EOF still requires the direct child's streams to close, since a bounded
stop can leave a child alive after completion.

Vendor-specific retries and writer-lock inspection were rejected: completion
should bound the vendor workload for every local adapter. The fallback window,
task states, event/wire formats, remote runner lifecycle, and stalled-answer
behavior remain unchanged.
