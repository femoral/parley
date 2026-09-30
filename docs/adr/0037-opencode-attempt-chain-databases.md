# ADR-0037: Opencode databases belong to attempt chains

**Status**: accepted · **Decided**: [#411](https://github.com/femoral/parley/issues/411)

Parallel opencode children can contend on the operator's growing SQLite
database. Each attempt chain now owns one database selected through
`OPENCODE_DB`, verified on opencode 1.18.32. Fresh fixes and sessions created
with chain isolation share it across stall answers and resumed fixes. We
isolate only the database so credentials and the rest of the vendor data
remain available; retries and startup staggering would leave the shared-state
problem.

The root task identity is persisted for every attempt independently of the
parent row, because retention may purge attempt 1 while later attempts remain.
Existing chains are backfilled from surviving ancestry. Local daemon spawns
use `<parley-home>/vendors/opencode/chains/<root-task-id>/opencode.db`. Runner
spawns use
`<parley-home>/vendors/opencode/runners/<runner-name>/<daemon-namespace-id>/chains/<root-task-id>/opencode.db`
on the runner host. Identity path segments are encoded. The daemon persists a
random namespace ID in its database and returns it on runner registration; it
survives process restarts and distinguishes daemons with colliding task IDs
and runner names. For older daemons omitting that ID, runners use a hash of
the configured daemon URL. Runner leases carry the root identity, never a
daemon-local path. The adapter creates the database's parent directory, and
inherited/configured `OPENCODE_DB` cannot override the chain selection.

Each task persists whether its vendor session was created with the chain
database; resumed fixes inherit that provenance and stall answers retain it.
Runners explicitly report `opencode_chain_session` alongside vendor event
batches, and the daemon records it only when a vendor session binds. Absent
provenance means legacy, including sessions created by older runners using the
same protocol version. Vendor identity and diagnostic lines alone never imply
chain provenance. A stalled runner task answered locally keeps its runner and
persisted daemon namespace when selecting the database. This continues the
session when the runner and daemon share a parley home; it does not transfer
the database from a separate runner host.

Legacy sessions use the operator's inherited/configured `OPENCODE_DB`, or the
shared default, and record that selection in `diag.log`. A fresh fix creating
a database in the same chain does not migrate those older sessions. Existing
operator sessions are neither copied nor cleaned. Launch-template profiles
keep their configured env; database isolation applies only to the opencode
adapter's prepare/resume plans. Fresh fixes create/use the chain database.

Gc removes the whole chain directory (database plus WAL/SHM) only after its
last task row is purged. Daemon gc sweeps only its local chains directory;
runners sweep only their own runner/daemon namespace. A local daemon started
on a runner host cannot delete remote chains, and runner reconciliation cannot
delete local daemon chains or another runner's namespace. Runners reconcile
orphan databases against retained roots returned on registration, skip
sweeping while executing, discard snapshots spanning lease execution, and
spare directories modified within the last ten minutes to protect other
processes sharing that runner namespace. Database selection refreshes the
directory mtime even when reusing it. Runners retain data when the daemon is
unreachable or too old to provide that list. Remote cleanup therefore follows
daemon retention at the next idle re-registration after that grace window.

After successful registration, runners also reconcile the URL-hash fallback
namespace using the same retained roots, execution guard, and grace window.
This covers databases created before a daemon supplied a persistent namespace
ID or after an initial registration failed. Databases are not moved between
namespaces. A daemon database reset producing a new UUID, or a runner rename,
can leave old namespaces outside automatic retention. Those require manual
cleanup of `vendors/opencode/runners/<name>/<old-id>/` once their sessions are
no longer needed.

Gc previews include orphan directory paths and sizes, and real sweeps count
database and sidecar bytes. Enumeration errors report a sweep-level failure
and leave other retention work running; per-chain failures name the chain in
CLI and scheduled daemon diagnostics. Spawn diagnostics record the selected
path and verified version, with a drift check for future opencode versions.
