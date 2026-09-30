import { execFileSync, spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { Readable } from "node:stream";
import {
  DEFAULT_NETWORK,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_RUNNER_HEARTBEAT_TIMEOUT_MS,
  DEFAULT_SANDBOX,
  FALLBACK_TASK_TYPE,
  formatValidDifficulties,
  formatValidSizes,
  formatValidTaskTypes,
  isChildChannel,
  isSettledState,
  isTerminalState,
  isValidDifficulty,
  isValidSize,
  isValidTaskType,
  formatCliSelectedHint,
  gitAuthOperationForCode,
  isRunnerTaskPhase,
  isRunnerWirePhase,
  listAllowedCombos,
  LOCAL_EXECUTOR_ID,
  ModelAllowlistError,
  normalizeRepoKey,
  normalizeUsage,
  parseDuration,
  profileHasLaunchTemplate,
  readConfig,
  resolveAllowedCombo,
  resolveRoutingQueueTimeoutMs,

  retentionDays,
  RUNNER_TASK_PHASE_RANK,
  scoreRubric,
  expandLaunchTemplate,
  formatStepAddress,
  RUN_GATE_VERB_EVENT,
  stripFetchUrlCredentials,
  TASK_HEADER,
  validateAnswers,
  type ChildChannel,
  type GitAuthFailCategoryWire,
  type GcFailure,
  type RunnerSessionProvenance,
  type HomePaths,
  type ParleyConfig,
  type ProfileConfig,
  type RunnerCapabilities,
  type RunnerLeaseSpec,
  type RunnerTaskPhase,
  type RunnerWirePhase,
  type TaskErrorCategory,
  type WorkflowDefinition,
  type WorkflowStepNode,
} from "@useparley/core";
import {
  opencodeLegacyDiagnostic,
  OPENCODE_LEGACY_DIAG_PREFIX,
  opencodeSpawnEnv,
  sweepOpencodeDatabases,
  type OpencodeDatabaseEntry,
} from "./opencode-db.js";
import { resolveRepoIdentity } from "./repo-identity.js";
import {
  detectHarnessesDetailed,
  type VendorBinProblem,
} from "./fingerprint.js";
import {
  ClaimGitError,
  deleteRemoteBranchBestEffort,
  detachWorktreeHead,
  listHeldMirrorRepoKeys,
  listManagedClones,
  prepareClaimRepo,
  pruneUnusedClones,
  pushTaskBranch,
  type LiveMirrorUsage,
  type ManagedCloneInfo,
  type PreparedRepo,
} from "./mirror.js";

/** Compat re-exports for deep imports (`@useparley/daemon/engine.js`) during #209 migration. */
export { DEFAULT_RUNNER_HEARTBEAT_TIMEOUT_MS, TASK_HEADER, type RunnerLeaseSpec };
import {
  gitMetadataFields,
  VENDOR_DIAG_PREFIX,
  type HubInfo,
  type SandboxMode,
  type SpawnPlan,
  type TaskSpec,
  type VendorAdapter,
  type VendorEvent,
} from "./adapters/types.js";
import {
  answerQaTurn,
  attemptRootId,
  opencodeChainSession,
  setOpencodeChainSession,
  retainedAttemptRoots,
  currentSeq,
  deleteSession,
  deleteTask,
  bumpRunSeq,
  getRun,
  getRunBlockReason,
  getRunSeq,
  getRunner,
  getMeta,
  getSession,
  getTask,
  isRunTerminalState,
  sessionHasTasks,
  setRunBlockReason,
  insertDeliverable,
  insertQaTurn,
  insertSession,
  insertTask,
  listAllSessions,
  listExpiredSessions,
  listExpiredTasks,
  listQaTurns,
  listRunners,
  listRoutingWaitTasks,
  listRuns,
  listRunsForSession,
  listSessions,
  listQueuedTasks,
  listTasks,
  listTasksForSession,
  listTasksForRun,
  markRunnerCompleted,
  markRunnerUnreachable,
  nextDeliverableId,
  nextQuestionId,
  nextTaskId,
  parseUnreachableRepos,
  resolveRun,
  resolveTask,
  selectClaimablePendingTask,
  unreachableRepoKeys,
  updateRunEval,
  updateSession,
  updateTask,
  countSlotHoldingForProfile,
  countSlotHoldingForVendor,
  SLOT_HOLDING_STATES,
  type DatabaseHandle,
  type ProcessAnchor,
  type QaTurnRow,
  type RunRow,
  type SessionRow,
  type SessionSummary,
  type TaskDataPatch,
  type TaskRow,
} from "./db.js";
import {
  hasRunnerAffinity,
  InProcessExecutor,
  type InProcessExecutorHost,
} from "./executor.js";
import {
  decideDispatch,
  formatCapabilityDiagnosis,
  formatRepoExclusions,
  formatWaitingReason,
  matchExecutors,
  partitionFleetForRepo,
  type ExecutorCapability,
} from "./routing.js";
import {
  createInbox,
  sqliteAckStore,
  sqliteRunSnapshot,
  sqliteTaskSnapshot,
  type Inbox,
  runInboxTierState,
  type InboxEvent,
  type WatchSet,
} from "./inbox.js";
import {
  decayTaskDeliverables,
  resolveDeclaredOutputKeysForRun,
  runOwnedExpiryGate,
  sweepRunRetention,
  type GcRunEntry,
} from "./run-retention.js";
import {
  noteEventResolved,
  noteInboxDelivery,
  isPanickedSession,
  clearSessionPanic,
} from "./session-panic.js";
import {
  createRunTransitions,
  createTaskTransitions,
  type RunTransitions,
  type TaskTransitions,
  type Transition,
} from "./transition.js";
import {
  materializeChildHub,
  materializeContext,
  snapshotWorkspaceContext,
  readProjectClassification,
  readEvalEnabled,
  readProjectTaskTypes,
  readResumeEnabled,
  readRetryMax,
  readRetryWindowMs,
  type ContextFile,
} from "./context.js";
import {
  CODE_REATTEMPT_WINDOW_EXPIRED,
  CODE_RETRY_LIMIT_EXCEEDED,
  collectAttemptChain,
  composeFreshFixBody,
  countResumedAttempts,
  DEFAULT_RETRY_MAX,
  DEFAULT_RETRY_WINDOW_MS,
  parentTerminalAgeMs,
  reattemptWindowMessage,
  retryLimitMessage,
} from "./retry.js";
import {
  CODE_SESSION_REQUIRED,
  classifySessionLiveness,
  isPidAlive,
  isSessionCandidateLive,
  normalizeOptionalProvenance,
  readMachineId,
  readPidStartTime,
  resolveSessionBinding,
  sessionRequiredMessage,
  snapshotFromSession,
  type PidAliveFn,
  type PidStartTimeFn,
  type ProvenanceSnapshot,
} from "./session-binding.js";
import { liveGroupPids, stopProcessGroup } from "./process-group.js";
import { taskLogDir } from "./discovery.js";
import {
  actionRunVerb,
  cancelRunRow,
  listCancellableRunTasks,
  drainRuns,
  forkRun,
  type ForkApplyResult,
  type ForkRunRequest,
  type GateVerbRequest,
  type RunDrainHost,
} from "./run-engine.js";
import { inferBlockReason } from "./run-gates.js";
import {
  startRun as startRunImpl,
  type InputFlag,
  type StartRunResult,
} from "./run-start.js";
import { readRunInputs } from "./run-workspace.js";
import { resolveRubricForRun, resolveRubricForTask } from "./rubrics.js";
import {
  deliverablesFromReport,
  generateReportSchema,
  materializeInputs,
  renderInputsSection,
  type InputPortValue,
  type OutputPortSpec,
  type RenderInputEntry,
} from "./deliverables.js";
import {
  loadRunDefinition,
  snapshotNodePrompt,
  snapshotSlotAppend,
} from "./run-definition.js";
import { composeStepBody, PromptPathError } from "./prompt-layers.js";
import {
  resolveStepExecution,
  StepConfigError,
} from "./run-preflight.js";
import {
  runCheckoutPath,
  runScratchPath,
  resolveScratchStepWorkspace,
  resolveStepWorkspace,
  runBranchName,
} from "./run-workspace.js";
import {
  assertValidSchema,
  DEFAULT_REPORT_SCHEMA,
  enrichReportFilesChanged,
  parseJsonColumn,
  resolveReportSchema,
  validateReport,
  type JsonSchema,
  type Report,
} from "./report.js";
import { buildProtocolPreamble, finishInstruction } from "./preamble.js";
import {
  assembleChildPrompt,
  assemblePromptPreview,
  composeOperatorInstructions,
  composeOrchestratorInstructions,
} from "./prompt-layers.js";
import {
  appendLaunchCommand,
  captureLaunchCommand,
  resolveDeclaredTraceField,
  resolveTraceField,
  upgradeTraceField,
  type ResolvedTraceField,
} from "./trace.js";
import {
  attachWorktree,
  childAuthoredIgnoredPaths,
  commonGitDir,
  createWorktree,
  excludeMaterializedFiles,
  excludeMaterializedFilesInCwdRepo,
  gitDir,
  isValidGitCheckout,
  removeWorktree,
  repoRoot,
  worktreeDirt,
  worktreeModification,
  writeMaterializedFiles,
} from "./worktree.js";

/** Re-export transition type for callers that imported it from the engine. */
export type { Transition } from "./transition.js";

/** Default `--answer-timeout`: 30 minutes (spec §2). */
export const DEFAULT_ANSWER_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * How long a leased remote task may go without a runner heartbeat before the
 * daemon fails it with a runner-lost error. Override via
 * `PARLEY_RUNNER_HEARTBEAT_MS` for fast tests (read each call so tests can set
 * the env after the module loads).
 */
export function runnerHeartbeatTimeoutMs(): number {
  const parsed = Number(process.env.PARLEY_RUNNER_HEARTBEAT_MS ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RUNNER_HEARTBEAT_TIMEOUT_MS;
}

/** Durable task contexts + executor metadata, retained with the task's logs. */
const RUNNER_META_FILE = "runner-meta.json";

/**
 * Tiny #319 progress sidecar (phase / last_event_at / leased_at). Kept separate
 * from runner-meta so the events/heartbeat hot path never rewrites multi-MB
 * context blobs (F2).
 */
const RUNNER_PROGRESS_FILE = "runner-progress.json";

/**
 * After `submit_report` is accepted the task stays `running` until the vendor
 * stream closes, so the final usage event can land in the same DB update as
 * `completed` (#72). If the child never exits, stop its group then complete
 * with best-effort usage — generous enough for trailing events (e.g. codex's
 * `turn.completed`), short enough that a hung child does not park `watch`
 * for minutes. Override via `PARLEY_REPORT_ACCEPTED_FALLBACK_MS` for tests.
 */
export const REPORT_ACCEPTED_FALLBACK_MS = 30_000;

/** Resolve the post-report fallback window (env override for fast tests). */
function reportAcceptedFallbackMs(): number {
  const raw = process.env.PARLEY_REPORT_ACCEPTED_FALLBACK_MS;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return REPORT_ACCEPTED_FALLBACK_MS;
}

/** What an `ask_orchestrator` call settles with: an answer, or a tool error. */
type AskOutcome = { answer: string } | { error: string };

/**
 * A blocking `ask_orchestrator` call parked in daemon memory until answered —
 * or until `timer` fires the answer-timeout and stalls the task (#18).
 */
interface PendingQuestion {
  questionId: string;
  resolve: (outcome: AskOutcome) => void;
  timer: NodeJS.Timeout;
}

/**
 * A caller mistake surfaced to the CLI plane as HTTP 400 → exit code 2
 * (or a distinct code when {@link code} is set — e.g. retry gates #158).
 */
export class DelegateError extends Error {
  override readonly name = "DelegateError";
  constructor(
    message: string,
    /** Stable machine-readable code when the CLI maps to a non-2 exit. */
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Workspace contention has a caller-facing message even on the queued spawn path. */
class WorkspaceReuseError extends DelegateError {}

/**
 * Breaking rename message for retired vendor ids (#286). Returns null for
 * unknown-but-not-retired ids so callers fall through to the generic list.
 */
export function retiredVendorMessage(vendor: string): string | null {
  if (vendor === "gemini") {
    return (
      "unknown vendor: gemini — replaced by antigravity (binary `agy`); " +
      "update vendors.gemini → vendors.antigravity (#286). No alias or auto-migration."
    );
  }
  return null;
}

/** Best-effort message from a thrown value (git errors arrive as `Error`). */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** How many artifact paths a retention reason/diagnostic names before eliding. */
const ARTIFACT_LIST_LIMIT = 5;

/** Comma-joined artifact paths, capped so a reason line stays readable (#401). */
function formatArtifactList(paths: readonly string[]): string {
  const head = paths.slice(0, ARTIFACT_LIST_LIMIT).join(", ");
  const rest = paths.length - ARTIFACT_LIST_LIMIT;
  return rest > 0 ? `${head}, +${rest} more` : head;
}

/**
 * Last-resort port map when the workflow definition cannot be resolved.
 * Every reported key becomes a text atom (inline deliverable). Used only
 * after {@link TaskEngine.resolveStepOutputPorts} fails — see #238 fix.
 */
function fallbackTextOutputPorts(
  report: Readonly<Record<string, unknown>>,
  reportSchemaJson: string | null,
): Record<string, OutputPortSpec> {
  const ports: Record<string, OutputPortSpec> = {};
  const schema = parseJsonColumn<{
    properties?: Record<string, unknown>;
  }>(reportSchemaJson);
  if (schema?.properties !== undefined) {
    for (const name of Object.keys(schema.properties)) {
      ports[name] = { type: { kind: "text" } };
    }
    return ports;
  }
  for (const name of Object.keys(report)) {
    if (name === "summary" || name === "outcome" || name === "files_changed") {
      continue;
    }
    ports[name] = { type: { kind: "text" } };
  }
  return ports;
}

/**
 * Minimal adapter for free-form launch-template vendors outside the registry
 * (#195 / ADR-0015). Argv comes from the template, not prepare/resume. Teaches
 * the HTTP child channel so ask/report work without MCP harness wiring.
 * parseEvent is a no-op — raw logs remain the durable record.
 */
function createGenericTemplateAdapter(vendorId: string): VendorAdapter {
  const emptyPlan = (task: TaskSpec): SpawnPlan => ({
    argv: [],
    env: {},
    files: [],
    cwd: task.cwd,
  });
  return {
    id: vendorId,
    childChannel: "http",
    writableGitMetadata: false,
    // Template profiles have no real vendor isolation (#279).
    // full is always enforced: unrestricted access is what full asks for.
    enforcement: {
      "read-only": { level: "none", via: "generic template adapter" },
      workspace: { level: "none", via: "generic template adapter" },
      full: { level: "enforced", via: "no isolation requested" },
      "network:false": { level: "none", via: "generic template adapter" },
    },
    prepare(task) {
      return Promise.resolve(emptyPlan(task));
    },
    resume(task) {
      return Promise.resolve(emptyPlan(task));
    },
    parseEvent() {
      return [];
    },
    sessionId() {
      return undefined;
    },
  };
}

/** Recursively sum on-disk bytes for a path; missing paths contribute 0. */
function directoryBytes(root: string): number {
  let total = 0;
  let st: fs.Stats;
  try {
    st = fs.lstatSync(root);
  } catch {
    return 0;
  }
  if (st.isFile() || st.isSymbolicLink()) return st.size;
  if (!st.isDirectory()) return 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    total += directoryBytes(path.join(root, entry.name));
  }
  return total;
}

/** One task considered (or removed) by a retention sweep (#153). */
export interface GcTaskEntry {
  task_id: string;
  state: string;
  completed_at: string | null;
  /** Estimated on-disk bytes reclaimed (logs + worktree). */
  bytes: number;
  worktree: string | null;
}

/** Result of `parley gc` / the scheduled daemon sweep (#153 / #244). */
export interface GcResult {
  dry_run: boolean;
  /** Tasks purged (or listed when dry-run). */
  removed: number;
  /** Sum of estimated on-disk bytes for removed (or listed) tasks, runs and chain databases. */
  freed_bytes: number;
  tasks: GcTaskEntry[];
  /** Orphan chain directories removed (or that would be removed). */
  opencode_databases: OpencodeDatabaseEntry[];
  /**
   * Runs decayed (or listed when dry-run): `purged_at` stamp + scratch
   * subtree removal (#244). Empty when no terminal run is past the cutoff.
   */
  runs: GcRunEntry[];
  /** Task, run, chain, or sweep failures that did not block the rest. */
  failed: GcFailure[];
}

export interface DelegateRequest {
  prompt: string;
  /**
   * Vendor id. Optional when `profile` is set — the profile supplies the vendor
   * (explicit request vendor still wins). Null means "not specified".
   */
  vendor: string | null;
  /**
   * Named profile from `~/.parley/parley.json` `profiles.<name>` (#113). Null
   * when the caller named a vendor directly. Explicit request fields beat
   * profile values; profile values beat ADR defaults.
   */
  profile: string | null;
  /**
   * Opaque model string. Null means "not specified" (use profile, else none) —
   * not "clear the profile's model".
   */
  model: string | null;
  /** Opaque reasoning-effort string (spec §9); null means not specified. */
  effort: string | null;
  name: string | null;
  /**
   * Explicit orchestrator session override (`--session` / `PARLEY_SESSION_ID`).
   * Null when omitted — the daemon binds via ancestry / single-live fallback
   * (#162). Free-form ids still stamp when evals are off.
   */
  orchestratorSessionId: string | null;
  /**
   * Caller's process-ancestry chain (self first) for session binding (#162).
   * Empty/absent when the client cannot walk the table.
   */
  ancestryChain?: ProcessAnchor[];
  /**
   * Absolute workspace root the caller is operating in (#162). Used for
   * single-live-session fallback and eval gating.
   */
  workspaceRoot?: string | null;
  /** The invocation directory: an explicit `--cwd`, else the caller's cwd. */
  cwd: string;
  /**
   * Whether to create an isolated worktree (default path). False when the
   * caller passed `--cwd`, which runs the child directly in that directory.
   */
  useWorktree: boolean;
  /** Ref to branch the worktree from; null means the repo's current HEAD. */
  baseRef: string | null;
  /**
   * Normalized sandbox posture when the caller set it explicitly; null means
   * use the profile (if any) then ADR-0006 default (`workspace`).
   */
  sandbox: SandboxMode | null;
  /**
   * Network access when the caller set it explicitly; null means use the
   * profile (if any) then ADR-0006 default (on).
   */
  network: boolean | null;
  /** `--answer-timeout` in ms; null means the daemon default (30m). */
  answerTimeoutMs: number | null;
  /**
   * Caller-supplied report schema (`--report-schema`); null uses parley's
   * default. Arbitrary parsed JSON — validated as a JSON Schema before the task
   * is created, so a non-schema is rejected here (→ exit 2).
   */
  reportSchema: unknown;
  /**
   * `--context` files, read by the CLI and shipped by value (name + contents).
   * Materialized under `.parley/context/` in the workspace (spec §7); the CLI
   * has already rejected an unreadable file (→ exit 2) before this point.
   */
  contexts: ContextFile[];
  /**
   * Remote runner affinity (`--runner <name>`), if any (#111 / ADR-0012). Null
   * means the task executes in-daemon (default). When set, the task stays
   * pending until that runner leases it — never locally spawned.
   */
  runner: string | null;
  /**
   * Client-resolved repo identity for remote-daemon cases where `cwd` may not
   * exist on the daemon host (#318). When the path is present on this host,
   * identity is still re-resolved from the checkout (authoritative).
   */
  repoKey?: string | null;
  repoFetchUrl?: string | null;
  /** Client-resolved base commit (required for deferred mirror workspace). */
  baseSha?: string | null;
  /**
   * Task size classification; null when unset (#118 / #161). Validated against
   * the project's hot-read classification set after repo resolution.
   */
  size: string | null;
  /**
   * Task difficulty; null when unset (#118 / #161). Validated against the
   * project's hot-read classification set after repo resolution.
   */
  difficulty: string | null;
  /**
   * Work-domain task type (#151). Null/absent means store `other`. Validated
   * against the project's hot-read `taskTypes` set after repo resolution.
   */
  type: string | null;
  /**
   * When true (`delegate --dry-run`, #161): run the task normally, then purge
   * the row (and logs/worktree) on terminal so nothing is recorded.
   */
  dryRun?: boolean;
}

/**
 * `parley fix <task> "<brief>"` request (#152) — create a linked attempt that
 * inherits the parent's classification/posture/workspace and optionally
 * resumes its vendor session. `#158`: `--fresh` skips resume gates and
 * composes opening context.
 */
export interface FixRequest {
  /** Parent task ref (short id or name). */
  parentRef: string;
  /** The fix brief that becomes this attempt's prompt. */
  prompt: string;
  /**
   * When true (`parley fix --fresh`), force a blank session, skip retry budget
   * and reattempt-window gates, and compose original-brief + history + fix
   * request behind the channel-matched preamble.
   */
  fresh?: boolean;
  /**
   * Explicit session override for this fix spawn (#162 / #372). Null/omitted ⇒
   * bind via ancestry, then parent registered session, then workspace fallback.
   */
  orchestratorSessionId?: string | null;
  /** Caller's process-ancestry chain for fresh binding (#162). */
  ancestryChain?: ProcessAnchor[];
  /** Workspace root for single-live fallback / eval gate (#162). */
  workspaceRoot?: string | null;
}

/** `parley session` registration request (#162 / #190). */
export interface RegisterSessionRequest {
  /**
   * Optional free-form harness (lowercased for grouping). Null/omit → unknown
   * provenance; never defaulted.
   */
  harness?: string | null;
  /**
   * Optional free-form model (lowercased). Null/omit → unknown provenance.
   */
  model?: string | null;
  /**
   * Optional free-form effort (lowercased). Null/omit → unknown provenance.
   */
  effort?: string | null;
  /**
   * Session id to re-anchor or (when {@link createIfMissing}) insert.
   * Null/omitted ⇒ allocate a fresh id. Unknown id without createIfMissing
   * is an error (typo protection for `--session` re-anchor).
   */
  sessionId?: string | null;
  /**
   * When true and `sessionId` is unknown, insert a new session with that id
   * (#196 plugin env / session-state). Default false preserves `--session`
   * re-anchor-only behavior.
   */
  createIfMissing?: boolean;
  /** Absolute workspace root this session is flying. */
  workspaceRoot: string;
  /** The registering process's own anchor (not the full chain). */
  anchor: ProcessAnchor;
  /**
   * Human clear of the enforcing `panicked` state (ADR-0019 / #240). Only
   * applies when re-anchoring a known session; ignored on fresh insert.
   */
  clearPanic?: boolean;
}

/** Inputs shared by delegate/fix/eval for session binding (#162 / #372). */
export interface SessionBindInput {
  explicitSessionId: string | null;
  ancestryChain: ProcessAnchor[];
  workspaceRoot: string | null;
  /** Repo (or cwd) used to read `eval.enabled`. */
  evalProjectRoot: string | null;
  /**
   * Parent task's orchestrator session id (fix path only, #372). Passed to
   * the resolver so inheritance is a full binding when still registered.
   */
  parentSessionId?: string | null;
}

/** Per-task context snapshot and executor bookkeeping, independent of workspace lifetime. */
interface RunnerMeta {
  contexts: ContextFile[];
  base_ref: string | null;
  /**
   * Local-executor mirror path bookkeeping (#318). Set when placement=local
   * but the delegate-time path is absent / not the same repo — workspace is
   * cut from a managed mirror at claim and the branch is pushed on complete.
   */
  local_mirror?: {
    push_to_origin: boolean;
    repo_local: string;
    preflight_pushed: boolean;
    source: PreparedRepo["source"];
  } | null;
}

/**
 * Tiny #319 progress file — never holds context contents. Written on claim,
 * events, worktree heartbeat, and branch; read only on lost-runner fail.
 */
interface RunnerProgress {
  /** Highest phase reached on this lease. */
  phase: RunnerTaskPhase;
  /** ISO timestamp when the lease was claimed. */
  leased_at: string | null;
  /** ISO timestamp of the most recent non-empty events POST; null if none. */
  last_event_at: string | null;
}

/** Resolved create-time fields after profile + defaults (#113 / #154 / #195). */
interface ResolvedDelegate {
  vendor: string;
  profile: string | null;
  model: string | null;
  effort: string | null;
  /**
   * Provenance of model: `resolved` (adapter path), `declared` (template
   * profile), or null when unknown (#154 / #195).
   */
  model_source: string | null;
  /**
   * Provenance of effort: same vocabulary as {@link model_source}.
   */
  effort_source: string | null;
  sandbox: SandboxMode;
  network: boolean;
  /**
   * True when the resolved profile carries a launch template (#195 / ADR-0015).
   * Skips adapter argv composition, the model allowlist, and resume composition.
   */
  launchTemplate: boolean;
}

/**
 * The task engine: owns task rows, spawns vendor children through their
 * adapters, captures raw vendor streams as per-task JSONL, applies lifecycle
 * transitions, and wakes long-poll waiters on terminal states.
 *
 * Each vendor leads its own persisted POSIX process group (ADR-0036). Normal
 * shutdown stops those groups; after an abrupt daemon death, startup marks
 * interrupted tasks stalled and fix checks for surviving groups before reuse.
 */
/** Why a `fix` that wanted to resume ran fresh instead (#407). */
export type ResumeSkippedReason = "workspace_recreated";

export class TaskEngine {
  /**
   * Append-only in-memory log of every task-state transition this daemon has
   * recorded (#34), in seq order. `parley watch`'s multi-task long-poll scans it
   * to replay a transition after a caller's `since`, or blocks on `eventWaiters`
   * until the next one. Lost on restart — a reconnecting watcher just resumes
   * from the current seq; nothing before connect is replayed (spec §3).
   */
  private readonly transitions: Transition[] = [];
  /**
   * Paired state-write + notify path (#206). All lifecycle state mutations go
   * through here so seq / log / wake / concurrency drain cannot be forgotten.
   */
  private readonly taskTransitions: TaskTransitions;
  /**
   * ADR-0007 / ADR-0019 inbox (peek / ack / waitFor / allDone) — level-triggered
   * view over task rows + run rows + acks (#207 / #240). Wake bus stays on
   * {@link eventWaiters}.
   */
  private readonly inbox: Inbox;
  /**
   * Run firehose recorder (ADR-0019). Shares the transition log / wake bus with
   * task transitions so `watch --follow` sees `run.*` events.
   */
  private readonly runTransitions: RunTransitions;
  /**
   * Last observed (state, node, iteration) per run id — used to emit edge
   * transitions after drainRuns / actionRun without modifying updateRun.
   */
  private readonly runSnapshots = new Map<
    string,
    { state: string; current_node: string | null; iteration: number }
  >();
  /** Long-poll waiters (inbox / firehose / SSE) parked until the next transition. */
  private readonly eventWaiters = new Set<() => void>();
  /**
   * Live `ask_orchestrator` calls, keyed by task id. The value's `resolve`
   * unblocks the child's MCP request with the answer text (or a tool error on
   * stall). One per task by construction (the child blocks while asking).
   * These live only in memory — a daemon restart abandons them; the startup
   * sweep marks their tasks `stalled` and `parley answer` resumes them.
   */
  private readonly pending = new Map<string, PendingQuestion>();
  /**
   * Live vendor children, keyed by task id — the handle `cancel` uses to
   * terminate a running child; also stopped on stall and daemon exit.
   */
  private readonly children = new Map<string, ChildProcess>();
  /** Only groups spawned by this instance may be signalled during shutdown. */
  private readonly ownedGroups = new Map<number, string>();
  /** Concurrent stop paths may overlap; close checks defer to all of them. */
  private readonly stoppingGroups = new Map<number, number>();
  /** Suppress spawn/exit lifecycle changes until cancellation has stopped the group. */
  private readonly cancelling = new Set<string>();
  private readonly inFlightCancels = new Map<string, Promise<TaskRow>>();
  private readonly resuming = new Set<string>();
  /** Per-attempt-chain reservations bridge checks through pgid persistence. */
  private readonly attemptChainReservations = new Map<string, { taskId: string }>();
  /** Pending fix/answer preparations release their ownership on spawn, failure or cancel. */
  private readonly spawnWorkspaceReservations = new Map<string, () => void>();
  private readonly cancellingRuns = new Set<string>();
  private shutdownStop: Promise<void> | undefined;
  /**
   * Fallback timers armed when a report is accepted while the vendor child is
   * still live (#72). Stop its group if the stream never closes (#410).
   */
  private readonly reportFallbackTimers = new Map<string, NodeJS.Timeout>();
  /** Stream close must not publish completion before a fallback group stop finishes. */
  private readonly reportFallbackStops = new Set<string>();
  /**
   * Per-task runner heartbeat timers (#111): re-armed on each lease/heartbeat;
   * fire `fail` with a runner-lost error when the window elapses.
   */
  private readonly runnerHeartbeatTimers = new Map<string, NodeJS.Timeout>();
  /**
   * Task ids created with `delegate --dry-run` (#161). On terminal transition
   * the row + logs + worktree are purged so nothing is recorded. In-memory
   * only — a daemon restart mid dry-run may leave a rare orphan row.
   */
  private readonly dryRunTaskIds = new Set<string>();
  /**
   * Task ids admitted to spawn but not yet holding a DB slot (`running` /
   * `awaiting_answer`) — counted toward concurrency caps so prepare races
   * cannot over-admit (#171).
   */
  private readonly admitted = new Set<string>();
  /**
   * Re-entrancy guard for {@link drainRuns} (#237). A state change may unlock
   * more work mid-walk; nested calls are no-ops. (Concurrency-queue re-entrancy
   * is owned by {@link InProcessExecutor.drain} — #326.)
   */
  private drainingRuns = false;
  /**
   * Long-poll waiters parked on `POST /runner/lease` until a matching pending
   * task appears or the poll window elapses.
   */
  private readonly runnerLeaseWaiters = new Set<() => void>();
  /**
   * Daemon-local executor (#312 / ADR-0028 / #315): claims tasks routing
   * selected for in-process execution. Runners claim over the lease wire.
   */
  private readonly localExecutor: InProcessExecutor;
  /**
   * Presence probe for registered runners (#315). Injected by the server so
   * open lease long-polls count as online without coupling engine to HTTP.
   * Default: last_seen-only (grace via derive is server-side; without a probe
   * every registered runner is treated as online so claim still works).
   */
  private runnerOnlineProbe: ((name: string) => boolean) | null = null;
  /**
   * Per-task routing-queue timers (#315): fire fail with capability diagnosis
   * when capable-but-offline wait exceeds `daemon.routing.queueTimeoutMs`.
   */
  private readonly routingTimeoutTimers = new Map<string, NodeJS.Timeout>();
  /**
   * Short-TTL cache for fleet inventory (config + PATH fingerprint) so
   * dispatchClaim / timeout ticks do not re-sweep PATH every call (#315 F10).
   */
  private fleetCache: { atMs: number; fleet: ExecutorCapability[] } | null = null;
  /**
   * Configured-but-unresolvable vendor bins from the last fleet computation
   * (#379). Recomputed with the fleet cache; surfaced in routing diagnoses so
   * a bad bin path is reported as itself rather than as a missing vendor.
   */
  private binProblems: readonly VendorBinProblem[] = [];
  private static readonly FLEET_CACHE_TTL_MS = 3_000;
  /**
   * Set once the daemon is going down: child exits stop being lifecycle events
   * (their tasks stay recorded `running`/`awaiting_answer`, and the *next*
   * daemon's startup sweep marks them `stalled` — the crash story, spec §3)
   * and must not touch the database, which is closing.
   */
  private shuttingDown = false;
  /** MCP endpoint port — published by the server once it has bound. */
  private hubPort: number | null = null;

  constructor(
    private readonly db: DatabaseHandle,
    private readonly paths: HomePaths,
    private readonly adapters: Map<string, VendorAdapter>,
  ) {
    // In-process executor host: concurrency + spawn stay on the engine; the
    // claim loop lives on InProcessExecutor (see packages/daemon/src/executor.ts).
    // isLocalTask: only true for tasks with no runner field (unpinned, or not
    // yet claimed by a remote executor). Once a runner claims, runner is set.
    const localHost: InProcessExecutorHost = {
      isShuttingDown: () => this.shuttingDown,
      isLocalTask: (task) => !hasRunnerAffinity(task),
      canAdmit: (task) => this.canAdmit(task),
      enqueue: (taskId) => this.enqueueTask(taskId),
      executeClaimed: (task) => this.admitAndStart(task),
      listQueued: () => listQueuedTasks(this.db),
      isAlreadyAdmitted: (taskId) => this.admitted.has(taskId),
    };
    this.localExecutor = new InProcessExecutor(localHost);

    const transitionHooks = {
      append: (t: Transition) => {
        this.transitions.push(t);
      },
      wake: () => {
        this.wakeEventWaiters();
      },
      onSlotFreed: () => {
        this.drainConcurrencyQueue();
        // #237: a settled run-owned task may unlock the run cursor (advance).
        this.drainRuns();
      },
      onTerminal: (taskId: string) => {
        // Dry-run (#161): after waiters observe the terminal event, purge the
        // row so list/status leave no record. A short delay lets an already-
        // parked (or just-started) watch read the terminal state first.
        if (this.dryRunTaskIds.has(taskId)) {
          const timer = setTimeout(() => this.purgeDryRunTask(taskId), 250);
          timer.unref();
        }
      },
    };
    this.taskTransitions = createTaskTransitions(db, transitionHooks);
    this.runTransitions = createRunTransitions(db, transitionHooks);
    this.inbox = createInbox(
      sqliteTaskSnapshot(db),
      sqliteAckStore(db),
      sqliteRunSnapshot(db),
    );
    // Seed run snapshots so the first post-start drain only emits real edges.
    // Ensure every already-actionable run has an event-id seq (restart safety:
    // a gate that predates this daemon must still surface in the inbox).
    // Backfill missing block_reason via inferBlockReason when definition loads
    // — never substring-guess from error text in the inbox.
    for (const run of listRuns(this.db)) {
      this.runSnapshots.set(run.id, {
        state: run.state,
        current_node: run.current_node,
        iteration: run.iteration,
      });
      if (run.state === "blocked") {
        this.ensureRunBlockReason(run);
      }
      const tier = runInboxTierState({
        state: run.state,
        block_reason: getRunBlockReason(this.db, run.id),
      });
      if (tier !== null && getRunSeq(this.db, run.id) === 0) {
        bumpRunSeq(this.db, run.id);
      }
    }
    // Re-arm heartbeats for runner tasks that survived a daemon restart
    // (excluded from the process-group crash sweep).
    for (const task of listTasks(this.db)) {
      if (
        hasRunnerAffinity(task) &&
        !isTerminalState(task.state) &&
        task.state !== "pending"
      ) {
        this.armRunnerHeartbeat(task.id);
      }
    }
    // #315: re-arm or expire durable routing deadlines across restart.
    // May fail() expired routing-wait tasks (fine pre-bind — they need no hub).
    // fail() → onSlotFreed must NOT admit other tasks while hubPort is null
    // (#333 cascade); drainConcurrencyQueue / drainRuns early-return until
    // start() after setHubPort.
    this.rearmRoutingDeadlines();
    // #333: do NOT drain the concurrency queue or runs here. admitAndStart →
    // startAdmittedTask → hubFor() needs a bound hub port; setHubPort + start()
    // run from the server's listen callback after bind. Pre-bind onSlotFreed
    // (e.g. from rearm above) is also gated inside the drain helpers.
  }

  /**
   * Publish the MCP/HTTP hub port once the daemon has bound a TCP port.
   * Must be called before {@link start} so restart recovery can launch work.
   */
  setHubPort(port: number): void {
    this.hubPort = port;
  }

  /**
   * Begin restart recovery after the hub has bound (#333 / #171 / #237).
   *
   * Call only after {@link setHubPort}: drained queued tasks, in-flight run
   * advances, and fix reattempts all share startAdmittedTask → hubFor(), which
   * throws while the port is still null. Also catches up any pre-bind
   * onSlotFreed that was deferred by the hubPort gate on the drain helpers.
   * Production wiring is the listen callback in server.ts (`setHubPort` then
   * `start`).
   *
   * Idempotent: a second call re-drains (no-op when nothing is waiting /
   * already admitted — executor draining flag + admitted set).
   */
  start(): void {
    if (this.hubPort === null) {
      throw new Error("task engine start requires hub port (call setHubPort first)");
    }
    // #171: re-drain durable queued tasks in original FIFO order after restart.
    // Synchronous: only claims (async spawn is fire-and-forget via admitAndStart).
    this.drainConcurrencyQueue();
    // #237: resume advance for any run left mid-flight across a restart.
    this.drainRuns();
  }

  /**
   * Inject runner presence for routing (#315). Server passes open-poll +
   * last_seen derivation so the engine never owns HTTP connection state.
   */
  setRunnerOnlineProbe(probe: (name: string) => boolean): void {
    this.runnerOnlineProbe = probe;
  }

  /**
   * Re-evaluate pending tasks waiting on capable-but-offline routing after a
   * runner registers or comes online (#315). Clears wait reasons and either
   * wakes lease waiters or offers local when appropriate.
   */
  redispatchRoutingWaits(): void {
    this.invalidateFleetCache();
    for (const task of listRoutingWaitTasks(this.db)) {
      if (task.state !== "pending") continue;
      // Do not clear the durable deadline until a claim or local start wins;
      // only re-evaluate (may clear queue_reason when a runner is now online).
      this.clearRoutingTimeout(task.id);
      const refreshed = getTask(this.db, task.id);
      if (refreshed) this.dispatchClaim(refreshed);
    }
    // Wake lease waiters so a newly online runner can claim remote-routed work.
    this.wakeRunnerLeaseWaiters();
  }

  list(limit?: number): TaskRow[] {
    return listTasks(this.db, limit).map((t) => this.withQueueInfo(t));
  }

  /**
   * {@link list} narrowed to one orchestrator session (#389). Filtering in SQL
   * rather than over the full list keeps a session-scoped `GET /tasks` cheap on
   * a store with thousands of tasks.
   */
  listForSession(sessionId: string, limit?: number): TaskRow[] {
    return listTasksForSession(this.db, sessionId, limit).map((t) => this.withQueueInfo(t));
  }

  /**
   * Distinct orchestrator sessions known via tasks, most-recent first (#88).
   * Optional `query` filters by id substring.
   */
  listSessions(query?: string): SessionSummary[] {
    return listSessions(this.db, query);
  }

  /**
   * Register or re-anchor an orchestrator session (#162 / #190 / #196).
   * - No `sessionId` ⇒ allocate a fresh id and insert.
   * - Known `sessionId` ⇒ re-anchor + update harness/model/effort/workspace.
   * - Unknown `sessionId` + `createIfMissing` ⇒ insert with that id (plugin
   *   env / session-state first registration).
   * - Unknown `sessionId` without createIfMissing ⇒ usage error.
   * Harness/model/effort are optional; null stores as honest unknown.
   * Non-null values are lowercased for grouping. Does not rewrite past
   * task/eval dual snapshots.
   */
  registerSession(request: RegisterSessionRequest): SessionRow {
    const harness = normalizeOptionalProvenance(request.harness);
    const model = normalizeOptionalProvenance(request.model);
    const effort = normalizeOptionalProvenance(request.effort);
    if (request.workspaceRoot === "" || request.workspaceRoot === null) {
      throw new DelegateError("session: workspace_root is required");
    }
    const anchor = request.anchor;
    if (
      typeof anchor?.machine_id !== "string" ||
      anchor.machine_id === "" ||
      typeof anchor.pid !== "number" ||
      !Number.isFinite(anchor.pid) ||
      typeof anchor.start_time !== "string" ||
      anchor.start_time === ""
    ) {
      throw new DelegateError(
        "session: anchor must be { machine_id, pid, start_time }",
      );
    }

    const existingId =
      typeof request.sessionId === "string" && request.sessionId !== ""
        ? request.sessionId
        : null;

    if (existingId !== null) {
      const existing = getSession(this.db, existingId);
      if (existing) {
        if (request.clearPanic === true) {
          clearSessionPanic(this.db, existingId);
        }
        return updateSession(this.db, existingId, {
          harness,
          model,
          effort,
          workspace_root: request.workspaceRoot,
          anchor,
        });
      }
      if (request.createIfMissing !== true) {
        throw new DelegateError(`unknown session: ${existingId}`);
      }
      return insertSession(this.db, {
        id: existingId,
        harness,
        model,
        effort,
        workspace_root: request.workspaceRoot,
        anchor,
      });
    }

    // Fresh id: short, unique, free-form-friendly (matches historical session ids).
    const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return insertSession(this.db, {
      id,
      harness,
      model,
      effort,
      workspace_root: request.workspaceRoot,
      anchor,
    });
  }

  /**
   * Warning from the most recent {@link bindOrchestrator} call (multi-live
   * most-recent fallback, #280). Cleared by {@link takeSessionBindingWarning}.
   */
  private lastSessionBindingWarning: string | null = null;

  /**
   * Consume the warning from the most recent bind (HTTP layer threads it to
   * the CLI for stderr). Single-threaded request handlers call this before the
   * next bind.
   */
  takeSessionBindingWarning(): string | null {
    const w = this.lastSessionBindingWarning;
    this.lastSessionBindingWarning = null;
    return w;
  }

  /**
   * Resolve orchestrator binding for a call (#162 / #280 / #372). Returns a
   * provenance snapshot when a registered session binds, a free-form id when
   * the caller overrode with an unregistered id, or null when unbound. Throws
   * `session_required` when evals are on and nothing resolves.
   *
   * Multi-live workspace fallback binds the most-recently-updated live session
   * and records a warning (no hard ambiguous error). Fix passes the parent's
   * session id so inheritance ranks after explicit/ancestry (#372).
   */
  private bindOrchestrator(
    input: SessionBindInput,
  ): { snapshot: ProvenanceSnapshot | null; freeformId: string | null } {
    this.lastSessionBindingWarning = null;
    const workspaceRoot = input.workspaceRoot ?? "";
    const machineId = readMachineId();
    const result = resolveSessionBinding({
      explicitSessionId: input.explicitSessionId,
      ancestryChain: input.ancestryChain,
      workspaceRoot,
      sessions: listAllSessions(this.db),
      isSessionLive: (session) => isSessionCandidateLive(session, machineId),
      parentSessionId: input.parentSessionId ?? null,
    });

    let snapshot: ProvenanceSnapshot | null = null;
    let freeformId: string | null = null;
    if (result.kind === "bound") {
      snapshot = snapshotFromSession(result.session);
      if (result.warning !== undefined) {
        this.lastSessionBindingWarning = result.warning;
      }
    } else if (result.kind === "freeform") {
      freeformId = result.sessionId;
    }

    const evalsOn = readEvalEnabled(input.evalProjectRoot);
    if (evalsOn && snapshot === null) {
      // Free-form ids without registration lack harness/model/effort — not
      // attributable enough when evals are on.
      throw new DelegateError(sessionRequiredMessage(), CODE_SESSION_REQUIRED);
    }

    return { snapshot, freeformId };
  }

  /**
   * Delete sessions whose same-machine anchor pid is verifiably dead (#280).
   * Foreign-machine anchors are never reaped. Logs one diag line per deletion.
   * Injectable probes keep unit tests off the real process table.
   *
   * @returns ids of deleted sessions
   */
  reapDeadSessions(opts: {
    machineId?: string;
    isPidAlive?: PidAliveFn;
    readPidStartTime?: PidStartTimeFn;
  } = {}): string[] {
    const machineId = opts.machineId ?? readMachineId();
    const isAlive = opts.isPidAlive ?? isPidAlive;
    const readStart = opts.readPidStartTime ?? readPidStartTime;
    const removed: string[] = [];
    for (const session of listAllSessions(this.db)) {
      if (
        classifySessionLiveness(session, machineId, isAlive, readStart) !== "dead"
      ) {
        continue;
      }
      deleteSession(this.db, session.id);
      removed.push(session.id);
      this.appendHomeDiag(
        `session-reap: deleted dead session ${session.id} ` +
          `(machine=${session.anchor_machine} pid=${session.anchor_pid})`,
      );
    }
    return removed;
  }

  /** Best-effort append to the daemon-home `diag.log`. */
  private appendHomeDiag(line: string): void {
    try {
      fs.appendFileSync(
        path.join(this.paths.home, "diag.log"),
        `${new Date().toISOString()} ${line}\n`,
      );
    } catch {
      /* never let logging take down the daemon */
    }
  }

  get(id: string): TaskRow | undefined {
    return getTask(this.db, id);
  }

  /**
   * Merge usage attributed outside the vendor stream (the xAI reverse proxy
   * for grok, #95). Same shallow-merge semantics as `session_meta` usage on the
   * stream path (`usage = { ...existing, ...delta }`), written to the durable
   * task row so concurrent proxy calls share one bag with any stream-sourced
   * fields. Proxy-captured xAI usage is per-response; multi-call tasks may
   * undercount if only the last response's counters remain — residual risk
   * documented on #95.
   */
  mergeUsage(taskId: string, delta: Record<string, number>): void {
    if (this.shuttingDown) return;
    const task = getTask(this.db, taskId);
    if (!task) return;
    const existing = parseJsonColumn<Record<string, number>>(task.usage) ?? {};
    const merged: Record<string, number> = { ...existing };
    for (const [key, value] of Object.entries(delta)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        merged[key] = value;
      }
    }
    const patch: TaskDataPatch = { usage: JSON.stringify(merged) };
    // Best-effort cache column (#152): only write when the vendor reported a
    // cache count — never invent 0 for silent vendors (tri-state honesty).
    const cached = normalizeUsage(merged).cached;
    if (cached !== null) patch.cached_input_tokens = cached;
    updateTask(this.db, taskId, patch);
  }

  /**
   * Persist usage JSON and, when the vendor reported a cache count, the
   * durable `cached_input_tokens` column (#152). Leaves the column null when
   * cache is unreported so metrics/status never guess a hit or miss.
   */
  private usagePatch(usage: Record<string, number>): TaskDataPatch {
    const patch: TaskDataPatch = { usage: JSON.stringify(usage) };
    const cached = normalizeUsage(usage).cached;
    if (cached !== null) patch.cached_input_tokens = cached;
    return patch;
  }

  resolve(ref: string): TaskRow | undefined {
    const task = resolveTask(this.db, ref);
    return task ? this.withQueueInfo(task) : undefined;
  }

  /** Durable Q&A history for a task (#79), ask order — empty when none. */
  listQa(taskId: string): QaTurnRow[] {
    return listQaTurns(this.db, taskId);
  }

  /** The directory holding a task's captured vendor output (the diagnostics reference). */
  logDir(taskId: string): string {
    return taskLogDir(this.paths, taskId);
  }

  /**
   * Whether a vendor child is still live for this task. Normally `completed`
   * is committed at stream close (#72) or after the fallback group stop (#410).
   * A stop deadline can still leave survivors, so this remains the
   * authoritative "no more log bytes can land" signal, not the row state alone
   * (see `handleLogs`'s `eof` computation).
   */
  hasLiveChild(taskId: string): boolean {
    return this.children.has(taskId);
  }

  /**
   * Re-read `~/.parley/parley.json` (hot for vendor args/env/profiles). A
   * corrupt file throws `DelegateError` so the delegate request fails loudly
   * without taking down the daemon.
   */
  private readParleyConfig(): ParleyConfig {
    try {
      return readConfig(this.paths.config);
    } catch (err) {
      throw new DelegateError(errorMessage(err));
    }
  }

  /**
   * Resolve profile + explicit request fields. Adapter-composed paths then
   * validate against the vendor model allowlist (#185 / ADR-0014); launch-
   * template profiles skip the allowlist and record declared provenance
   * (#195 / ADR-0015). Precedence before allowlist default: explicit request >
   * profile. Posture falls back to ADR defaults. When neither vendor nor
   * profile is on the request, apply `defaults.profile` (wins) or
   * `defaults.vendor` (#175). Throws `DelegateError` on unknown/stale
   * profile/vendor, missing selection, or allowlist rejection.
   */
  private resolveDelegate(request: DelegateRequest): ResolvedDelegate {
    const config = this.readParleyConfig();
    // Explicit flags always win. Only when both are omitted do config defaults
    // apply; when both defaults are set, profile wins (it already names a vendor).
    let profile = request.profile;
    let vendorReq = request.vendor;
    const usedDefaults = profile === null && vendorReq === null;
    if (usedDefaults) {
      const defProfile = config.defaults?.profile;
      const defVendor = config.defaults?.vendor;
      if (typeof defProfile === "string" && defProfile !== "") {
        profile = defProfile;
      } else if (typeof defVendor === "string" && defVendor !== "") {
        vendorReq = defVendor;
      } else {
        throw new DelegateError(
          "vendor or profile is required (pass -v/--profile, or set defaults.vendor / defaults.profile in config)",
        );
      }
    }
    let profileCfg: ProfileConfig | undefined;
    if (profile !== null) {
      profileCfg = config.profiles?.[profile];
      if (profileCfg === undefined) {
        const known = Object.keys(config.profiles ?? {});
        const list = known.length > 0 ? known.join(", ") : "(none)";
        const via =
          usedDefaults && request.profile === null
            ? " from defaults.profile"
            : "";
        throw new DelegateError(`unknown profile${via}: ${profile} (known: ${list})`);
      }
    }
    const vendor = vendorReq ?? profileCfg?.vendor ?? null;
    if (vendor === null || vendor === "") {
      throw new DelegateError("vendor is required (or set via profile)");
    }
    const launchTemplate = profileHasLaunchTemplate(profileCfg);
    // Template profiles: declared provenance, no adapter default fill-in.
    // Adapter paths: request/profile only — allowlist supplies the default
    // combo when both are omitted (#185). Allowlist runs in `delegate` after
    // the vendor registry check so "unknown vendor" stays the first error.
    const model = launchTemplate
      ? resolveDeclaredTraceField(request.model, profileCfg?.model)
      : resolveTraceField(request.model, profileCfg?.model, null);
    const effort = launchTemplate
      ? resolveDeclaredTraceField(request.effort, profileCfg?.effort)
      : resolveTraceField(request.effort, profileCfg?.effort, null);
    return {
      vendor,
      profile,
      model: model.value,
      effort: effort.value,
      model_source: model.source,
      effort_source: effort.source,
      sandbox: request.sandbox ?? profileCfg?.sandbox ?? DEFAULT_SANDBOX,
      network: request.network ?? profileCfg?.network ?? DEFAULT_NETWORK,
      launchTemplate,
    };
  }

  /**
   * Hot-read whether a named profile currently has a launch template (#195).
   * Used by fix/resume paths so template reattempts stay fresh even if the
   * profile is edited after the parent row was created.
   */
  private profileUsesLaunchTemplate(profileName: string | null): boolean {
    if (profileName === null || profileName === "") return false;
    try {
      const config = this.readParleyConfig();
      return profileHasLaunchTemplate(config.profiles?.[profileName]);
    } catch {
      return false;
    }
  }

  /**
   * Single choke point for model+effort allowlist validation (#185 / ADR-0014).
   * Used by `delegate` (after profile resolution) and `fix` (inherited parent
   * combo). Throws `DelegateError` with the same error shapes on every path.
   */
  private resolveModelAllowlist(
    vendor: string,
    config: ParleyConfig,
    model: string | null,
    effort: string | null,
  ): { model: string; effort: string | null } {
    // Allowlist gate first — no disk I/O on the success path. CLI selection
    // is advisory for rejection text only (#284); reading it eagerly would
    // put a synchronous vendor-home read on every spawn (and a FIFO there
    // would hang the daemon event loop — #288). Defer to not_allowed only.
    try {
      const resolved = resolveAllowedCombo({
        vendor,
        vendorCfg: config.vendors?.[vendor],
        model,
        effort,
        configPath: this.paths.config,
      });
      return { model: resolved.model, effort: resolved.effort };
    } catch (err) {
      if (err instanceof ModelAllowlistError) {
        let message = err.message;
        // Advisory only (#284). Include `no_allowlist` so empty-catalog
        // vendors (goose/openhands) pre-init still name the CLI selection.
        if (err.code === "not_allowed" || err.code === "no_allowlist") {
          let cliSelected = null;
          try {
            cliSelected =
              this.adapters.get(vendor)?.readSelectedModel?.() ?? null;
          } catch {
            cliSelected = null;
          }
          message += formatCliSelectedHint(
            cliSelected,
            listAllowedCombos(config.vendors?.[vendor]),
          );
        }
        throw new DelegateError(message);
      }
      throw err;
    }
  }

  /**
   * Create a task (pending) and kick off its background run. Returns the row
   * immediately (ADR-0008); callers wait via the attention inbox (`parley watch`).
   *
   * When `runner` is set (#111 / ADR-0012), the task stays pending and is never
   * locally spawned — a remote runner leases it later.
   */
  delegate(request: DelegateRequest): TaskRow {
    const resolved = this.resolveDelegate(request);
    const adapter = this.adapters.get(resolved.vendor);
    if (!adapter) {
      // Template profiles may declare a free-form vendor outside the registry
      // (#195 / ADR-0015). Without a template the same id is still unknown.
      if (!resolved.launchTemplate) {
        const retired = retiredVendorMessage(resolved.vendor);
        if (retired !== null) throw new DelegateError(retired);
        const known = [...this.adapters.keys()].join(", ");
        // When the vendor came only from defaults.vendor (no flags, no profile),
        // name the setting so a stale default is easy to fix (#175).
        const via =
          request.vendor === null &&
          request.profile === null &&
          resolved.profile === null
            ? " from defaults.vendor"
            : "";
        throw new DelegateError(
          `unknown vendor${via}: ${resolved.vendor} (known: ${known})`,
        );
      }
    }
    // Model allowlist choke point (#185 / ADR-0014): adapter-composed paths
    // only. Template profiles are exempt and keep declared provenance (#195).
    if (!resolved.launchTemplate) {
      const allowed = this.resolveModelAllowlist(
        resolved.vendor,
        this.readParleyConfig(),
        resolved.model,
        resolved.effort,
      );
      resolved.model = allowed.model;
      resolved.effort = allowed.effort;
      resolved.model_source = allowed.model === null ? null : "resolved";
      resolved.effort_source = allowed.effort === null ? null : "resolved";
    }

    // Ids and names are interchangeable task refs, so an id-shaped name would
    // shadow (or be shadowed by) a real task id in `resolveTask`.
    if (request.name !== null && /^t\d+$/.test(request.name)) {
      throw new DelegateError(`name must not look like a task id: ${request.name}`);
    }
    // Validate runner affinity against settings before the task exists.
    if (request.runner !== null) {
      // `local` is the daemon in-process executor id — never a remote pin (#315 G4).
      if (request.runner === LOCAL_EXECUTOR_ID) {
        throw new DelegateError(
          `runner name "${LOCAL_EXECUTOR_ID}" is reserved for the daemon in-process ` +
            `executor; omit --runner to run locally`,
        );
      }
      const config = this.readParleyConfig();
      if (config.runners?.[request.runner] === undefined) {
        const known = Object.keys(config.runners ?? {});
        const list = known.length > 0 ? known.join(", ") : "(none)";
        throw new DelegateError(`unknown runner: ${request.runner} (known: ${list})`);
      }
    }

    // Session binding (#162) before any worktree/row so session_required never
    // leaves orphan state. Workspace root falls back to repo root of cwd.
    const earlyRepo = repoRoot(request.cwd);
    const workspaceRoot =
      request.workspaceRoot ?? earlyRepo ?? path.resolve(request.cwd);
    const { snapshot: orchSnapshot, freeformId: orchFreeform } = this.bindOrchestrator({
      explicitSessionId: request.orchestratorSessionId,
      ancestryChain: request.ancestryChain ?? [],
      workspaceRoot,
      evalProjectRoot: earlyRepo ?? request.cwd,
    });
    const orchSessionId = orchSnapshot?.session_id ?? orchFreeform;
    // A bad `--report-schema` is rejected before the task exists (spec §5): the
    // caller supplied it, so a non-schema is their mistake (→ exit 2).
    if (request.reportSchema !== null) {
      try {
        assertValidSchema(request.reportSchema);
      } catch (err) {
        throw new DelegateError(`invalid report schema: ${errorMessage(err)}`);
      }
    }
    const cwd = path.resolve(request.cwd);
    let isDir = false;
    try {
      isDir = fs.statSync(cwd).isDirectory();
    } catch {
      isDir = false;
    }
    // Client-supplied identity for remote-daemon (#318): when cwd is absent on
    // this host, we still accept the task if the client shipped a fetch URL.
    const clientFetchUrl =
      typeof request.repoFetchUrl === "string" && request.repoFetchUrl.trim() !== ""
        ? request.repoFetchUrl.trim()
        : null;
    const clientRepoKey =
      typeof request.repoKey === "string" && request.repoKey.trim() !== ""
        ? request.repoKey.trim()
        : null;
    const clientBaseSha =
      typeof request.baseSha === "string" && request.baseSha.trim() !== ""
        ? request.baseSha.trim()
        : null;

    if (!isDir && clientFetchUrl === null) {
      throw new DelegateError(
        `cwd is not a directory: ${cwd} ` +
          `(and no repo_fetch_url was provided for remote-daemon mirror execution)`,
      );
    }
    // --cwd requires a real directory on this host (workspace-bound).
    if (!request.useWorktree && !isDir) {
      throw new DelegateError(`cwd is not a directory: ${cwd}`);
    }

    // Resolve repo root early so routing can decide local vs remote before any
    // worktree is cut (#315). Capability match + no-origin pin checks happen
    // before insert; remote-routed tasks never create a local worktree.
    let repo = cwd;
    if (isDir && request.useWorktree) {
      const root = repoRoot(cwd);
      if (root === null) {
        throw new DelegateError(
          `not a git repository: ${cwd} — pass --cwd to delegate outside a worktree`,
        );
      }
      repo = root;
    }
    // Identity (#318 review BLOCKER-2): when the client declares a repo key /
    // fetch URL, that declaration wins for storage and fast-path matching.
    // Path-only resolve is authoritative only when the client sent no identity
    // (same-host CLI). Never discard a client key and then compare the path
    // key to itself — that silently executed the wrong repo.
    const pathIdentity = isDir ? resolveRepoIdentity(repo) : null;
    const clientFetchStripped =
      clientFetchUrl !== null ? stripFetchUrlCredentials(clientFetchUrl) : null;
    const clientDeclaredKey =
      clientRepoKey ??
      (clientFetchStripped !== null
        ? normalizeRepoKey(clientFetchStripped)
        : null);
    // When the client declares identity, never silently adopt the path's
    // fetch URL if the keys disagree — that rewrote repo-a → repo-b.
    const pathKeyMatchesClient =
      clientDeclaredKey === null ||
      pathIdentity === null ||
      pathIdentity.key === null ||
      pathIdentity.key === clientDeclaredKey;
    const identityEarly =
      !isDir || pathIdentity === null
        ? {
            localPath: repo,
            key: clientDeclaredKey,
            fetchUrl: clientFetchStripped,
          }
        : clientRepoKey !== null || clientFetchUrl !== null
          ? {
              localPath: repo,
              key: clientDeclaredKey ?? pathIdentity.key,
              fetchUrl:
                clientFetchStripped ??
                (pathKeyMatchesClient ? pathIdentity.fetchUrl : null),
            }
          : pathIdentity;
    // Hard pin on a no-origin repo (#315): remote cannot fetch without origin.
    if (request.runner !== null && identityEarly.fetchUrl === null) {
      throw new DelegateError(
        `--runner requires a git remote (origin); this repo has no origin so a ` +
          `remote runner cannot fetch it. Remove --runner to run locally, or ` +
          `add an origin remote first.`,
      );
    }

    const fleet = this.listExecutorCapabilities();
    const affinity = request.runner;
    // Fail-once-then-avoid: exclude runners that already failed git-auth on
    // this repo_key (#317). Match against the eligible pool only.
    const { eligible, excluded } = partitionFleetForRepo(
      fleet,
      identityEarly.key,
    );
    // Launch-template free-form vendors (#195) always run in-process when
    // unpinned: the template argv is the capability, not a PATH bin. Pinned
    // templates still need a capable runner advertisement.
    let decision = decideDispatch(
      matchExecutors(eligible, resolved.vendor, affinity),
      fleet,
      resolved.vendor,
      affinity,
      excluded,
      this.binProblems,
    );
    if (
      decision.kind === "fail" &&
      resolved.launchTemplate &&
      (affinity === null || affinity === "")
    ) {
      decision = { kind: "local" };
    }
    // --cwd is workspace-bound: never re-route to a remote executor (#315 F3).
    if (!request.useWorktree && (decision.kind === "runner" || decision.kind === "wait")) {
      const localCapable = matchExecutors(eligible, resolved.vendor, null).capable.some(
        (e) => e.isLocal,
      );
      if (localCapable || resolved.launchTemplate) {
        decision = { kind: "local" };
      } else {
        throw new DelegateError(
          `--cwd requires a local executor for vendor "${resolved.vendor}"; ` +
            `no local capability is available (known executors: ${fleet
              .map((e) => `${e.name}=[${e.vendors.join(", ") || "(none)"}]`)
              .join("; ") || "(none)"})`,
        );
      }
    }
    if (decision.kind === "fail") {
      throw new DelegateError(decision.diagnosis);
    }
    // Automatic remote path without origin cannot be fetched by a runner (#315 F4).
    if (
      (decision.kind === "runner" || decision.kind === "wait") &&
      identityEarly.fetchUrl === null
    ) {
      throw new DelegateError(
        `remote routing requires a git remote (origin); this repo has no origin so a ` +
          `remote executor cannot fetch it. Run with a vendor available on this host, ` +
          `or add an origin remote first.`,
      );
    }
    // Remote path: hard pin, preferred online runner, or capable-but-offline wait.
    // Local path only when dispatch selected the in-process executor.
    const isRemote = decision.kind === "runner" || decision.kind === "wait";
    // Durable placement intent (#315 G1/G2): set once here; dispatchClaim never
    // re-derives a different side (remote never flips to local, local never remote).
    const placement: "local" | "remote" = isRemote ? "remote" : "local";

    // Fast path for local placement: path exists on this host AND is the same
    // repo the client asked for. Expected key is the *client-declared* key
    // when present (not the path-resolved key — that was a tautology).
    // Mismatch → mirror path when fetch URL is set; no fetch URL → fail below.
    const expectedKeyForFastPath =
      clientDeclaredKey ?? identityEarly.key;
    const fastPathLocal =
      placement === "local" &&
      request.useWorktree &&
      isDir &&
      this.localPathMatchesRepo(repo, expectedKeyForFastPath);

    let workingDir = isDir ? cwd : repo;
    let worktreePath: string | null = null;
    let branch: string | null = null;
    let baseSha: string | null = null;
    /** Local placement with deferred mirror workspace (#318). */
    const deferLocalMirror =
      placement === "local" && request.useWorktree && !fastPathLocal;

    // The branch name embeds the id, so the id is allocated before the row.
    const id = nextTaskId(this.db);

    if (request.useWorktree) {
      if (isRemote || deferLocalMirror) {
        // Resolve base SHA now so claim/lease can hand a fixed commit;
        // worktree + branch are created on the executor host at claim.
        // Prefer client-supplied base_sha; only trust the local path's HEAD
        // when that path is the same repo (fast-path key match). Wrong-repo
        // at the path would otherwise pin the wrong commit (#318 BLOCKER-2).
        workingDir = repo;
        if (clientBaseSha !== null) {
          baseSha = clientBaseSha;
        } else if (
          isDir &&
          this.localPathMatchesRepo(repo, expectedKeyForFastPath)
        ) {
          try {
            baseSha = execFileSync(
              "git",
              ["-C", repo, "rev-parse", request.baseRef ?? "HEAD"],
              { encoding: "utf8" },
            ).trim();
          } catch (err) {
            throw new DelegateError(`failed to resolve base ref: ${errorMessage(err)}`);
          }
        } else {
          throw new DelegateError(
            `base_sha is required when the repo path is not available on this host ` +
              `(or does not match the declared repo; cwd ${cwd}); the client must ` +
              `resolve HEAD and send base_sha`,
          );
        }
        if (deferLocalMirror && identityEarly.fetchUrl === null) {
          throw new DelegateError(
            `local path is not usable on this host and no origin fetch URL is recorded ` +
              `for ${repo}; cannot execute via managed mirror. Ensure the path exists ` +
              `and matches the repo, or provide repo_fetch_url.`,
          );
        }
      } else {
        let info;
        try {
          info = createWorktree({
            repoRoot: repo,
            worktreesDir: this.paths.worktrees,
            taskId: id,
            name: request.name,
            baseRef: request.baseRef,
          });
        } catch (err) {
          throw new DelegateError(`failed to create worktree: ${errorMessage(err)}`);
        }
        workingDir = info.path;
        worktreePath = info.path;
        branch = info.branch;
        baseSha = info.baseSha;
      }
    }

    // Classification + work-domain type (#151 / #161): hot-read project files
    // at the resolved repo when present. When the path is absent (remote-daemon
    // mirror path), accept defaults / client values without project validation.
    let taskType: string;
    let size: string | null = request.size;
    let difficulty: string | null = request.difficulty;
    try {
      if (isDir) {
        const taskTypes = readProjectTaskTypes(repo);
        taskType =
          request.type === null || request.type === undefined || request.type === ""
            ? FALLBACK_TASK_TYPE
            : request.type;
        if (!isValidTaskType(taskType, taskTypes)) {
          throw new DelegateError(
            `unknown task type: ${taskType} (expected ${formatValidTaskTypes(taskTypes)})`,
          );
        }
        const classification = readProjectClassification(repo);
        if (size !== null && size !== "") {
          if (!isValidSize(size, classification)) {
            throw new DelegateError(
              `invalid size: ${size} (expected ${formatValidSizes(classification)})`,
            );
          }
        } else {
          size = null;
        }
        if (difficulty !== null && difficulty !== "") {
          if (!isValidDifficulty(difficulty, classification)) {
            throw new DelegateError(
              `invalid difficulty: ${difficulty} (expected ${formatValidDifficulties(classification)})`,
            );
          }
        } else {
          difficulty = null;
        }
      } else {
        taskType =
          request.type === null || request.type === undefined || request.type === ""
            ? FALLBACK_TASK_TYPE
            : request.type;
        if (size === "") size = null;
        if (difficulty === "") difficulty = null;
      }
    } catch (err) {
      if (worktreePath !== null) {
        try {
          removeWorktree(repo, worktreePath);
        } catch {
          /* best-effort */
        }
      }
      if (err instanceof DelegateError) throw err;
      // Malformed taskTypes / classification (or other named config error).
      throw new DelegateError(`invalid project config: ${errorMessage(err)}`);
    }

    // Task context rides the workspace, not the prompt (spec §7). Roll the
    // worktree back if either materialization or durable persistence fails.
    try {
      if (!isRemote && !deferLocalMirror) {
        materializeContext(workingDir, request.prompt, request.contexts);
      }
      // Every task keeps its own snapshot so fix can restore it after cleanup.
      // Worktree tasks write one even when empty: a missing snapshot is how
      // fix recognizes a pre-snapshot task whose inputs live in the checkout.
      if (request.contexts.length > 0 || isRemote || deferLocalMirror || worktreePath !== null) {
        this.writeRunnerMeta(id, {
          contexts: request.contexts,
          base_ref: request.baseRef,
          local_mirror: null,
        });
      }
    } catch (err) {
      if (worktreePath !== null) {
        try {
          removeWorktree(repo, worktreePath);
        } catch {
          /* best-effort rollback; the context error is the one that matters */
        }
      }
      throw new DelegateError(`failed to materialize task context: ${errorMessage(err)}`);
    }

    // Repo identity (#313): key + exact fetch URL from origin; local path is
    // always `repo`. Reuse the early resolve so key/url match the pin check.
    const identity = identityEarly;

    const row = insertTask(this.db, {
      id,
      name: request.name,
      vendor: resolved.vendor,
      model: resolved.model,
      effort: resolved.effort,
      model_source: resolved.model_source,
      effort_source: resolved.effort_source,
      profile: resolved.profile,
      // Hard affinity pin only; unpinned tasks leave runner null until claim.
      runner: request.runner,
      repo,
      repo_key: identity.key,
      repo_fetch_url: identity.fetchUrl,
      cwd: workingDir,
      prompt: request.prompt,
      orchestrator_session_id: orchSessionId,
      orch_harness: orchSnapshot?.harness ?? null,
      orch_model: orchSnapshot?.model ?? null,
      orch_effort: orchSnapshot?.effort ?? null,
      worktree: worktreePath,
      branch,
      base_sha: baseSha,
      sandbox: resolved.sandbox,
      network: resolved.network,
      answer_timeout_ms: request.answerTimeoutMs,
      report_schema:
        request.reportSchema !== null ? JSON.stringify(request.reportSchema) : null,
      size,
      difficulty,
      type: taskType,
      placement,
    });

    if (request.dryRun === true) {
      this.dryRunTaskIds.add(id);
    }

    // #312 / #315: single claim handoff — capability-matched routing.
    this.dispatchClaim(row);
    return getTask(this.db, row.id) ?? row;
  }

  /**
   * `parley fix <task> "<brief>"` (#152 / #158): create a new attempt row linked
   * to `parent`, inherit classification/posture/workspace/profile/vendor fields,
   * and either resume the parent's vendor session (`resume.enabled`, default
   * on) or start a fresh session (still chain-linked). Returns the new row
   * after verifying workspace group liveness (ADR-0008).
   *
   * Resume path is gated by `retry.max` (project, default 1 — count of
   * `resumed=true` in the chain) and a reattempt window (`retry.window` default
   * 30m, `vendors.<id>.retryWindow` override). `--fresh` or a recreated
   * worktree skips both gates, uses a blank session, and receives
   * daemon-composed context. Resume requires the original workspace (#407).
   *
   * Launch-template profiles never resume (#195 / ADR-0015): reattempts always
   * use fresh composition (same as `--fresh`), documented on the CLI surface.
   *
   * The work-domain `type` (#151) is inherited alongside size/difficulty.
   */
  async fix(request: FixRequest): Promise<TaskRow & { resume_skipped_reason?: ResumeSkippedReason }> {
    const parent = resolveTask(this.db, request.parentRef);
    if (!parent) {
      throw new DelegateError(`no such task: ${request.parentRef}`);
    }
    if (!isTerminalState(parent.state)) {
      throw new DelegateError(
        `task ${parent.id} is ${parent.state}; fix requires a terminal attempt (completed|failed|cancelled)`,
      );
    }
    // ADR-0017 / #242: lineage stays at the run level. A task-level fix chain
    // inside a run would half-apply fan-out siblings across runs — refuse.
    // Repair a failed/dead run with `parley run fork`, not `parley fix`.
    if (parent.run_id !== null && parent.run_id !== "") {
      throw new DelegateError(
        `task ${parent.id} belongs to run ${parent.run_id}; parley fix inside a ` +
          `run is refused. Fork the run with parley run fork instead.`,
      );
    }
    if (typeof request.prompt !== "string" || request.prompt.trim() === "") {
      throw new DelegateError("prompt is required");
    }
    const vendor = parent.vendor;
    if (vendor === null || vendor === "") {
      throw new DelegateError(`task ${parent.id} has no vendor; cannot fix`);
    }
    const parentIsTemplate = this.profileUsesLaunchTemplate(parent.profile);
    const adapter = this.adapters.get(vendor);
    if (!adapter && !parentIsTemplate) {
      const retired = retiredVendorMessage(vendor);
      if (retired !== null) throw new DelegateError(retired);
      const known = [...this.adapters.keys()].join(", ");
      throw new DelegateError(`unknown vendor: ${vendor} (known: ${known})`);
    }

    // Allowlist only for adapter-composed paths (#185). Template parents keep
    // the declared combo as-is (#195).
    const fixConfig = this.readParleyConfig();
    let allowedModel = parent.model;
    let allowedEffort = parent.effort;
    let modelSource = parent.model_source;
    let effortSource = parent.effort_source;
    if (!parentIsTemplate) {
      const allowed = this.resolveModelAllowlist(
        vendor,
        fixConfig,
        parent.model,
        parent.effort,
      );
      allowedModel = allowed.model;
      allowedEffort = allowed.effort;
      modelSource = allowed.model === null ? null : "resolved";
      effortSource = allowed.effort === null ? null : "resolved";
    } else {
      // Preserve declared provenance on the reattempt row.
      if (allowedModel !== null && modelSource !== "declared") {
        modelSource = "declared";
      }
      if (allowedEffort !== null && effortSource !== "declared") {
        effortSource = "declared";
      }
    }

    const fresh = request.fresh === true || parentIsTemplate;
    // Resume when project config allows *and* the parent captured a session,
    // unless the caller forced `--fresh` or the parent is a template profile
    // (#195 — templates never compose resume). Off (or missing session) still
    // creates a linked attempt with a blank session — lineage is independent.
    const resumeWanted = !fresh && readResumeEnabled(parent.repo ?? parent.cwd);
    let canResume = false;

    const id = nextTaskId(this.db);
    const parentMeta = this.readRunnerMeta(parent.id, id);
    // Validate / recreate the inherited workspace before materializing context
    // (#180). Never let mkdir-on-materialize revive a cleaned worktree path as
    // an empty non-git directory.
    let workingDir = "";
    let worktreePath: string | null = null;
    let branch: string | null = null;
    let baseSha: string | null = null;
    let recreatedWorktree = false;
    let releaseWorkspace: (() => void) | undefined;
    try {
      const resolved = this.resolveFixWorkspace(parent, id);
      workingDir = resolved.workingDir;
      worktreePath = resolved.worktree;
      branch = resolved.branch;
      baseSha = resolved.baseSha;
      recreatedWorktree = resolved.recreated;
      releaseWorkspace = this.reserveAttemptChain(id, parent.id);
      await this.assertAttemptChainGroupsEmpty(parent.id);
      if (this.shuttingDown || !this.db.isOpen) throw new DelegateError("daemon is shutting down");
      // Vendor sessions may stay bound to their original directory (#407).
      // Recreated workspaces use the same blank-session path as --fresh.
      canResume = resumeWanted && parent.session_id !== null && !recreatedWorktree;

      if (canResume) {
        // Budget is always enforced at enqueue (no phantom attempt row).
        this.assertResumeBudget(parent);
        // Reattempt-window freshness: if we would start immediately, validate
        // now so the CLI still gets exit 8 without creating a row. If we would
        // queue under a concurrency cap, defer to dequeue so wait time cannot
        // itself cause a stale-session resume (#171).
        const peek: TaskRow = {
          ...parent,
          id: "__peek__",
          vendor,
          profile: parent.profile,
          state: "pending",
          runner: parent.runner,
        };
        if (this.canAdmit(peek)) {
          this.assertResumeWindow(parent, vendor);
        }
      }

      if (
        this.inheritedPlacement(parent) !== "remote" &&
        worktreePath !== null && !recreatedWorktree &&
        !fs.existsSync(this.runnerMetaPath(parent.id))
      ) {
        // Old worktree tasks kept their only copy in the checkout. A --cwd
        // directory may hold another task's inputs, so never adopt it here.
        parentMeta.contexts = snapshotWorkspaceContext(workingDir);
      }

      const brief = canResume
        ? request.prompt
        : composeFreshFixBody(collectAttemptChain(listTasks(this.db), parent.id), request.prompt);
      // Runner workspaces live on the executor host, possibly absent here.
      if (this.inheritedPlacement(parent) !== "remote") {
        materializeContext(workingDir, brief, parentMeta.contexts);
      }
      const fixMeta: RunnerMeta = {
        contexts: parentMeta.contexts,
        base_ref: parentMeta.base_ref,
        local_mirror: parentMeta.local_mirror ? {
          repo_local: parentMeta.local_mirror.repo_local,
          source: parentMeta.local_mirror.source,
          // A reused checkout performs no preflight. Keep pre-#409 behavior:
          // fixes neither publish on completion nor delete the parent's ref.
          push_to_origin: false,
          preflight_pushed: false,
        } : null,
      };
      if (
        fixMeta.contexts.length > 0 || fixMeta.local_mirror !== null ||
        this.inheritedPlacement(parent) === "remote" || worktreePath !== null
      ) {
        this.writeRunnerMeta(id, fixMeta);
      }
    } catch (err) {
      releaseWorkspace?.();
      if (recreatedWorktree && worktreePath !== null && parent.repo !== null) {
        try {
          removeWorktree(parentMeta.local_mirror?.repo_local ?? parent.repo, worktreePath);
        } catch {
          /* best-effort rollback */
        }
      }
      if (err instanceof DelegateError) throw err;
      throw new DelegateError(`failed to materialize task context: ${errorMessage(err)}`);
    }

    const releaseSpawnWorkspace = this.trackSpawnWorkspace(id, releaseWorkspace!);
    let handedOff = false;
    try {
      // Fix binds its orchestrator session at spawn (#162 / #372): explicit →
      // ancestry → parent registered session → workspace fallback. Parent
      // inheritance only when the parent's session is still registered.
      const workspaceRoot =
        request.workspaceRoot ?? parent.repo ?? path.resolve(workingDir);
      const { snapshot, freeformId } = this.bindOrchestrator({
        explicitSessionId: request.orchestratorSessionId ?? null,
        ancestryChain: request.ancestryChain ?? [],
        workspaceRoot,
        evalProjectRoot: parent.repo ?? workingDir,
        parentSessionId: parent.orchestrator_session_id,
      });
      const orchSessionId = snapshot?.session_id ?? freeformId;

      const row = insertTask(this.db, {
        id,
        name: parent.name,
        vendor,
        model: allowedModel,
        effort: allowedEffort,
        model_source: modelSource,
        effort_source: effortSource,
        profile: parent.profile,
        runner: parent.runner,
        repo: parent.repo,
        // Inherit identity from the parent attempt (#313).
        repo_key: parent.repo_key,
        repo_fetch_url: parent.repo_fetch_url,
        cwd: workingDir,
        prompt: request.prompt,
        orchestrator_session_id: orchSessionId,
        orch_harness: snapshot?.harness ?? null,
        orch_model: snapshot?.model ?? null,
        orch_effort: snapshot?.effort ?? null,
        worktree: worktreePath,
        branch,
        base_sha: baseSha,
        sandbox: parent.sandbox,
        network: parent.network === 1,
        answer_timeout_ms: parent.answer_timeout_ms,
        report_schema: parent.report_schema,
        size: parent.size,
        difficulty: parent.difficulty,
        type: parent.type,
        parent_task_id: parent.id,
        attempt: parent.attempt + 1,
        resumed: canResume,
        // Seed so buildSpec/resume see the parent's vendor session immediately.
        session_id: canResume ? parent.session_id : null,
        // Fix inherits parent placement so reattempts never flip local↔remote (#315).
        placement: this.inheritedPlacement(parent),
      });

      // Stable code on the wire (agents branch on it); prose goes to diag.log.
      const resumeSkippedReason: ResumeSkippedReason | null =
        resumeWanted && parent.session_id !== null && recreatedWorktree
          ? "workspace_recreated"
          : null;
      if (resumeSkippedReason !== null) {
        this.appendTaskDiag(
          row.id,
          `resume skipped (${resumeSkippedReason}): parent workspace was recreated at a new path; running fresh`,
        );
      }

      // #312: same claim handoff as delegate (remote parents stay remote).
      this.dispatchClaim(row);
      handedOff = this.admitted.has(id);
      return {
        ...(getTask(this.db, row.id) ?? row),
        ...(resumeSkippedReason !== null ? { resume_skipped_reason: resumeSkippedReason } : {}),
      };
    } finally {
      // Queued / remote fixes reserve again when admitted locally. Immediate
      // admissions keep this reservation through prepare and pgid persistence.
      if (!handedOff) releaseSpawnWorkspace();
    }
  }

  /** Acquire before yielding; a contender cannot pass a check before pgid persistence. */
  private reserveAttemptChain(taskId: string, chainMemberId = taskId): () => void {
    const chain = collectAttemptChain(listTasks(this.db), chainMemberId);
    const key = chain[0]?.id ?? chainMemberId;
    const owner = this.attemptChainReservations.get(key);
    if (owner) {
      throw new WorkspaceReuseError(`workspace reuse blocked by task ${owner.taskId}: vendor spawn is in progress`);
    }
    const reservation = { taskId };
    this.attemptChainReservations.set(key, reservation);
    return () => {
      if (this.attemptChainReservations.get(key) === reservation) this.attemptChainReservations.delete(key);
    };
  }

  private trackSpawnWorkspace(taskId: string, release: () => void): () => void {
    const releaseTracked = () => {
      release();
      if (this.spawnWorkspaceReservations.get(taskId) === releaseTracked) {
        this.spawnWorkspaceReservations.delete(taskId);
      }
    };
    this.spawnWorkspaceReservations.set(taskId, releaseTracked);
    return releaseTracked;
  }

  /** State is not evidence of exit: earlier attempts in this chain can still be live. */
  private async assertAttemptChainGroupsEmpty(chainMemberId: string, taskId?: string): Promise<void> {
    for (const earlier of collectAttemptChain(listTasks(this.db), chainMemberId)) {
      if (earlier.id === taskId || earlier.process_group_id === null) continue;
      if ((await liveGroupPids(earlier.process_group_id))?.length !== 0) {
        throw new WorkspaceReuseError(
          `workspace reuse blocked by task ${earlier.id}: process group ${earlier.process_group_id} still has live members`,
        );
      }
      this.forgetGroup(earlier.id, earlier.process_group_id);
    }
  }

  /**
   * Enforce resume budget (`retry.max`) and reattempt window for a would-be
   * resumed fix (#158). Window expiry does not consume budget (no row is
   * written when this throws). Hot-reads project + vendor config.
   */
  private assertResumeAllowed(parent: TaskRow, vendor: string): void {
    this.assertResumeBudget(parent);
    this.assertResumeWindow(parent, vendor);
  }

  /** Enforce `retry.max` budget for a would-be resumed fix (#158 / #171). */
  private assertResumeBudget(parent: TaskRow): void {
    const projectRoot = parent.repo ?? parent.cwd;
    const max = readRetryMax(projectRoot, DEFAULT_RETRY_MAX);
    const resumedCount = countResumedAttempts(listTasks(this.db), parent.id);
    if (resumedCount >= max) {
      throw new DelegateError(
        retryLimitMessage(resumedCount, max),
        CODE_RETRY_LIMIT_EXCEEDED,
      );
    }
  }

  /**
   * Enforce reattempt-window freshness for a would-be resumed fix (#158 / #171).
   * Called at dequeue/start so time spent `queued` cannot make a resume stale
   * without a clear window-expired error.
   */
  private assertResumeWindow(parent: TaskRow, vendor: string): void {
    const projectRoot = parent.repo ?? parent.cwd;
    const windowMs = this.resolveRetryWindowMs(projectRoot, vendor);
    const ageMs = parentTerminalAgeMs(parent);
    if (ageMs > windowMs) {
      throw new DelegateError(
        reattemptWindowMessage(ageMs, windowMs),
        CODE_REATTEMPT_WINDOW_EXPIRED,
      );
    }
  }

  /**
   * Effective reattempt window: `vendors.<id>.retryWindow` (daemon home, hot)
   * overrides project `retry.window` (default 30m).
   */
  private resolveRetryWindowMs(projectRoot: string | null, vendor: string): number {
    const projectMs = readRetryWindowMs(
      projectRoot,
      parseDuration,
      DEFAULT_RETRY_WINDOW_MS,
    );
    let config: ParleyConfig;
    try {
      config = this.readParleyConfig();
    } catch {
      return projectMs;
    }
    const override = config.vendors?.[vendor]?.retryWindow;
    if (override === undefined) return projectMs;
    if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
      return Math.round(override);
    }
    if (typeof override === "string") {
      const ms = parseDuration(override);
      if (ms !== null && ms >= 0) return ms;
    }
    return projectMs;
  }

  /**
   * Remove a task's worktree (keeping its branch — parley never merges). Refuses
   * tasks that are not in a terminal state. Without `force`, also refuses when
   * another non-terminal task shares the worktree path (e.g. a linked fix
   * reattempt) or the tree has uncommitted/untracked changes (#336). A `--cwd`
   * task (no worktree) is a no-op. Throws `DelegateError` (→ exit 2) on refusal
   * or an unknown ref.
   */
  clean(
    ref: string,
    opts: { force?: boolean } = {},
  ): { task_id: string; worktree: string | null; removed: boolean } {
    const force = opts.force === true;
    const task = resolveTask(this.db, ref);
    if (!task) throw new DelegateError(`no such task: ${ref}`);
    if (!isTerminalState(task.state)) {
      throw new DelegateError(
        `task ${task.id} is ${task.state}; refusing to clean a task that is still running`,
      );
    }
    if (task.worktree === null) return { task_id: task.id, worktree: null, removed: false };
    if (!force) {
      const block = this.worktreeCleanBlockReason(task);
      if (block !== null) {
        throw new DelegateError(block);
      }
    }
    try {
      this.removeTaskWorktree(task, { force });
    } catch (err) {
      throw new DelegateError(`failed to remove worktree: ${errorMessage(err)}`);
    }
    return { task_id: task.id, worktree: task.worktree, removed: true };
  }

  /**
   * Sweep worktrees for every terminal-state task; running tasks are skipped.
   * Without `force`, worktrees shared by a live task or with uncommitted
   * changes are skipped (reported, not failed) so a bulk sweep never destroys
   * in-use or dirty trees (#336). Removal failures are reported and retried
   * next sweep.
   */
  cleanAllTerminal(opts: { force?: boolean } = {}): {
    cleaned: { task_id: string; worktree: string }[];
    skipped: { task_id: string; worktree: string; reason: string }[];
    failed: { task_id: string; worktree: string; error: string }[];
  } {
    const force = opts.force === true;
    const cleaned: { task_id: string; worktree: string }[] = [];
    const skipped: { task_id: string; worktree: string; reason: string }[] = [];
    const failed: { task_id: string; worktree: string; error: string }[] = [];
    for (const task of listTasks(this.db)) {
      if (!isTerminalState(task.state) || task.worktree === null) continue;
      if (!force) {
        const block = this.worktreeCleanBlockReason(task);
        if (block !== null) {
          skipped.push({ task_id: task.id, worktree: task.worktree, reason: block });
          continue;
        }
      }
      try {
        this.removeTaskWorktree(task, { force });
        cleaned.push({ task_id: task.id, worktree: task.worktree });
      } catch (err) {
        failed.push({ task_id: task.id, worktree: task.worktree, error: errorMessage(err) });
      }
    }
    return { cleaned, skipped, failed };
  }

  /**
   * Why cleaning `task`'s worktree should be refused/skipped without `--force`
   * (#336). Null when the worktree is safe to remove: no other non-terminal
   * task shares the path, and the tree has neither uncommitted/untracked files
   * nor child-authored ignored artifacts (#401 — a review-only draft under a
   * gitignored `out/` is the child's work, not an empty tree). HEAD divergence
   * from `base_sha` is not a block — commits live on the kept branch.
   * Live-sharer check runs first so the refusal names the blocking task id.
   * Auto-remove still uses the broader {@link worktreeModification}.
   */
  private worktreeCleanBlockReason(task: TaskRow): string | null {
    if (task.worktree === null) return null;
    const live = this.findLiveWorktreeSharer(task.worktree, task.id);
    if (live !== null) {
      return (
        `worktree is in use by non-terminal task ${live.id} (${live.state}); ` +
        `refusing to clean (pass --force to override)`
      );
    }
    if (!fs.existsSync(task.worktree)) return null;
    const dirt = worktreeDirt(task.worktree);
    if (!dirt.dirty) return null;
    if (dirt.reason === "ignored-artifacts") {
      return (
        `worktree holds gitignored files the child wrote ` +
        `(${formatArtifactList(dirt.ignoredPaths)}); ` +
        `refusing to clean (pass --force to override)`
      );
    }
    return (
      `worktree has uncommitted or untracked changes; ` +
      `refusing to clean (pass --force to override)`
    );
  }

  /**
   * First non-terminal task (other than `excludeTaskId`) whose `worktree`
   * resolves to the same path — the live linked reattempt case for #336.
   */
  private findLiveWorktreeSharer(
    worktreePath: string,
    excludeTaskId: string,
  ): TaskRow | null {
    const target = path.resolve(worktreePath);
    for (const other of listTasks(this.db)) {
      if (other.id === excludeTaskId) continue;
      if (isTerminalState(other.state)) continue;
      if (other.worktree === null) continue;
      if (path.resolve(other.worktree) === target) return other;
    }
    return null;
  }

  /**
   * Retention sweep (#153 / #244): purge terminal tasks older than
   * `retention.days` (daemon config, default 30), decay run deliverables and
   * stamp run rows purged, and delete scratch subtrees. Never git branches,
   * never non-terminal tasks/runs. Effect-first: worktree/scratch failures
   * leave the row so a later sweep can retry; other items continue.
   *
   * When `dryRun` is true, lists expired tasks/runs and estimated bytes
   * without deleting anything.
   */
  gc(opts: { dryRun?: boolean } = {}): GcResult {
    const dryRun = opts.dryRun === true;
    let days = DEFAULT_RETENTION_DAYS;
    try {
      days = retentionDays(readConfig(this.paths.config));
    } catch {
      /* corrupt config → shipped default */
    }
    const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const expired = listExpiredTasks(this.db, cutoffIso);

    const tasks: GcTaskEntry[] = [];
    const failed: GcFailure[] = [];
    let freed = 0;

    for (const task of expired) {
      // Run-owned tasks under a live/blocked run wait — a gate may hold the
      // run open past the window; purging under it would be data loss (#244).
      const gate = runOwnedExpiryGate(this.db, task);
      if (gate.skip) continue;

      const logDir = taskLogDir(this.paths, task.id);
      const logBytes = directoryBytes(logDir);
      const wtBytes = task.worktree !== null ? directoryBytes(task.worktree) : 0;
      const bytes = logBytes + wtBytes;
      const entry: GcTaskEntry = {
        task_id: task.id,
        state: task.state,
        completed_at: task.completed_at,
        bytes,
        worktree: task.worktree,
      };

      if (dryRun) {
        tasks.push(entry);
        freed += bytes;
        continue;
      }

      // Deliverable decay on the producing task's clock: retain declared
      // run outputs; purge every other payload (#244 / ADR-0016).
      if (task.run_id !== null && gate.run !== undefined) {
        const declared = resolveDeclaredOutputKeysForRun(this.db, gate.run);
        decayTaskDeliverables(this.db, task.id, declared);
      }

      // Worktree first: if removal fails, keep the row so the next sweep retries
      // and the branch association is not orphaned mid-flight.
      if (task.worktree !== null) {
        // Expiry purges whatever the worktree holds — a configured deadline is
        // not an accident (#401). Naming the artifacts that go with it is the
        // only trace left once the row and logs are deleted, so ask for them
        // directly: a worktree that is *also* uncommitted-dirty still had
        // gitignored drafts in it.
        let artifacts: string[] = [];
        try {
          if (fs.existsSync(task.worktree)) {
            artifacts = childAuthoredIgnoredPaths(task.worktree);
          }
        } catch {
          /* the purge proceeds either way; the trace is best-effort */
        }
        try {
          this.removeTaskWorktree(task);
        } catch (err) {
          failed.push({ task_id: task.id, error: errorMessage(err) });
          continue;
        }
        this.appendHomeDiag(
          `gc: purged worktree ${task.worktree} (task ${task.id}, ` +
            `completed ${task.completed_at ?? "unknown"})` +
            (artifacts.length > 0
              ? ` holding ignored artifacts (${formatArtifactList(artifacts)})`
              : ""),
        );
      }

      try {
        fs.rmSync(logDir, { recursive: true, force: true });
      } catch (err) {
        // Log dir residual is non-fatal; still drop the row so gc converges.
        failed.push({
          task_id: task.id,
          error: `logs: ${errorMessage(err)}`,
        });
      }

      deleteTask(this.db, task.id);
      tasks.push(entry);
      freed += bytes;
    }

    const opencodeDatabases = sweepOpencodeDatabases(
      this.paths.home,
      retainedAttemptRoots(this.db, dryRun ? tasks.map((t) => t.task_id) : []),
      (root, err) => failed.push({
        ...(root === null ? { sweep: "opencode_databases" as const } : { chain_root_id: root }),
        error: `opencode database: ${errorMessage(err)}`,
      }),
      { dryRun },
    );
    freed += opencodeDatabases.reduce((sum, entry) => sum + entry.bytes, 0);

    // Sessions: reap verifiably-dead anchors (#280), then drop rows older than
    // the retention cutoff (#162). Dry-run still only reports tasks (session
    // rows are tiny).
    if (!dryRun) {
      this.reapDeadSessions();
      for (const session of listExpiredSessions(this.db, cutoffIso)) {
        deleteSession(this.db, session.id);
      }
    }

    // Run row decay + scratch subtree deletion + task-less deliverable decay
    // (#244 / #250). Same cutoff; never branches. Effect first on scratch so
    // a failed rm leaves the row and its task-less deliverables.
    const runSweep = sweepRunRetention({
      db: this.db,
      cutoffIso,
      dryRun,
      runsDir: this.paths.runs,
      home: this.paths.home,
      directoryBytes,
    });
    for (const f of runSweep.failed) {
      failed.push({ run_id: f.run_id, error: f.error });
    }
    freed += runSweep.freed_bytes;

    return {
      dry_run: dryRun,
      opencode_databases: opencodeDatabases,
      removed: tasks.length,
      freed_bytes: freed,
      tasks,
      runs: runSweep.runs,
      failed,
    };
  }

  /**
   * Resolve the workspace a fix reattempt should use (#180):
   * - Existing valid parley worktree → reuse as today.
   * - Parley-managed worktree gone (clean / vanished) but branch + base still
   *   recorded → recreate a checkout on that branch for the new attempt.
   * - User `--cwd` missing → fail fast (never mkdir).
   * - Remote-affine parents keep the recorded cwd; the runner owns the tree.
   */
  private resolveFixWorkspace(
    parent: TaskRow,
    fixTaskId: string,
  ): {
    workingDir: string;
    worktree: string | null;
    branch: string | null;
    baseSha: string | null;
    recreated: boolean;
  } {
    // Remote runners materialize on the runner host; do not recreate locally.
    if (this.inheritedPlacement(parent) === "remote") {
      const workingDir = parent.cwd ?? parent.repo ?? process.cwd();
      return {
        workingDir,
        worktree: parent.worktree,
        branch: parent.branch,
        baseSha: parent.base_sha,
        recreated: false,
      };
    }

    // Local worktree-managed tasks always record branch + base_sha + repo.
    // After clean/auto-remove, worktree (and cwd) are null but branch/base remain.
    const wasWorktreeManaged =
      parent.repo !== null && parent.branch !== null && parent.base_sha !== null;

    if (wasWorktreeManaged) {
      const existingPath = parent.worktree ?? parent.cwd;
      if (existingPath !== null && isValidGitCheckout(existingPath)) {
        return {
          workingDir: existingPath,
          worktree: parent.worktree ?? existingPath,
          branch: parent.branch,
          baseSha: parent.base_sha,
          recreated: false,
        };
      }

      const missingHint = existingPath ?? `branch ${parent.branch}`;
      try {
        const info = attachWorktree({
          repoRoot: this.readRunnerMeta(parent.id).local_mirror?.repo_local ?? parent.repo!,
          worktreesDir: this.paths.worktrees,
          taskId: fixTaskId,
          branch: parent.branch!,
        });
        return {
          workingDir: info.path,
          worktree: info.path,
          // Keep the inherited baseline (not the branch tip) so auto-remove
          // and "modified vs base" stay consistent across attempts.
          branch: parent.branch,
          baseSha: parent.base_sha,
          recreated: true,
        };
      } catch (err) {
        throw new DelegateError(
          `workspace missing or not a git checkout (${missingHint}); ` +
            `failed to recreate worktree on branch ${parent.branch}: ${errorMessage(err)}. ` +
            `Run a fresh \`parley delegate\` instead.`,
        );
      }
    }

    // User-supplied `--cwd` (never worktree-managed): directory must already exist.
    const workingDir = parent.cwd;
    if (workingDir === null || workingDir === "") {
      throw new DelegateError(
        `task ${parent.id} has no workspace directory; run a fresh \`parley delegate\``,
      );
    }
    let isDir = false;
    try {
      isDir = fs.statSync(workingDir).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      throw new DelegateError(
        `workspace directory is missing: ${workingDir} ` +
          `(task ${parent.id} used --cwd); restore the directory or run a fresh \`parley delegate\``,
      );
    }
    return {
      workingDir,
      worktree: null,
      branch: parent.branch,
      baseSha: parent.base_sha,
      recreated: false,
    };
  }

  /**
   * Remove a task's worktree from disk and clear its `worktree` + `cwd` columns
   * (the branch is always kept). Clearing `cwd` distinguishes a cleaned
   * worktree from a user-supplied `--cwd` for later fix (#180). Throws on git
   * failure — callers choose whether that's fatal (clean), reported (sweep),
   * or best-effort (auto-remove). `force` is threaded to `git worktree remove`
   * (default true for auto-remove/gc; clean passes the operator's intent).
   */
  private removeTaskWorktree(task: TaskRow, opts: { force?: boolean } = {}): void {
    if (task.worktree === null) return;
    // Mirror-executed tasks record the client-declared path in `task.repo`
    // (often absent on this host). The worktree belongs to the bare mirror —
    // prefer `local_mirror.repo_local` from runner-meta so clean/gc can reclaim
    // it (#318 HIGH-A).
    const mirrorRepo = this.readRunnerMeta(task.id).local_mirror?.repo_local;
    const repoRoot =
      typeof mirrorRepo === "string" && mirrorRepo !== ""
        ? mirrorRepo
        : task.repo;
    if (repoRoot === null || repoRoot === "") {
      // Worktree tasks always record their source repo; a null here is a
      // corrupt row, and silently nulling the worktree would orphan the dir.
      throw new Error(`task ${task.id} has a worktree but no repo recorded`);
    }
    removeWorktree(repoRoot, task.worktree, { force: opts.force !== false });
    // Null both so fix can tell "cleaned worktree" from "user --cwd still set".
    updateTask(this.db, task.id, { worktree: null, cwd: null });
  }

  /**
   * Handle a `submit_report` MCP call for a task. Returns validation errors
   * (bounced to the child as a tool error) or null on acceptance.
   *
   * Acceptance stores the report and settles any parked question but does
   * *not* transition to `completed` (#72): that happens atomically with the
   * final usage when the vendor stream closes (or the post-report fallback
   * fires). The task stays `running` until then so no observer can see
   * `state: completed` with usage still in flight.
   */
  submitReport(taskId: string, payload: unknown): string[] | null {
    const task = getTask(this.db, taskId);
    if (!task) return [`unknown task: ${taskId}`];
    // Settling makes a report final; while live, a validated correction wins.
    if (isSettledState(task.state)) {
      this.logDiscardedReport(taskId, "rejected", payload, `task is ${task.state}`);
      return [`task ${taskId} is already ${task.state}`];
    }
    const schema = resolveReportSchema(task.report_schema);
    const errors = validateReport(payload, schema);
    if (errors.length > 0) {
      this.logDiscardedReport(taskId, "rejected", payload, errors.join("; "));
      return errors;
    }

    // A misbehaving child may report over its own outstanding question —
    // settle the parked call so its timer cannot stall the eventual completion.
    this.settlePending(taskId, { error: `task ${taskId} completed` });
    // Normalize files_changed and attach per-file +/− counts when the checkout
    // is readable (#349). Children still submit path strings; the wire carries
    // ReportFileChange objects when churn is known. Drop this call to neuter.
    const enriched = enrichReportFilesChanged(payload, {
      cwd: task.worktree ?? task.cwd,
      baseSha: task.base_sha,
    });
    // Store the report only. Stay `running` (or return from `awaiting_answer`
    // to `running`) — completion waits for stream close / fallback.
    const wasAwaiting = task.state === "awaiting_answer";
    const reportFields = {
      report: JSON.stringify(enriched as Report),
      question_id: null,
      question: null,
    };
    if (task.report !== null) {
      this.logDiscardedReport(taskId, "superseded", parseJsonColumn<unknown>(task.report));
    }
    if (wasAwaiting) {
      this.taskTransitions.apply(taskId, "running", {
        cause: "submit_report_unawait",
        fields: reportFields,
      });
    } else {
      updateTask(this.db, taskId, reportFields);
    }
    if (task.report === null) this.scheduleReportFallback(taskId);
    return null;
  }

  private logDiscardedReport(taskId: string, disposition: "rejected" | "superseded", payload: unknown, reason?: string): void {
    const summary = payload !== null && typeof payload === "object" && "summary" in payload
      ? payload.summary : null;
    // Diagnostic I/O must not change whether the child's report is accepted —
    // appendTaskDiag swallows its own failures.
    this.appendTaskDiag(taskId, `report ${disposition}: ${JSON.stringify({ summary, reason })}`);
  }

  /**
   * Commit `completed` + `completed_at` + final usage in one update and notify
   * waiters (#72). No-op when the task is already terminal, has no accepted
   * report, or the daemon is shutting down.
   *
   * ADR-0017 / #238: `outcome: blocked` routes as a **failed** task (gave up /
   * unusable work); `partial` is a success. Port-schema reports (no outcome)
   * complete as usual and materialize deliverables when run-owned — and those
   * rows are written *before* the completed transition so drain never sees a
   * settled task without its ports (#264).
   */
  private completeAcceptedReport(
    taskId: string,
    usage?: Record<string, number>,
  ): void {
    if (this.shuttingDown || this.cancelling.has(taskId) || this.reportFallbackStops.has(taskId)) return;
    this.clearReportFallback(taskId);
    this.clearRunnerHeartbeat(taskId);
    this.admitted.delete(taskId);
    const task = getTask(this.db, taskId);
    if (!task || isTerminalState(task.state)) return;
    if (task.report === null) return;

    const report = parseJsonColumn<Record<string, unknown>>(task.report);
    const outcome =
      report !== null && typeof report.outcome === "string" ? report.outcome : null;

    // `outcome: blocked` → failed task (ADR-0017). Still record the report.
    if (outcome === "blocked") {
      const fields: TaskDataPatch = {
        completed_at: new Date().toISOString(),
        question_id: null,
        question: null,
        queued_at: null,
        error: "report outcome: blocked",
      };
      if (usage !== undefined) {
        Object.assign(fields, this.usagePatch(usage));
      }
      this.taskTransitions.apply(taskId, "failed", {
        cause: "fail",
        fields,
      });
      return;
    }

    const fields: TaskDataPatch = {
      completed_at: new Date().toISOString(),
      question_id: null,
      question: null,
      queued_at: null,
    };
    // Prefer the caller's in-memory accumulation (stream-close path); fall
    // back to whatever is already on the row (fallback timer path).
    if (usage !== undefined) {
      Object.assign(fields, this.usagePatch(usage));
    }

    // Run-owned: materialize deliverable rows from the accepted report
    // *before* the completed transition. onSlotFreed drains runs
    // synchronously inside apply(), so advance must never observe a
    // completed task whose deliverables are still absent (#264 / ADR-0017).
    // Best-effort — a bad payload must not undo completion (validation
    // already ran at submit_report); the try/catch lives inside the
    // recorder so a throw still leaves the task completed below.
    if (task.run_id !== null && task.node !== null && report !== null) {
      this.recordRunDeliverables(task, report);
    }

    // Local-mirror path: push the task branch before complete so a push
    // failure can still fail the task (#318). Distant clients fetch from origin.
    // After push (or failed push cleanup), detach the worktree HEAD so the bare
    // mirror stays fetchable for the next task while the directory survives for
    // review (#318 review BLOCKER-1).
    const mirrorMeta = this.readRunnerMeta(taskId).local_mirror;
    if (
      mirrorMeta !== null &&
      mirrorMeta !== undefined &&
      mirrorMeta.push_to_origin &&
      task.branch !== null &&
      task.branch !== "" &&
      task.worktree !== null
    ) {
      try {
        pushTaskBranch(mirrorMeta.repo_local, task.worktree, task.branch);
      } catch (err) {
        if (mirrorMeta.preflight_pushed) {
          deleteRemoteBranchBestEffort(mirrorMeta.repo_local, task.branch);
        }
        detachWorktreeHead(task.worktree);
        this.taskTransitions.apply(taskId, "failed", {
          cause: "fail",
          fields: {
            ...fields,
            error: `branch handoff failed: ${errorMessage(err)}`,
          },
        });
        this.clearRoutingTimeout(taskId);
        return;
      }
    }
    // Always detach after a mirror worktree task reaches terminal success, even
    // when push was skipped — the branch checkout alone blocks the next fetch.
    if (
      mirrorMeta !== null &&
      mirrorMeta !== undefined &&
      task.worktree !== null &&
      task.worktree !== ""
    ) {
      detachWorktreeHead(task.worktree);
    }

    this.taskTransitions.apply(taskId, "completed", {
      cause: "complete",
      fields,
    });
    // Warm-executor stamp for capability-matched routing (#315).
    if (task.runner !== null && task.runner !== "") {
      markRunnerCompleted(this.db, task.runner);
    }
    this.clearRoutingTimeout(taskId);
  }

  /**
   * Insert deliverable rows for a run-owned task from its accepted report
   * payload. Called **before** the completed transition so drain/advance can
   * never observe a settled task without its deliverables (#264 / ADR-0017).
   * Port types (and therefore deliverable kind: inline / file / dir) come
   * from the step's declared `out` ports on the workflow definition
   * (ADR-0016). Falling back to every key as text is the exception path when
   * the definition cannot be resolved — logged, never silent.
   */
  private recordRunDeliverables(
    task: TaskRow,
    report: Readonly<Record<string, unknown>>,
  ): void {
    if (task.run_id === null || task.node === null || task.iteration === null) {
      return;
    }
    try {
      let ports = this.resolveStepOutputPorts(task);
      if (ports === null) {
        console.error(
          `[parley] recordRunDeliverables: could not resolve output ports for ` +
            `run=${task.run_id} node=${task.node}; falling back to inline text kinds`,
        );
        ports = fallbackTextOutputPorts(report, task.report_schema);
      }
      if (Object.keys(ports).length === 0) return;
      const rows = deliverablesFromReport(report, ports, {
        runId: task.run_id,
        node: task.node,
        iteration: task.iteration,
        slot: task.slot,
        taskId: task.id,
        nextId: () => nextDeliverableId(this.db),
      });
      for (const row of rows) {
        insertDeliverable(this.db, row);
      }
    } catch (err) {
      // Best-effort: completion already committed.
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[parley] recordRunDeliverables failed: ${message}`);
    }
  }

  /**
   * Look up the run's workflow definition and return the current step's
   * declared output ports with real {@link PortType}s. Null when the run,
   * definition, or step cannot be resolved.
   */
  private resolveStepOutputPorts(
    task: TaskRow,
  ): Record<string, OutputPortSpec> | null {
    if (task.run_id === null || task.node === null) return null;
    const run = getRun(this.db, task.run_id);
    if (run === undefined) return null;

    const snapshot = loadRunDefinition(this.db, run.id);
    const definition = snapshot?.definition ?? null;
    if (definition === null) return null;

    const node = definition.nodes.find((n) => n.id === task.node);
    if (node === undefined || node.kind !== "step") return null;

    const ports: Record<string, OutputPortSpec> = {};
    for (const [name, port] of Object.entries(node.out)) {
      ports[name] = { type: port.type, bounds: port.bounds };
    }
    return ports;
  }

  /** Arm the post-report fallback so a hung child cannot leave the task running forever. */
  private scheduleReportFallback(taskId: string): void {
    this.clearReportFallback(taskId);
    const timer = setTimeout(() => {
      this.reportFallbackTimers.delete(taskId);
      void this.finishReportFallback(taskId).catch((err: unknown) => {
        this.appendTaskDiag(taskId, `report fallback stop failed: ${errorMessage(err)}`);
      });
    }, reportAcceptedFallbackMs());
    timer.unref();
    this.reportFallbackTimers.set(taskId, timer);
  }

  private async finishReportFallback(taskId: string): Promise<void> {
    if (this.shuttingDown || !this.db.isOpen || this.cancelling.has(taskId)) return;
    const task = getTask(this.db, taskId);
    if (!task || isTerminalState(task.state) || task.report === null) return;
    this.reportFallbackStops.add(taskId);
    try {
      // Reuse cancel/stall's bounded group stop, including survivor diagnostics.
      await this.stopChild(taskId);
    } catch (err) {
      // Still complete: the child's close may already have deferred to this
      // fallback, so bailing out here would leave the task running forever.
      // A surviving group stays persisted and keeps blocking fix.
      this.appendTaskDiag(taskId, `report fallback stop could not be verified: ${errorMessage(err)}`);
    } finally {
      this.reportFallbackStops.delete(taskId);
    }
    if (this.shuttingDown || !this.db.isOpen) return;
    // Trailing usage is persisted by the stream handler even during the stop.
    this.completeAcceptedReport(taskId);
    if (!this.hasLiveChild(taskId) && getTask(this.db, taskId)?.process_group_id === null) {
      this.maybeAutoRemoveWorktree(taskId);
    }
  }

  private clearReportFallback(taskId: string): void {
    const timer = this.reportFallbackTimers.get(taskId);
    if (!timer) return;
    clearTimeout(timer);
    this.reportFallbackTimers.delete(taskId);
  }

  /**
   * Settle and forget a task's parked `ask_orchestrator` call, if any: disarm
   * its answer-timeout and resolve the child's blocked MCP request with
   * `outcome`. Returns true when a call was parked.
   */
  private settlePending(taskId: string, outcome: AskOutcome): boolean {
    const pending = this.pending.get(taskId);
    if (!pending) return false;
    this.pending.delete(taskId);
    clearTimeout(pending.timer);
    pending.resolve(outcome);
    return true;
  }

  /**
   * Handle an `ask_orchestrator` MCP call: record the question, move the task
   * to `awaiting_answer`, wake long-poll waiters, and block until `parley
   * answer` delivers the text (ADR-0003). Returns the answer as the tool
   * result, or an error string (bounced to the child as a tool error).
   *
   * Unanswered at the task's `--answer-timeout` (default 30m), the question
   * stays durably recorded on the row, the child is stopped, and the task
   * moves to `stalled` (spec §2) — the parked call settles with a tool error.
   */
  async askOrchestrator(taskId: string, question: string): Promise<AskOutcome> {
    const task = getTask(this.db, taskId);
    if (!task) return { error: `unknown task: ${taskId}` };
    if (this.cancelling.has(taskId)) return { error: `task ${taskId} is being cancelled` };
    if (isSettledState(task.state)) {
      return { error: `task ${taskId} is already ${task.state}` };
    }
    // Report already accepted (task still `running` until stream close) — same
    // settled guard as submit_report (#72).
    if (task.report !== null) {
      return { error: `task ${taskId} already has an accepted report` };
    }
    // One outstanding question per task holds by construction (the child blocks
    // while asking); guard anyway against a misbehaving child.
    if (this.pending.has(taskId)) {
      return { error: `task ${taskId} already has a pending question` };
    }

    const questionId = nextQuestionId(this.db);
    // Durable history first (#79): the turn is visible on detail even if the
    // process dies before the awaiting_answer transition is observed live.
    insertQaTurn(this.db, taskId, questionId, question);
    return new Promise<AskOutcome>((resolve) => {
      const timeoutMs = task.answer_timeout_ms ?? DEFAULT_ANSWER_TIMEOUT_MS;
      const timer = setTimeout(() => {
        this.stallOnAnswerTimeout(taskId);
      }, timeoutMs);
      timer.unref();
      this.pending.set(taskId, { questionId, resolve, timer });
      // Publish `awaiting_answer` + wake `parley watch`.
      this.taskTransitions.apply(taskId, "awaiting_answer", {
        cause: "ask",
        fields: { question_id: questionId, question },
      });
    });
  }

  /**
   * The answer-timeout fired with the question still unanswered: stall the
   * task (spec §2). The question stays recorded on the row (visible via
   * `parley status`), the parked MCP call settles with a tool error, the child
   * is stopped, and long-poll waiters wake with `task.stalled` (exit 4).
   */
  private stallOnAnswerTimeout(taskId: string): void {
    const pending = this.pending.get(taskId);
    if (!pending) return; // answered in the meantime
    this.pending.delete(taskId);
    const task = getTask(this.db, taskId);
    if (!task || isSettledState(task.state)) {
      // Settled by other means: just release the parked call, no transition.
      pending.resolve({ error: `task ${taskId} is already ${task?.state ?? "gone"}` });
      return;
    }
    // Stall before stopping the child so its exit is read as part of the
    // stall, not as a report-less failure.
    this.taskTransitions.apply(taskId, "stalled", {
      cause: "answer_timeout",
      fields: {
        error: `answer timeout: question ${pending.questionId} was not answered in time`,
      },
    });
    pending.resolve({
      error: "answer timeout — the task is stalled; the orchestrator can resume it with `parley answer`",
    });
    void this.stopChild(taskId).catch((err: unknown) => {
      this.appendTaskDiag(taskId, `process group stop failed: ${errorMessage(err)}`);
    });
  }

  /** Forget an empty group without clearing a successor's replacement group. */
  private forgetGroup(taskId: string, pgid: number): void {
    this.ownedGroups.delete(pgid);
    if (this.db.isOpen && getTask(this.db, taskId)?.process_group_id === pgid) {
      updateTask(this.db, taskId, { process_group_id: null });
    }
  }

  private async stopGroup(taskId: string, pgid: number, hard = false): Promise<void> {
    this.stoppingGroups.set(pgid, (this.stoppingGroups.get(pgid) ?? 0) + 1);
    try {
      const survivors = await stopProcessGroup(pgid, hard);
      if (survivors?.length === 0) {
        this.forgetGroup(taskId, pgid);
      } else {
        this.appendTaskDiag(taskId,
          `process group ${pgid} still has live members after stop deadline; surviving PIDs: ${survivors?.join(", ") ?? "unknown (enumeration unavailable)"}`);
      }
    } finally {
      const remaining = this.stoppingGroups.get(pgid)! - 1;
      if (remaining === 0) this.stoppingGroups.delete(pgid);
      else this.stoppingGroups.set(pgid, remaining);
    }
  }

  /** Give workers time to exit with their leader before recording survivors. */
  private async observeClosedGroup(taskId: string, pgid: number): Promise<void> {
    const stopping = () => this.stoppingGroups.has(pgid) || this.cancelling.has(taskId) || this.shuttingDown;
    if (stopping()) return;
    let pids = await liveGroupPids(pgid);
    if (pids?.length !== 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (stopping()) return;
      pids = await liveGroupPids(pgid);
    }
    if (stopping()) return;
    if (pids?.length === 0) this.forgetGroup(taskId, pgid);
    else this.appendTaskDiag(taskId,
      `process group ${pgid} outlived vendor; surviving PIDs: ${pids?.join(", ") ?? "unknown (enumeration unavailable)"}`);
  }

  /** Stop the persisted group even if its direct child has already exited. */
  private async stopChild(taskId: string, hard = false): Promise<void> {
    const pgid = getTask(this.db, taskId)?.process_group_id;
    if (pgid !== null && pgid !== undefined) await this.stopGroup(taskId, pgid, hard);
  }

  /**
   * Hard-stop groups spawned by this instance, including surviving workers.
   * Shared persisted rows may belong to a successor daemon. Safe to call from a
   * process `exit` handler (signals are synchronous) and idempotent. Their tasks stay
   * recorded as they were; the next daemon's startup sweep stalls them.
   */
  killChildren(): Promise<void> {
    if (this.shutdownStop) return this.shutdownStop;
    this.shuttingDown = true;
    // Disarm post-report fallbacks so they cannot flip rows while the DB is
    // closing; live tasks stay as-recorded for the next daemon's sweep.
    for (const taskId of this.reportFallbackTimers.keys()) {
      this.clearReportFallback(taskId);
    }
    for (const taskId of this.runnerHeartbeatTimers.keys()) {
      this.clearRunnerHeartbeat(taskId);
    }
    // #315 F6: disarm routing timeouts before the DB closes (unref'd timers
    // would otherwise throw "database is not open" after close).
    for (const taskId of [...this.routingTimeoutTimers.keys()]) {
      this.clearRoutingTimeout(taskId);
    }
    // Unblock lease long-polls so shutdown is not held open.
    this.wakeRunnerLeaseWaiters();
    // Owned groups include those whose direct child left workers behind. All
    // signals are sent before the first await, including in the exit hook.
    this.shutdownStop = Promise.allSettled([...this.ownedGroups]
      .map(([pgid, taskId]) => this.stopGroup(taskId, pgid, true))).then(() => {});
    return this.shutdownStop;
  }

  /**
   * Deliver an answer to a task. Two cases:
   *
   * - A live pending question: unblock the child's `ask_orchestrator` call
   *   with the text and move the task back to `running`.
   * - A `stalled` task (answer timeout or daemon crash): respawn the child via
   *   the adapter's `resume()` with the persisted vendor session id (ADR-0004);
   *   the answer text is the resume prompt, so it reaches the child as the
   *   continuation of the conversation (spec §2/§7).
   *
   * Throws `DelegateError` (→ exit 2) when the ref is unknown or the task has
   * neither a pending question nor a stall to resume from. Answers correlate
   * to the single outstanding question by construction.
   */
  async answer(ref: string, text: string): Promise<TaskRow> {
    const task = resolveTask(this.db, ref);
    if (!task) throw new DelegateError(`no such task: ${ref}`);

    const pending = this.pending.get(task.id);
    if (pending) {
      this.pending.delete(task.id);
      clearTimeout(pending.timer);
      // Update the history turn in place (#79) before clearing the outstanding fields.
      answerQaTurn(this.db, task.id, pending.questionId, text);
      // `awaiting_answer → running` — a transition `parley watch` surfaces.
      this.taskTransitions.apply(task.id, "running", {
        cause: "answer",
        fields: { question_id: null, question: null },
      });
      pending.resolve({ answer: text });
      return getTask(this.db, task.id)!;
    }

    if (task.state === "stalled") {
      if (this.resuming.has(task.id)) throw new DelegateError(`task ${task.id} is already resuming`);
      this.resuming.add(task.id);
      let releaseWorkspace: (() => void) | undefined;
      let released = false;
      let handedOff = false;
      const releaseResume = () => {
        if (released) return;
        released = true;
        releaseWorkspace?.();
        this.resuming.delete(task.id);
        if (this.spawnWorkspaceReservations.get(task.id) === releaseResume) {
          this.spawnWorkspaceReservations.delete(task.id);
        }
      };
      try {
        releaseWorkspace = this.reserveAttemptChain(task.id);
        this.spawnWorkspaceReservations.set(task.id, releaseResume);
        const adapter = this.adapterForTask(task);
        if (!adapter) {
          throw new DelegateError(`task ${task.id} has an unknown vendor: ${task.vendor ?? "?"}`);
        }
        // A crashed daemon or a timed-out stop may have left this task's group live.
        // Stop it before changing the question or composing a replacement vendor.
        if (task.process_group_id !== null) {
          await this.stopGroup(task.id, task.process_group_id);
          if ((await liveGroupPids(task.process_group_id))?.length !== 0) {
            throw new DelegateError(
              `task ${task.id}: process group ${task.process_group_id} still has live members; cannot resume`,
            );
          }
        }
        if (this.shuttingDown || !this.db.isOpen || this.cancelling.has(task.id)) {
          throw new DelegateError(`task ${task.id} resume interrupted by cancellation or daemon shutdown`);
        }
        const current = getTask(this.db, task.id);
        if (!current || current.state !== "stalled") {
          throw new DelegateError(`task ${task.id} is ${current?.state ?? "gone"}; cannot resume`);
        }
        // Resume answers the recorded outstanding question when one is still on the row.
        if (current.question_id !== null) {
          answerQaTurn(this.db, task.id, current.question_id, text);
        }
        // Clear question/error while still `stalled` (#206 Recommendation A). The
        // single published `→ running` edge comes from `runChild` when the child
        // is actually live — no silent intermediate state write.
        updateTask(this.db, task.id, {
          question_id: null,
          question: null,
          error: null,
        });
        // Template profiles never compose resume (#195) — always fresh.
        // Otherwise a vendor session can only be resumed if one was ever
        // captured. A task swept stalled before its child spoke (e.g. daemon
        // died right after delegate) has none — rerun it fresh with its
        // original prompt instead.
        const useTemplate = this.profileUsesLaunchTemplate(task.profile);
        const revive =
          !useTemplate && task.session_id !== null
            ? this.resume(current, adapter, text, releaseResume)
            : this.run(current, adapter, releaseResume);
        void revive.catch((err: unknown) => {
          releaseResume();
          if (!this.shuttingDown && this.db.isOpen) {
            this.fail(task.id, err instanceof WorkspaceReuseError
              ? err.message : `task resume crashed: ${String(err)}`);
          }
        }).finally(releaseResume);
        handedOff = true;
        return getTask(this.db, task.id)!;
      } finally {
        if (!handedOff) releaseResume();
      }
    }

    throw new DelegateError(`task ${task.id} has no pending question to answer`);
  }

  /**
   * Record a structured rubric evaluation against a task (#157 / #162).
   * Resolves the task's type → rubric, validates answers, computes score +
   * baseline, and persists answers + rubric id/version + score + baseline +
   * feedback. Separately snapshots the *judging* session's provenance at eval
   * time (dual snapshot — never rewrites spawn-time orch_* columns). A later
   * call overwrites the previous eval (including judge snapshot).
   *
   * Ownership guard (#243 / ADR-0020): rejects a task whose `run_id` is
   * non-null, pointing at `parley run eval`. Three separately scored reviewer
   * tasks *are* per-node scoring through the side door; per-node eval is
   * deliberately deferred, and this guard is what keeps that deferral honest.
   */
  evalTask(
    ref: string,
    answers: Record<string, boolean>,
    feedback: string,
    bind?: {
      explicitSessionId?: string | null;
      ancestryChain?: ProcessAnchor[];
      workspaceRoot?: string | null;
    },
  ): TaskRow {
    const task = resolveTask(this.db, ref);
    if (!task) throw new DelegateError(`no such task: ${ref}`);

    // ADR-0020: a run-owned task is not evaluable at all.
    if (task.run_id !== null && task.run_id !== "") {
      throw new DelegateError(
        `task ${task.id} is owned by run ${task.run_id}; use \`parley run eval ${task.run_id}\` instead`,
      );
    }

    let rubric;
    try {
      rubric = resolveRubricForTask(task.repo, task.type);
    } catch (err) {
      throw new DelegateError(err instanceof Error ? err.message : String(err));
    }

    try {
      validateAnswers(rubric, answers);
    } catch (err) {
      throw new DelegateError(err instanceof Error ? err.message : String(err));
    }

    // Judge binding (#162): independent of the task's spawn-time session.
    const workspaceRoot =
      bind?.workspaceRoot ?? task.repo ?? (task.cwd !== null ? path.resolve(task.cwd) : "");
    const { snapshot, freeformId } = this.bindOrchestrator({
      explicitSessionId: bind?.explicitSessionId ?? null,
      ancestryChain: bind?.ancestryChain ?? [],
      workspaceRoot,
      evalProjectRoot: task.repo ?? task.cwd,
    });

    const result = scoreRubric(rubric, answers);
    updateTask(this.db, task.id, {
      eval_score: result.score,
      eval_baseline: result.baseline,
      eval_feedback: feedback,
      eval_answers: JSON.stringify(answers),
      eval_rubric: rubric.id,
      eval_rubric_version: rubric.version,
      eval_session_id: snapshot?.session_id ?? freeformId,
      eval_harness: snapshot?.harness ?? null,
      eval_model: snapshot?.model ?? null,
      eval_effort: snapshot?.effort ?? null,
    });
    return getTask(this.db, task.id)!;
  }

  /**
   * Record a structured whole-run rubric evaluation (#243 / ADR-0020).
   *
   * Terminal runs only (`completed` / `failed` / `cancelled`) — the same
   * precondition as `parley run fork`. `blocked` is excluded: scoring it would
   * measure inbox latency rather than work.
   *
   * Rubric resolves through existing machinery: the definition's `type` on the
   * run (or `--type` override) → project `taskTypes` → rubric. No new rubric
   * documents. The judge is expected to read only run-level artifacts (inputs,
   * outputs, structural summary, final branch when workspace is `repo`); no
   * node appears in this call path.
   */
  evalRun(
    ref: string,
    answers: Record<string, boolean>,
    feedback: string,
    opts?: {
      /** Override the run's stored type for rubric resolution (`--type`). */
      type?: string | null;
      explicitSessionId?: string | null;
      ancestryChain?: ProcessAnchor[];
      workspaceRoot?: string | null;
    },
  ): RunRow {
    const run = resolveRun(this.db, ref);
    if (!run) throw new DelegateError(`no such run: ${ref}`);

    if (!isRunTerminalState(run.state)) {
      throw new DelegateError(
        `run ${run.id} is ${run.state}; only terminal runs (completed|failed|cancelled) can be evaluated`,
      );
    }

    const runType =
      opts?.type !== undefined && opts.type !== null && opts.type !== ""
        ? opts.type
        : run.type;

    let rubric;
    try {
      rubric = resolveRubricForRun(run.repo, runType);
    } catch (err) {
      throw new DelegateError(err instanceof Error ? err.message : String(err));
    }

    try {
      validateAnswers(rubric, answers);
    } catch (err) {
      throw new DelegateError(err instanceof Error ? err.message : String(err));
    }

    // Judge binding: independent of the run's spawn-time session.
    const workspaceRoot =
      opts?.workspaceRoot ?? run.repo ?? "";
    const { snapshot, freeformId } = this.bindOrchestrator({
      explicitSessionId: opts?.explicitSessionId ?? null,
      ancestryChain: opts?.ancestryChain ?? [],
      workspaceRoot,
      evalProjectRoot: run.repo,
    });

    const result = scoreRubric(rubric, answers);
    updateRunEval(this.db, run.id, {
      eval_score: result.score,
      eval_baseline: result.baseline,
      eval_feedback: feedback,
      eval_answers: JSON.stringify(answers),
      eval_rubric: rubric.id,
      eval_rubric_version: rubric.version,
      eval_session_id: snapshot?.session_id ?? freeformId,
      eval_harness: snapshot?.harness ?? null,
      eval_model: snapshot?.model ?? null,
      eval_effort: snapshot?.effort ?? null,
    });
    return getRun(this.db, run.id)!;
  }

  /** All runs, newest first — for `GET /run-metrics` (#243). */
  listAllRuns(): RunRow[] {
    return listRuns(this.db);
  }

  /**
   * Cancel a task: stop its group, then publish `cancelled` once it is empty
   * or survivors have been reported. Wakes inbox/firehose long-poll waiters. Throws
   * `DelegateError` (→ exit 2) for an unknown ref or an already-terminal task.
   * The worktree and captured logs are retained for inspection (never merged).
   */
  async cancel(ref: string): Promise<TaskRow> {
    const task = resolveTask(this.db, ref);
    if (!task) throw new DelegateError(`no such task: ${ref}`);
    const inFlight = this.inFlightCancels.get(task.id);
    if (inFlight) {
      const cancelled = await inFlight;
      throw new DelegateError(`task ${task.id} is already ${cancelled.state}`);
    }
    if (isTerminalState(task.state)) {
      throw new DelegateError(`task ${task.id} is already ${task.state}`);
    }
    const stopping = this.cancelTask(task);
    this.inFlightCancels.set(task.id, stopping);
    try {
      return await stopping;
    } finally {
      this.inFlightCancels.delete(task.id);
    }
  }

  private async cancelTask(task: TaskRow): Promise<TaskRow> {
    // Free any parked `ask_orchestrator` promise; the child is about to die, so
    // nothing is left to receive its tool result.
    this.cancelling.add(task.id);
    try {
      this.settlePending(task.id, { error: "cancelled by parley cancel" });
      // Drop a post-report fallback so it cannot complete after we cancel (#72).
      this.clearReportFallback(task.id);
      this.clearRunnerHeartbeat(task.id);
      this.admitted.delete(task.id);
      // Keep the slot/state until the process boundary is empty or reported.
      try {
        await this.stopChild(task.id);
      } catch (err) {
        this.appendTaskDiag(task.id, `process group stop could not be verified: ${errorMessage(err)}`);
      }
      if (this.shuttingDown || !this.db.isOpen) {
        throw new DelegateError(`task ${task.id} cancellation interrupted by daemon shutdown`);
      }
      const current = getTask(this.db, task.id);
      if (!current || isTerminalState(current.state)) {
        throw new DelegateError(`task ${task.id} is already ${current?.state ?? "gone"}`);
      }
      // Preparation may never settle. Release now; stale completion keeps its
      // own token and cannot clear a replacement's reservation or spawn.
      this.spawnWorkspaceReservations.get(task.id)?.();
      this.taskTransitions.apply(task.id, "cancelled", {
        cause: "cancel",
        fields: {
          error: "cancelled by parley cancel",
          completed_at: new Date().toISOString(),
          // Clear any outstanding question so the terminal envelope honours the
          // "question_id/question are null unless awaiting_answer" contract.
          question_id: null,
          question: null,
          queued_at: null,
        },
      });
      return getTask(this.db, task.id)!;
    } finally {
      this.cancelling.delete(task.id);
    }
  }

  /**
   * Remove a dry-run task's worktree, logs, and DB row after it reaches a
   * terminal state (#161). Best-effort: failures are swallowed so a stuck
   * cleanup never leaves the daemon in a bad state.
   */
  private purgeDryRunTask(taskId: string): void {
    this.dryRunTaskIds.delete(taskId);
    const task = getTask(this.db, taskId);
    if (!task) return;
    if (!isTerminalState(task.state)) return;
    try {
      if (task.worktree !== null) {
        try {
          this.removeTaskWorktree(task);
        } catch {
          /* best-effort */
        }
      }
      try {
        fs.rmSync(taskLogDir(this.paths, taskId), { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
      deleteTask(this.db, taskId);
    } catch {
      /* best-effort */
    }
  }

  private wakeEventWaiters(): void {
    // Snapshot then clear before waking: a woken watcher re-registers itself
    // (in its async continuation) when it re-blocks, so clearing here can't drop
    // that fresh registration.
    const waiters = [...this.eventWaiters];
    this.eventWaiters.clear();
    for (const wake of waiters) wake();
  }

  /**
   * Park until the next transition wake or `timeoutMs` elapses.
   * Shared wake bus for firehose/SSE (`waitForTransition`) and inbox `waitFor`.
   * #206 left waiters on TaskEngine; inbox injects this as {@link WakeSource}.
   */
  private parkEventWaiter(timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        this.eventWaiters.delete(wake);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.eventWaiters.delete(wake);
        resolve(false);
      }, timeoutMs);
      this.eventWaiters.add(wake);
    });
  }

  /** The current global transition seq — `parley watch`'s "start from now" baseline. */
  currentSeq(): number {
    return currentSeq(this.db);
  }

  /**
   * The earliest recorded transition of a watched task or run with `seq >
   * since`, or null if none has happened yet. The non-blocking core of the
   * multi-task long-poll; `waitForEvents` blocks on top of it.
   *
   * `ids` may mix task ids and run ids. A task transition matches when its
   * `task_id` is watched **or** its `run_id` is watched. A run transition
   * matches when its `run_id` is watched.
   */
  peekEvent(ids: readonly string[], since: number): Transition | null {
    const watched = new Set(ids);
    // The log is append-only in seq order, so the first match is the earliest.
    return (
      this.transitions.find((t) => {
        if (t.seq <= since) return false;
        if (t.kind === "run") {
          return t.run_id != null && watched.has(t.run_id);
        }
        if (t.task_id !== undefined && watched.has(t.task_id)) return true;
        if (t.run_id != null && t.run_id !== "" && watched.has(t.run_id)) {
          return true;
        }
        return false;
      }) ?? null
    );
  }

  /**
   * The earliest recorded transition of *any* task with `seq > since`, or null
   * if none has happened yet. The unfiltered counterpart of `peekEvent` — the
   * non-blocking core of the SSE transition stream (`GET /events/stream`), which
   * carries all tasks (no `ids` filter in v1, spec §"New: SSE event stream").
   */
  peekAnyEvent(since: number): Transition | null {
    return this.transitions.find((t) => t.seq > since) ?? null;
  }

  /**
   * Block until `peek` finds a transition after the caller's `since`, replaying
   * immediately if one already happened, else parking on `eventWaiters` until
   * the next transition — or resolving null when `timeoutMs` elapses (the caller
   * re-polls / the SSE loop re-blocks). Shared by the multi-task long-poll and
   * the SSE stream; both re-peek after every wake to advance their `since`.
   */
  private async waitForTransition(
    peek: () => Transition | null,
    timeoutMs: number,
  ): Promise<Transition | null> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const found = peek();
      if (found) return found;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return null;
      const woke = await this.parkEventWaiter(remaining);
      if (!woke) return peek(); // include any transition observed at the deadline
    }
  }

  /**
   * Multi-task long-poll (#34, spec §3): resolve with the earliest transition of
   * any watched task after `since` — replaying immediately if one already
   * happened, else blocking until the next transition — or null when the poll
   * window elapses (the CLI re-polls). Used by `watch --follow` (the firehose)
   * and kept for the SSE stream's filtered counterpart.
   */
  async waitForEvents(
    ids: readonly string[],
    since: number,
    timeoutMs: number,
  ): Promise<Transition | null> {
    return this.waitForTransition(() => this.peekEvent(ids, since), timeoutMs);
  }

  /**
   * The unfiltered counterpart of `waitForEvents` for the SSE stream: block for
   * the next transition of any task after `since`, or null when the window
   * elapses (the SSE loop re-blocks to keep the connection open).
   */
  async waitForAnyEvent(since: number, timeoutMs: number): Promise<Transition | null> {
    return this.waitForTransition(() => this.peekAnyEvent(since), timeoutMs);
  }

  /**
   * Ack an inbox event by its id (the transition seq that produced the state).
   * No-op when the event is superseded, or when the subject is a gate (gates
   * are never acked — only actioned; ADR-0019). Un-acked events redeliver.
   */
  ackEvent(eventId: number): void {
    this.inbox.ack(eventId);
    // Successful ack (or no-op supersession) drops the delivery counter for
    // that event id so a later re-entry starts fresh.
    noteEventResolved(this.db, eventId);
  }

  /**
   * Expand task ids (+ optional session) into a dual-subject {@link WatchSet}
   * (ADR-0019). Runs are pulled from: explicit run ids in `ids`, runs owned by
   * watched tasks, and runs sharing the session of any watched task / the
   * explicit session filter.
   */
  resolveWatchSet(
    taskOrRunIds: readonly string[],
    sessionId?: string | null,
  ): WatchSet {
    const taskIds = new Set<string>();
    const runIds = new Set<string>();
    const sessions = new Set<string>();
    if (sessionId) sessions.add(sessionId);

    for (const id of taskOrRunIds) {
      const task = getTask(this.db, id);
      if (task) {
        taskIds.add(task.id);
        if (task.run_id) runIds.add(task.run_id);
        if (task.orchestrator_session_id) {
          sessions.add(task.orchestrator_session_id);
        }
        continue;
      }
      const run = getRun(this.db, id);
      if (run) {
        runIds.add(run.id);
        if (run.orchestrator_session_id) {
          sessions.add(run.orchestrator_session_id);
        }
      }
    }

    for (const sid of sessions) {
      for (const run of listRunsForSession(this.db, sid)) {
        runIds.add(run.id);
      }
      // Session-scoped task expansion when the caller passed session without
      // enumerating every task id (gate-first workflows with zero tasks yet).
      if (taskOrRunIds.length === 0 && sessionId) {
        for (const task of listTasksForSession(this.db, sid)) {
          taskIds.add(task.id);
        }
      }
    }

    return { taskIds: [...taskIds], runIds: [...runIds] };
  }

  /**
   * The highest-priority pending inbox event among the watch set, or null
   * (ADR-0007 / ADR-0019). Level-triggered. Priority: gate/awaiting_answer >
   * blocked/stalled > failed > completed; FIFO by seq within a tier.
   */
  peekInbox(watch: WatchSet): InboxEvent | null {
    return this.inbox.peek(watch);
  }

  /**
   * True when every watched subject is terminal *and* no pending inbox events
   * remain (ADR-0019 session-finished). Empty set is never all-done (#256).
   * Task-only watch sets match ADR-0007 observationally.
   */
  isInboxAllDone(watch: WatchSet): boolean {
    return this.inbox.allDone(watch);
  }

  /**
   * Whether a session id is known to the daemon (#256): a registered session
   * row, or any task/run row carrying that orchestrator_session_id. Free-form
   * bound ids (no sessions row) count as known so they remain watchable.
   */
  isKnownSession(sessionId: string): boolean {
    if (sessionId === "") return false;
    if (getSession(this.db, sessionId) !== undefined) return true;
    if (sessionHasTasks(this.db, sessionId)) return true;
    if (listRunsForSession(this.db, sessionId).length > 0) return true;
    return false;
  }

  /**
   * Inbox long-poll (ADR-0007 / ADR-0019): next pending event, session-finished,
   * or null when the poll window elapses with live work still outstanding.
   * Records a delivery for the breaker when an event is returned.
   */
  async waitForInbox(
    watch: WatchSet | (() => WatchSet),
    timeoutMs: number,
  ): Promise<{ event: InboxEvent } | { allDone: true } | null> {
    const result = await this.inbox.waitFor(watch, timeoutMs, {
      park: (ms) => this.parkEventWaiter(ms),
    });
    if (result !== null && "event" in result) {
      this.recordInboxDelivery(result.event);
    }
    return result;
  }

  /**
   * Non-blocking inbox peek with delivery accounting (for `wait=false` tests).
   */
  peekInboxDelivering(watch: WatchSet): InboxEvent | null {
    const event = this.inbox.peek(watch);
    if (event) this.recordInboxDelivery(event);
    return event;
  }

  /** Record one delivery; trip `panicked` when the breaker threshold is hit. */
  private recordInboxDelivery(event: InboxEvent): void {
    const sessionId =
      event.kind === "task"
        ? (event.task?.orchestrator_session_id ?? null)
        : (event.run?.orchestrator_session_id ?? null);
    noteInboxDelivery(this.db, {
      eventId: event.seq,
      subjectKind: event.kind,
      subjectId: event.id,
      sessionId,
    });
  }

  /**
   * Human clear of the enforcing `panicked` session state (ADR-0019).
   * Surface: `parley session --clear-panic`.
   */
  clearPanic(sessionId: string): boolean {
    return clearSessionPanic(this.db, sessionId);
  }

  /** True when the session is panicked (effective concurrency cap of 0). */
  isPanicked(sessionId: string | null | undefined): boolean {
    return isPanickedSession(this.db, sessionId);
  }

  /**
   * Auto-remove the task's worktree once its child has exited, but only when it
   * is untouched (no new commits, clean tree, no child-authored ignored
   * artifacts). Modified worktrees are kept so the orchestrator can review and
   * merge; `--cwd` tasks have no worktree.
   *
   * A worktree kept because the child's only product is gitignored (#401) says
   * so in the task's `diag.log`: that retention is invisible in the diff and in
   * `git status`, so without the line the orchestrator has nothing to read.
   */
  private maybeAutoRemoveWorktree(taskId: string): void {
    const task = getTask(this.db, taskId);
    // Only a clean completion reclaims its worktree. A `failed` or `cancelled`
    // task retains its worktree and logs so the orchestrator can diagnose it.
    if (!task || task.state !== "completed") return;
    if (task.worktree === null || task.base_sha === null) return;
    const modification = worktreeModification(task.worktree, task.base_sha);
    if (modification.reason === "ignored-artifacts") {
      this.appendTaskDiag(
        taskId,
        `worktree retained: child-authored ignored artifacts ` +
          `(${formatArtifactList(modification.ignoredPaths)})`,
      );
      return;
    }
    if (modification.modified) return;
    try {
      this.removeTaskWorktree(task);
    } catch {
      // leave it in place if git refuses; `parley clean` can retry
    }
  }

  /** Best-effort append to a task's own `diag.log` (see docs/agents/troubleshooting.md). */
  private appendTaskDiag(taskId: string, line: string): void {
    try {
      const dir = taskLogDir(this.paths, taskId);
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(
        path.join(dir, "diag.log"),
        `${new Date().toISOString()} ${line}\n`,
      );
    } catch {
      /* never let logging change lifecycle behaviour */
    }
  }

  private fail(
    taskId: string,
    error: string,
    extra?: { error_category?: string | null },
  ): void {
    const task = getTask(this.db, taskId);
    if (!task || isTerminalState(task.state)) return;
    // An accepted report wins over any subsequent failure path (#72).
    if (task.report !== null) {
      this.completeAcceptedReport(taskId);
      return;
    }
    // Best-effort orphan preflight cleanup + detach for local-mirror path (#318).
    this.cleanupFailedLocalMirror(task);
    this.clearReportFallback(taskId);
    this.clearRunnerHeartbeat(taskId);
    this.clearRoutingTimeout(taskId);
    this.admitted.delete(taskId);
    this.taskTransitions.apply(taskId, "failed", {
      cause: "fail",
      fields: {
        error,
        error_category: extra?.error_category ?? null,
        completed_at: new Date().toISOString(),
        queued_at: null,
        queue_reason: null,
        routing_deadline_at: null,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Remote runners (#111 / ADR-0012)
  // ---------------------------------------------------------------------------

  private runnerMetaPath(taskId: string): string {
    return path.join(taskLogDir(this.paths, taskId), RUNNER_META_FILE);
  }

  private writeRunnerMeta(taskId: string, meta: RunnerMeta): void {
    const dir = taskLogDir(this.paths, taskId);
    fs.mkdirSync(dir, { recursive: true });
    const file = this.runnerMetaPath(taskId);
    const temp = `${file}.tmp.${process.pid}`;
    try {
      fs.writeFileSync(temp, `${JSON.stringify(meta)}\n`);
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  private readRunnerMeta(taskId: string, diagnosticTaskId = taskId): RunnerMeta {
    try {
      const raw = fs.readFileSync(this.runnerMetaPath(taskId), "utf8");
      const parsed = JSON.parse(raw) as RunnerMeta;
      return {
        contexts: Array.isArray(parsed.contexts) ? parsed.contexts : [],
        base_ref: typeof parsed.base_ref === "string" ? parsed.base_ref : null,
        local_mirror:
          parsed.local_mirror !== undefined ? parsed.local_mirror : null,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        this.appendTaskDiag(
          diagnosticTaskId,
          `context snapshot for task ${taskId} could not be read; inherited contexts are unavailable: ${errorMessage(err)}`,
        );
      }
      return { contexts: [], base_ref: null, local_mirror: null };
    }
  }

  private runnerProgressPath(taskId: string): string {
    return path.join(taskLogDir(this.paths, taskId), RUNNER_PROGRESS_FILE);
  }

  /**
   * Read #319 progress; missing/corrupt → leased floor (never throws).
   * Does not open the context-bearing runner-meta sidecar.
   */
  private readRunnerProgress(taskId: string): RunnerProgress {
    try {
      const raw = fs.readFileSync(this.runnerProgressPath(taskId), "utf8");
      const parsed = JSON.parse(raw) as Partial<RunnerProgress>;
      return {
        phase: isRunnerTaskPhase(parsed.phase) ? parsed.phase : "leased",
        leased_at:
          typeof parsed.leased_at === "string" ? parsed.leased_at : null,
        last_event_at:
          typeof parsed.last_event_at === "string" ? parsed.last_event_at : null,
      };
    } catch {
      return { phase: "leased", leased_at: null, last_event_at: null };
    }
  }

  private writeRunnerProgress(taskId: string, progress: RunnerProgress): void {
    const dir = taskLogDir(this.paths, taskId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      this.runnerProgressPath(taskId),
      `${JSON.stringify(progress)}\n`,
    );
  }

  /**
   * Advance runner phase if `phase` is higher than the current progress value.
   * Never regresses; only touches the tiny progress file (not runner-meta).
   */
  private advanceRunnerPhase(taskId: string, phase: RunnerTaskPhase): void {
    const progress = this.readRunnerProgress(taskId);
    const current = progress.phase;
    if (RUNNER_TASK_PHASE_RANK[phase] < RUNNER_TASK_PHASE_RANK[current]) {
      return;
    }
    if (current === phase) return;
    this.writeRunnerProgress(taskId, { ...progress, phase });
  }

  /** Record that vendor event lines arrived (phase + last-event clock, #319). */
  private noteRunnerEvents(taskId: string): void {
    const progress = this.readRunnerProgress(taskId);
    const next: RunnerProgress = {
      ...progress,
      last_event_at: new Date().toISOString(),
    };
    if (
      RUNNER_TASK_PHASE_RANK[progress.phase] <
      RUNNER_TASK_PHASE_RANK.events_streamed
    ) {
      next.phase = "events_streamed";
    }
    this.writeRunnerProgress(taskId, next);
  }

  /**
   * Highest phase for a lost-runner payload: progress file, then a floor from
   * durable task facts so we never claim `leased` when `branch` is set (F3).
   */
  private resolveLostRunnerPhase(
    task: { branch: string | null } | null | undefined,
    progress: RunnerProgress,
  ): RunnerTaskPhase {
    let phase: RunnerTaskPhase = progress.phase;
    if (
      task?.branch !== null &&
      task?.branch !== undefined &&
      task.branch !== "" &&
      RUNNER_TASK_PHASE_RANK[phase] < RUNNER_TASK_PHASE_RANK.branch_pushed
    ) {
      phase = "branch_pushed";
    }
    return phase;
  }

  /**
   * Structured lost-runner failure text (#319): runner, phase, branch if any,
   * last-event age. Readable single line so inbox/detail show the full payload.
   */
  private formatLostRunnerError(taskId: string, windowMs: number): string {
    const task = getTask(this.db, taskId);
    const progress = this.readRunnerProgress(taskId);
    const runner = task?.runner && task.runner !== "" ? task.runner : "unknown";
    const phase = this.resolveLostRunnerPhase(task, progress);
    const parts = [
      `runner lost: no heartbeat within ${windowMs}ms`,
      `runner=${runner}`,
      `phase=${phase}`,
    ];
    if (task?.branch !== null && task?.branch !== undefined && task.branch !== "") {
      parts.push(`branch=${task.branch}`);
    }
    if (progress.last_event_at) {
      const age = Math.max(0, Date.now() - Date.parse(progress.last_event_at));
      parts.push(
        Number.isFinite(age) ? `last_event_age_ms=${age}` : "last_event_age_ms=none",
      );
    } else {
      parts.push("last_event_age_ms=none");
    }
    return parts.join("; ");
  }

  private armRunnerHeartbeat(taskId: string): void {
    this.clearRunnerHeartbeat(taskId);
    const windowMs = runnerHeartbeatTimeoutMs();
    const timer = setTimeout(() => {
      this.runnerHeartbeatTimers.delete(taskId);
      this.fail(taskId, this.formatLostRunnerError(taskId, windowMs));
    }, windowMs);
    timer.unref();
    this.runnerHeartbeatTimers.set(taskId, timer);
  }

  private clearRunnerHeartbeat(taskId: string): void {
    const timer = this.runnerHeartbeatTimers.get(taskId);
    if (!timer) return;
    clearTimeout(timer);
    this.runnerHeartbeatTimers.delete(taskId);
  }

  private wakeRunnerLeaseWaiters(): void {
    const waiters = [...this.runnerLeaseWaiters];
    this.runnerLeaseWaiters.clear();
    for (const wake of waiters) wake();
  }

  /** Config-level env for a task: vendor.env then profile.env (profile wins). */
  private configEnvFor(task: TaskRow): Record<string, string> {
    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch (err) {
      throw new Error(`config: ${errorMessage(err)}`);
    }
    const vendorId = task.vendor ?? "";
    const vendorEnv = config.vendors?.[vendorId]?.env ?? {};
    const profileEnv =
      task.profile !== null ? (config.profiles?.[task.profile]?.env ?? {}) : {};
    return { ...vendorEnv, ...profileEnv };
  }

  /**
   * Build the lease payload for a task row. Shared by the immediate-claim and
   * long-poll paths of `leaseRunnerTask`.
   */
  private buildLeaseSpec(task: TaskRow): RunnerLeaseSpec {
    if (task.repo === null || task.repo === "") {
      throw new DelegateError(`task ${task.id} has no repo recorded`);
    }
    const meta = this.readRunnerMeta(task.id);
    return {
      task_id: task.id,
      attempt_root_id: attemptRootId(this.db, task.id),
      name: task.name,
      prompt: task.parent_task_id !== null && task.resumed !== 1
        ? composeFreshFixBody(
            collectAttemptChain(listTasks(this.db), task.parent_task_id).filter((t) => t.id !== task.id),
            task.prompt ?? "",
          )
        : task.prompt ?? "",
      vendor: task.vendor ?? "",
      model: task.model,
      effort: task.effort,
      profile: task.profile,
      sandbox: task.sandbox,
      network: task.network === 1,
      answer_timeout_ms: task.answer_timeout_ms ?? DEFAULT_ANSWER_TIMEOUT_MS,
      report_schema:
        parseJsonColumn<JsonSchema>(task.report_schema) ?? DEFAULT_REPORT_SCHEMA,
      base_ref: meta.base_ref,
      base_sha: task.base_sha,
      repo_key: task.repo_key ?? null,
      repo_fetch_url: task.repo_fetch_url ?? null,
      repo: task.repo,
      contexts: meta.contexts,
      extra_args: this.extraArgsFor(task),
      env: this.configEnvFor(task),
    };
  }

  /**
   * Atomically claim the oldest pending task this runner can satisfy
   * (capability match + affinity, #315) and return its lease spec, or null
   * when none is waiting. Sets `runner` to the claimer for unpinned tasks.
   */
  private tryClaimRunnerTask(runnerName: string): RunnerLeaseSpec | null {
    const row = getRunner(this.db, runnerName);
    if (row === undefined) return null;
    const caps = this.parseRunnerCapabilities(row.capabilities);
    const vendorIds = caps.vendors.map((v) => v.id);
    if (vendorIds.length === 0) return null;

    // Online peers for warm ranking. Include each peer's unreachable map so
    // excluded pairings do not hold the warm reservation (#317 MEDIUM-3), and
    // held_mirrors so warm-clone beats warm-executor (#318).
    const onlinePeers: {
      name: string;
      vendorIds: string[];
      last_completed_at: string | null;
      unreachableRepoKeys: string[];
      heldMirrors: string[];
    }[] = [];
    for (const peer of listRunners(this.db)) {
      if (!this.isRunnerOnline(peer.name, peer.last_seen)) continue;
      const peerCaps = this.parseRunnerCapabilities(peer.capabilities);
      onlinePeers.push({
        name: peer.name,
        vendorIds: peerCaps.vendors.map((v) => v.id),
        last_completed_at: peer.last_completed_at ?? null,
        unreachableRepoKeys: unreachableRepoKeys(peer),
        heldMirrors: Array.isArray(peerCaps.held_mirrors)
          ? peerCaps.held_mirrors.filter(
              (k): k is string => typeof k === "string" && k !== "",
            )
          : [],
      });
    }

    const pending = selectClaimablePendingTask(this.db, {
      executorName: runnerName,
      vendorIds,
      onlinePeers,
      // Fail-once-then-avoid: skip repos this runner already failed on (#317).
      unreachableRepoKeys: unreachableRepoKeys(row),
    });
    if (!pending) return null;

    // Record claimer on the row (affinity pin already set; unpinned gains it).
    const claimFields: TaskDataPatch = {
      started_at: new Date().toISOString(),
      queue_reason: null,
      routing_deadline_at: null,
      runner: runnerName,
    };
    if (pending.runner !== null && pending.runner !== "" && pending.runner !== runnerName) {
      // Should not happen (SQL filters affinity); refuse.
      return null;
    }
    this.clearRoutingTimeout(pending.id);
    this.taskTransitions.apply(pending.id, "running", {
      cause: "runner_claim",
      fields: claimFields,
    });
    // Seed lost-runner progress at claim (#319): tiny file, not runner-meta.
    this.writeRunnerProgress(pending.id, {
      phase: "leased",
      leased_at: new Date().toISOString(),
      last_event_at: null,
    });
    this.armRunnerHeartbeat(pending.id);
    const claimed = getTask(this.db, pending.id);
    if (!claimed) return null;
    return this.buildLeaseSpec(claimed);
  }

  /**
   * `POST /runner/lease` — long-poll for the oldest pending task with the given
   * runner affinity. Returns the full lease spec when one is claimed, or null
   * when the poll window elapses with nothing to claim (HTTP 204).
   */
  async leaseRunnerTask(
    runnerName: string,
    timeoutMs: number,
  ): Promise<RunnerLeaseSpec | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const claimed = this.tryClaimRunnerTask(runnerName);
      if (claimed) return claimed;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      const woke = await new Promise<boolean>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          this.runnerLeaseWaiters.delete(wake);
          resolve(true);
        };
        const timer = setTimeout(() => {
          this.runnerLeaseWaiters.delete(wake);
          resolve(false);
        }, remaining);
        this.runnerLeaseWaiters.add(wake);
      });
      if (!woke) {
        // Window elapsed — one last try in case a task landed in the gap.
        return this.tryClaimRunnerTask(runnerName);
      }
    }
  }

  /**
   * `POST /runner/tasks/:id/heartbeat` — refresh the lease timer. Optional
   * wire `phase` may only be `worktree_created` (#319 F3). Throws
   * `DelegateError` when the task is unknown, not runner-affine, or terminal.
   */
  runnerHeartbeat(
    taskId: string,
    runnerName: string,
    body: { phase?: RunnerWirePhase } = {},
  ): void {
    const task = getTask(this.db, taskId);
    if (!task) throw new DelegateError(`no such task: ${taskId}`);
    if (task.runner !== runnerName) {
      throw new DelegateError(`task ${taskId} is not leased to runner ${runnerName}`);
    }
    if (isTerminalState(task.state)) {
      throw new DelegateError(`task ${taskId} is already ${task.state}`);
    }
    this.armRunnerHeartbeat(taskId);
    if (body.phase !== undefined) {
      if (!isRunnerWirePhase(body.phase)) {
        throw new DelegateError(
          "phase must be worktree_created (leased/events_streamed/branch_pushed are daemon-derived)",
        );
      }
      this.advanceRunnerPhase(taskId, body.phase);
    }
  }

  /**
   * `POST /runner/tasks/:id/events` — append raw vendor JSONL and run the same
   * parseEvent-based usage/session extraction as the local stream path.
   */
  processRunnerEvents(taskId: string, runnerName: string, lines: string[], provenance?: RunnerSessionProvenance): void {
    const task = getTask(this.db, taskId);
    if (!task) throw new DelegateError(`no such task: ${taskId}`);
    if (task.runner !== runnerName) {
      throw new DelegateError(`task ${taskId} is not leased to runner ${runnerName}`);
    }
    if (isTerminalState(task.state) && task.state !== "completed") {
      // Allow trailing events after completed (usage) but not after fail/cancel.
      if (task.state === "failed" || task.state === "cancelled") {
        throw new DelegateError(`task ${taskId} is already ${task.state}`);
      }
    }
    const adapter = this.adapters.get(task.vendor ?? "");
    if (!adapter) {
      throw new DelegateError(`task ${taskId} has an unknown vendor: ${task.vendor ?? "?"}`);
    }

    const logDir = taskLogDir(this.paths, taskId);
    fs.mkdirSync(logDir, { recursive: true });
    const rawLogPath = path.join(logDir, "vendor.jsonl");
    const diagLogPath = path.join(logDir, "diag.log");

    let usage = parseJsonColumn<Record<string, number>>(task.usage) ?? undefined;
    let sessionId = task.session_id ?? undefined;
    const events: VendorEvent[] = [];
    // Re-seed session extraction with a synthetic prior if we already have one
    // so sessionId() can still see it across chunk boundaries when needed.
    if (sessionId !== undefined) {
      events.push({ kind: "session_meta", session_id: sessionId });
    }

    const appendRaw: string[] = [];
    const appendDiag: string[] = [];
    let usageChanged = false;
    let sessionChanged = false;

    for (const line of lines) {
      if (line.startsWith(VENDOR_DIAG_PREFIX)) {
        appendDiag.push(`${new Date().toISOString()} ${line}`);
        continue;
      }
      appendRaw.push(line);
      const lineEvents = adapter.parseEvent(line);
      if (lineEvents.length === 0) continue;
      events.push(...lineEvents);
      for (const event of lineEvents) {
        if (event.kind === "session_meta" && event.usage !== undefined) {
          usage = { ...usage, ...event.usage };
          usageChanged = true;
        }
        if (event.kind === "error" && event.text?.startsWith(VENDOR_DIAG_PREFIX)) {
          appendDiag.push(`${new Date().toISOString()} ${event.text}`);
        }
      }
      if (lineEvents.some((e) => e.kind === "session_meta" && e.session_id !== undefined)) {
        const found = adapter.sessionId(events);
        if (found !== undefined && found !== sessionId) {
          sessionId = found;
          sessionChanged = true;
        }
      }
    }

    if (appendRaw.length > 0) {
      fs.appendFileSync(rawLogPath, `${appendRaw.join("\n")}\n`);
      // Non-empty events advance phase and last-event clock (#319).
      this.noteRunnerEvents(taskId);
    }
    if (appendDiag.length > 0) {
      fs.appendFileSync(diagLogPath, `${appendDiag.join("\n")}\n`);
    }

    const patch: TaskDataPatch = {};
    if (usageChanged && usage !== undefined) Object.assign(patch, this.usagePatch(usage));
    if (sessionChanged && sessionId !== undefined) {
      patch.session_id = sessionId;
      // Same-protocol older runners omit provenance and use the operator DB.
      if (task.vendor === "opencode") setOpencodeChainSession(this.db, task.id, provenance?.opencode_chain_session === true);
    }
    if (Object.keys(patch).length > 0) updateTask(this.db, taskId, patch);
  }

  /**
   * `POST /runner/tasks/:id/branch` — record the branch the runner pushed.
   * Worktree stays null for remote tasks. When a report is already accepted,
   * completes the task (remote stand-in for local stream-close).
   */
  recordRunnerBranch(taskId: string, runnerName: string, branch: string): TaskRow {
    const task = getTask(this.db, taskId);
    if (!task) throw new DelegateError(`no such task: ${taskId}`);
    if (task.runner !== runnerName) {
      throw new DelegateError(`task ${taskId} is not leased to runner ${runnerName}`);
    }
    if (branch.trim() === "") {
      throw new DelegateError("branch must be a non-empty string");
    }
    updateTask(this.db, taskId, { branch });
    this.advanceRunnerPhase(taskId, "branch_pushed");
    if (task.report !== null && !isTerminalState(task.state)) {
      this.completeAcceptedReport(taskId);
    }
    return getTask(this.db, taskId)!;
  }

  /**
   * `POST /runner/tasks/:id/fail` — runner cannot execute (or child exited
   * without a report). An accepted report still wins (#72).
   *
   * When `category.kind === "git_auth"`, records executor×repo unreachability
   * so routing skips the pairing until re-registration (#317).
   *
   * **Identity is daemon-owned**: wire `repo_key` / `runner` are ignored.
   * Stored category always uses `task.repo_key` and the authenticated
   * `runnerName`. Callers must already have validated `operation`/`code`.
   */
  failRunnerTask(
    taskId: string,
    runnerName: string,
    error: string,
    category?: Pick<GitAuthFailCategoryWire, "kind" | "operation" | "code"> | null,
  ): TaskRow {
    const task = getTask(this.db, taskId);
    if (!task) throw new DelegateError(`no such task: ${taskId}`);
    if (task.runner !== runnerName) {
      throw new DelegateError(`task ${taskId} is not leased to runner ${runnerName}`);
    }
    let errorCategoryJson: string | null = null;
    if (category !== null && category !== undefined && category.kind === "git_auth") {
      // Daemon fills identity — never trust the wire for pairing keys.
      const stored: TaskErrorCategory = {
        kind: "git_auth",
        operation: category.operation,
        code: category.code,
        repo_key: task.repo_key ?? null,
        runner: runnerName,
      };
      errorCategoryJson = JSON.stringify(stored);
      const repoKey = task.repo_key;
      if (repoKey !== null && repoKey !== "") {
        markRunnerUnreachable(this.db, runnerName, repoKey, {
          code: category.code,
          at: new Date().toISOString(),
          operation: category.operation,
        });
        // Routing must see the new exclusion immediately (not after TTL).
        this.invalidateFleetCache();
      }
    }
    this.fail(taskId, error, { error_category: errorCategoryJson });
    return getTask(this.db, taskId)!;
  }

  /** Daemon base URL (no path) — the HTTP/CLI child channels and MCP hub ride on it. */
  private hubBaseUrl(): string {
    if (this.hubPort === null) {
      throw new Error("task engine has no hub port yet");
    }
    return `http://127.0.0.1:${this.hubPort}`;
  }

  private hubFor(taskId: string): HubInfo {
    return {
      url: `${this.hubBaseUrl()}/mcp`,
      headers: { [TASK_HEADER]: taskId },
    };
  }

  /**
   * Build extraArgs from config: `vendors.<id>.args` then `profiles.<name>.args`.
   * Re-reads config so edits apply without a daemon restart. Corrupt config at
   * spawn fails the task (same loud posture as delegate).
   */
  private extraArgsFor(task: TaskRow): string[] {
    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch (err) {
      throw new Error(`config: ${errorMessage(err)}`);
    }
    const vendorId = task.vendor ?? "";
    const vendorArgs = config.vendors?.[vendorId]?.args ?? [];
    const profileArgs =
      task.profile !== null ? (config.profiles?.[task.profile]?.args ?? []) : [];
    return [...vendorArgs, ...profileArgs];
  }

  /**
   * Apply vendor-level spawn customization after the adapter builds a plan:
   * `vendors.<id>.bin` replaces argv[0]; env merge order is plan.env <
   * vendors.<id>.env < profile.env. Re-reads config (hot).
   */
  private applyVendorConfig(task: TaskRow, plan: SpawnPlan): SpawnPlan {
    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch (err) {
      throw new Error(`config: ${errorMessage(err)}`);
    }
    const vendorId = task.vendor ?? "";
    const vendorCfg = config.vendors?.[vendorId];
    const profileCfg =
      task.profile !== null ? config.profiles?.[task.profile] : undefined;
    const argv = [...plan.argv];
    if (vendorCfg?.bin !== undefined && argv.length > 0) {
      argv[0] = vendorCfg.bin;
    }
    const env = { ...plan.env, ...(vendorCfg?.env ?? {}), ...(profileCfg?.env ?? {}) };
    if (vendorId === "opencode" && plan.env.OPENCODE_DB !== undefined) {
      env.OPENCODE_DB = plan.env.OPENCODE_DB;
    }
    const diagnostics = plan.diagnostics?.map((line) =>
      line.startsWith(OPENCODE_LEGACY_DIAG_PREFIX)
        ? opencodeLegacyDiagnostic(opencodeSpawnEnv(process.env, env)) : line,
    );
    return { ...plan, argv, env, diagnostics };
  }

  private buildSpec(task: TaskRow): TaskSpec {
    const chainSession = opencodeChainSession(this.db, task.id);
    return {
      id: task.id,
      attemptRootId: attemptRootId(this.db, task.id),
      opencodeChainSession: chainSession,
      ...(hasRunnerAffinity(task) && (chainSession || task.session_id === null) ? {
        opencodeRunner: { name: task.runner!, daemonId: getMeta(this.db, "opencode_namespace_id")! },
      } : {}),
      parleyHome: this.paths.home,
      name: task.name,
      prompt: task.prompt ?? "",
      vendor: task.vendor ?? "",
      model: task.model,
      effort: task.effort,
      cwd: task.cwd ?? process.cwd(),
      // Posture flows to the adapter the same way for a fresh run and a resume,
      // so a resumed task keeps the sandbox it was delegated with (spec §8).
      sandbox: task.sandbox,
      network: task.network === 1,
      // Adapters raise the vendor's MCP tool timeout above this (spec §4).
      answerTimeoutMs: task.answer_timeout_ms ?? DEFAULT_ANSWER_TIMEOUT_MS,
      // vendors.<id>.args then profiles.<name>.args — adapters splice into flags.
      extraArgs: this.extraArgsFor(task),
      ...(task.session_id !== null ? { sessionId: task.session_id } : {}),
      // Git metadata follows the adapter declaration (#385), not a vendor id.
      // Only parley-managed worktrees have any to grant — skip the git
      // shell-out otherwise so adapters that do not declare the need stay
      // git-free. Both the private gitdir (HEAD, index.lock) and the common
      // gitdir (objects/, refs/) are required for `git commit` to succeed
      // inside the sandbox (#31) — granting only the former still left the
      // object database read-only. Each resolution can throw independently
      // (worktree gone from disk out-of-band); degrade that one to "no extra
      // writable root" rather than fail the whole task over it.
      ...gitMetadataFields(
        this.adapterForTask(task) ?? { writableGitMetadata: false },
        task.worktree,
        {
          gitDir: (wt) => this.tryGitDir(wt),
          gitCommonDir: (wt) => this.tryCommonGitDir(wt),
        },
      ),
    };
  }

  private tryGitDir(wt: string): string | undefined {
    try {
      return gitDir(wt);
    } catch {
      return undefined;
    }
  }

  private tryCommonGitDir(wt: string): string | undefined {
    try {
      return commonGitDir(wt);
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve the child channel taught in the preamble (#155): config override
   * `vendors.<id>.childChannel` wins over the adapter's declared channel.
   * Re-reads config hot (same posture as args/env).
   */
  private childChannelFor(task: TaskRow, adapter: VendorAdapter): ChildChannel {
    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch {
      return adapter.childChannel;
    }
    const override = config.vendors?.[task.vendor ?? ""]?.childChannel;
    if (typeof override === "string" && isChildChannel(override)) return override;
    return adapter.childChannel;
  }

  /**
   * The protocol preamble prepended to every vendor prompt (spec §7 / #155).
   * Channel-matched tools section; everything else is channel-independent.
   * Re-prepended on resume too. Exported builder: {@link buildProtocolPreamble}.
   */
  private buildPreamble(task: TaskRow, adapter: VendorAdapter): string {
    const cwd = task.cwd ?? process.cwd();
    const schema = parseJsonColumn<JsonSchema>(task.report_schema) ?? DEFAULT_REPORT_SCHEMA;
    return buildProtocolPreamble({
      cwd,
      branch: task.branch,
      answerTimeoutMs: task.answer_timeout_ms ?? DEFAULT_ANSWER_TIMEOUT_MS,
      reportSchema: schema,
      childChannel: this.childChannelFor(task, adapter),
    });
  }

  /**
   * Hot-read operator PROMPT.md layers for a task (#159). Project layers resolve
   * from the workspace (`task.cwd`) so remote runners pick up the checked-out
   * repo's `.parley` prompts; home layers come from the daemon home.
   */
  private operatorInstructionsFor(task: TaskRow): string | null {
    return composeOperatorInstructions({
      homeDir: this.paths.home,
      projectDir: task.cwd,
      vendorId: task.vendor,
      profileName: task.profile,
    });
  }

  /** Fresh-run prompt: preamble + optional operator layers + brief (#159). */
  private initialPrompt(task: TaskRow, adapter: VendorAdapter): string {
    return assembleChildPrompt(
      this.buildPreamble(task, adapter),
      this.operatorInstructionsFor(task),
      task.prompt ?? "",
    );
  }

  /**
   * Resume prompt: preamble re-prepended (spec §2/§7), operator layers re-read
   * hot (#159), then the orchestrator's answer as the continuation.
   */
  private resumePrompt(task: TaskRow, adapter: VendorAdapter, answer: string): string {
    const channel = this.childChannelFor(task, adapter);
    const body = [
      "The orchestrator answered your outstanding question:",
      "",
      answer,
      "",
      finishInstruction(channel),
    ].join("\n");
    return assembleChildPrompt(
      this.buildPreamble(task, adapter),
      this.operatorInstructionsFor(task),
      body,
    );
  }

  /**
   * Compose a prompt preview for `parley prompt` (#159). Child mode mirrors
   * what a spawn from `projectDir` would receive (preamble + operator layers,
   * no brief). Orchestrator mode returns compounded orchestrator PROMPT.md only.
   */
  previewPrompt(options: {
    projectDir: string;
    vendor: string | null;
    profile: string | null;
    orchestrator: boolean;
  }): string {
    if (options.orchestrator) {
      return (
        composeOrchestratorInstructions({
          homeDir: this.paths.home,
          projectDir: options.projectDir,
        }) ?? ""
      );
    }

    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch {
      config = {};
    }

    let profileCfg: ProfileConfig | undefined;
    if (options.profile !== null) {
      profileCfg = config.profiles?.[options.profile];
      if (profileCfg === undefined) {
        const known = Object.keys(config.profiles ?? {});
        const list = known.length > 0 ? known.join(", ") : "(none)";
        throw new DelegateError(`unknown profile: ${options.profile} (known: ${list})`);
      }
    }

    const vendor = options.vendor ?? profileCfg?.vendor ?? null;
    if (vendor === null) {
      throw new DelegateError("vendor is required (or set via profile)");
    }
    const adapter = this.adapters.get(vendor);
    if (!adapter) {
      const retired = retiredVendorMessage(vendor);
      if (retired !== null) throw new DelegateError(retired);
      const known = [...this.adapters.keys()].join(", ");
      throw new DelegateError(`unknown vendor: ${vendor} (known: ${known})`);
    }

    const override = config.vendors?.[vendor]?.childChannel;
    const childChannel =
      typeof override === "string" && isChildChannel(override)
        ? override
        : adapter.childChannel;

    const preamble = buildProtocolPreamble({
      cwd: options.projectDir,
      branch: null,
      answerTimeoutMs: DEFAULT_ANSWER_TIMEOUT_MS,
      reportSchema: DEFAULT_REPORT_SCHEMA,
      childChannel,
    });
    const operator = composeOperatorInstructions({
      homeDir: this.paths.home,
      projectDir: options.projectDir,
      vendorId: vendor,
      profileName: options.profile,
    });
    return assemblePromptPreview(preamble, operator);
  }


  // ---------------------------------------------------------------------------
  // Executor claim handoff (#312 / ADR-0028) + concurrency queue (#171)
  // ---------------------------------------------------------------------------

  /**
   * Hand a newly-created pending task to the appropriate executor
   * (#312 / #315). Placement is durable on the row (set at create):
   *
   * - `placement === 'local'` → only {@link InProcessExecutor.offer}
   * - `placement === 'remote'` → only runner wake/wait; never local fallback
   * - null (legacy) → re-derive once via workspace-bound heuristics + match
   */
  private dispatchClaim(task: TaskRow): void {
    if (task.placement === "local") {
      this.clearRemoteRouting(task.id);
      this.localExecutor.offer(task);
      return;
    }

    if (task.placement === "remote") {
      this.dispatchRemotePlacement(task);
      return;
    }

    // Legacy null placement: workspace-bound stays local; otherwise re-match.
    if (this.isWorkspaceBoundLocal(task)) {
      this.clearRemoteRouting(task.id);
      this.localExecutor.offer(task);
      return;
    }

    const vendor = task.vendor ?? "";
    if (vendor === "") {
      this.clearRemoteRouting(task.id);
      this.localExecutor.offer(task);
      return;
    }
    const affinity =
      task.runner !== null && task.runner !== "" ? task.runner : null;
    const fleet = this.listExecutorCapabilities();
    const { eligible, excluded } = partitionFleetForRepo(fleet, task.repo_key);
    const match = matchExecutors(eligible, vendor, affinity);
    const decision = decideDispatch(
      match,
      fleet,
      vendor,
      affinity,
      excluded,
      this.binProblems,
    );

    if (decision.kind === "fail") {
      // Launch-template free-form vendors (#195) are always local-capable when
      // unpinned — the template argv is the capability. Same exemption as
      // delegate-time (re-dispatch / fix paths).
      if (
        this.profileUsesLaunchTemplate(task.profile) &&
        (affinity === null || affinity === "")
      ) {
        this.clearRemoteRouting(task.id);
        this.localExecutor.offer(task);
        return;
      }
      // Should have been caught at delegate; fail the row if it still lands.
      this.fail(task.id, decision.diagnosis);
      return;
    }
    if (decision.kind === "runner") {
      // F2: every remote-routed pending task carries a durable deadline even
      // when a capable runner looked online at decision time.
      this.beginRemoteRoutingWait(task, {
        queueReason: null,
        vendor,
      });
      this.wakeRunnerLeaseWaiters();
      return;
    }
    if (decision.kind === "wait") {
      this.beginRemoteRoutingWait(task, {
        queueReason: decision.reason,
        vendor,
      });
      return;
    }
    // local
    this.clearRemoteRouting(task.id);
    this.localExecutor.offer(task);
  }

  /**
   * Remote-only handoff: wake online capable runners or keep waiting with a
   * durable deadline. Never offers local, even when local is the only capable
   * executor left (#315 G1).
   */
  private dispatchRemotePlacement(task: TaskRow): void {
    const vendor = task.vendor ?? "";
    const affinity =
      task.runner !== null && task.runner !== "" ? task.runner : null;
    const fleet = this.listExecutorCapabilities();
    const { eligible, excluded } = partitionFleetForRepo(fleet, task.repo_key);
    // Exclude local so decideDispatch cannot return `local` for unpinned remote.
    const remoteOnly = affinity
      ? eligible
      : eligible.filter((e) => !e.isLocal);
    const match = matchExecutors(remoteOnly, vendor, affinity);
    const decision = decideDispatch(
      match,
      fleet,
      vendor,
      affinity,
      excluded,
      this.binProblems,
    );

    if (decision.kind === "runner") {
      this.beginRemoteRoutingWait(task, {
        queueReason: null,
        vendor,
      });
      this.wakeRunnerLeaseWaiters();
      return;
    }
    if (decision.kind === "wait") {
      this.beginRemoteRoutingWait(task, {
        queueReason: decision.reason,
        vendor,
      });
      return;
    }
    // fail / local: stay in routing-wait until the durable deadline fails the
    // task with the capability diagnosis — never flip to in-process.
    // Always recompute the reason so newly recorded exclusions appear on
    // already-queued rows (#317 LOW-5) — do not freeze the first queue_reason.
    const baseWait =
      match.offlineCapable.length > 0
        ? formatWaitingReason(match.offlineCapable)
        : "waiting for capable runner";
    const exclusionNote = formatRepoExclusions(excluded);
    const waitReason =
      exclusionNote === "" ? baseWait : `${baseWait}; ${exclusionNote}`;
    this.beginRemoteRoutingWait(task, {
      queueReason: waitReason,
      vendor,
    });
  }

  /**
   * Placement inherited by a fix reattempt: prefer the parent's durable
   * column; fall back to runner/worktree/run heuristics for legacy parents.
   */
  private inheritedPlacement(parent: TaskRow): "local" | "remote" {
    if (parent.placement === "local" || parent.placement === "remote") {
      return parent.placement;
    }
    if (parent.runner !== null && parent.runner !== "") return "remote";
    if (parent.run_id !== null && parent.run_id !== "") return "local";
    if (parent.worktree !== null && parent.worktree !== "") return "local";
    return "local";
  }

  /**
   * True when this task must execute in-process (#315 F3 legacy null placement):
   * - run-owned step (pre-materialized fan-out workspace)
   * - local worktree already cut
   * - fix reattempt of a local parent (parent has no runner placement)
   */
  private isWorkspaceBoundLocal(task: TaskRow): boolean {
    if (task.placement === "remote") return false;
    if (task.placement === "local") return true;
    if (task.run_id !== null && task.run_id !== "") return true;
    if (task.worktree !== null && task.worktree !== "") return true;
    if (task.parent_task_id !== null && task.parent_task_id !== "") {
      const parent = getTask(this.db, task.parent_task_id);
      if (parent === undefined) return false;
      if (parent.placement === "local") return true;
      if (parent.placement === "remote") return false;
      if (parent.runner === null || parent.runner === "") return true;
    }
    return false;
  }

  /**
   * Persist durable remote-routing wait state and arm the in-memory timer
   * to the absolute deadline (#315 F1/F2).
   *
   * Note: `queue_reason` / `routing_deadline_at` are non-state field writes —
   * there is no seq bump or firehose event for them today, so watchers only
   * observe the wait via polling status until a state transition (claim/fail).
   * File as a follow-up if live watch surfaces need it.
   */
  private beginRemoteRoutingWait(
    task: TaskRow,
    opts: { queueReason: string | null; vendor: string },
  ): void {
    let timeoutMs: number;
    try {
      timeoutMs = resolveRoutingQueueTimeoutMs(this.readParleyConfig());
    } catch {
      timeoutMs = resolveRoutingQueueTimeoutMs({});
    }
    // Preserve an existing unexpired deadline across re-dispatch so restart
    // and re-evaluation do not extend the wait indefinitely.
    let deadlineMs: number;
    const existing =
      task.routing_deadline_at !== null ? Date.parse(task.routing_deadline_at) : NaN;
    if (Number.isFinite(existing) && existing > Date.now()) {
      deadlineMs = existing;
    } else {
      deadlineMs = Date.now() + timeoutMs;
    }
    const deadlineIso = new Date(deadlineMs).toISOString();
    const patch: TaskDataPatch = {
      routing_deadline_at: deadlineIso,
      queue_reason: opts.queueReason,
    };
    updateTask(this.db, task.id, patch);
    this.armRoutingTimeout(task.id, opts.vendor, deadlineMs);
  }

  /** Clear remote-routing wait fields and in-memory timer. */
  private clearRemoteRouting(taskId: string): void {
    this.clearRoutingTimeout(taskId);
    const row = getTask(this.db, taskId);
    if (!row) return;
    if (row.queue_reason !== null || row.routing_deadline_at !== null) {
      updateTask(this.db, taskId, {
        queue_reason: null,
        routing_deadline_at: null,
      });
    }
  }

  /**
   * On engine construction: expire overdue remote waits and re-arm timers for
   * still-valid deadlines (#315 F1).
   */
  private rearmRoutingDeadlines(): void {
    for (const task of listRoutingWaitTasks(this.db)) {
      if (task.state !== "pending") continue;
      const deadlineMs =
        task.routing_deadline_at !== null ? Date.parse(task.routing_deadline_at) : NaN;
      if (!Number.isFinite(deadlineMs)) {
        // queue_reason without deadline (legacy/partial) — re-derive a deadline.
        this.beginRemoteRoutingWait(task, {
          queueReason: task.queue_reason,
          vendor: task.vendor ?? "",
        });
        continue;
      }
      if (Date.now() >= deadlineMs) {
        this.failRoutingTimeout(task);
        continue;
      }
      this.armRoutingTimeout(task.id, task.vendor ?? "", deadlineMs);
    }
  }

  private failRoutingTimeout(task: TaskRow): void {
    const fleet = this.listExecutorCapabilities();
    const { excluded } = partitionFleetForRepo(fleet, task.repo_key);
    const diagnosis = formatCapabilityDiagnosis({
      vendor: task.vendor ?? "",
      fleet,
      affinity: task.runner,
      reason: "timeout",
      exclusions: excluded,
      binProblems: this.binProblems,
    });
    this.fail(task.id, diagnosis);
  }

  /**
   * Build the fleet inventory for routing: local daemon (fingerprinted vendors
   * on PATH / plugin adapters) plus every registered runner's last advertisement.
   * Cached briefly so dispatch/timeout paths do not re-scan PATH every call.
   */
  private listExecutorCapabilities(): ExecutorCapability[] {
    const now = Date.now();
    if (
      this.fleetCache !== null &&
      now - this.fleetCache.atMs < TaskEngine.FLEET_CACHE_TTL_MS
    ) {
      return this.fleetCache.fleet;
    }
    const out: ExecutorCapability[] = [];
    let config: ParleyConfig = {};
    try {
      config = this.readParleyConfig();
    } catch {
      /* use empty config for PATH detection */
    }
    const localVendors = this.localAdvertisedVendors(config);
    // Daemon's own managed mirrors count for warm-clone preference (#318).
    const localHeld = listHeldMirrorRepoKeys(this.paths.clones);
    out.push({
      name: LOCAL_EXECUTOR_ID,
      vendors: localVendors,
      online: true, // this process is always "online"
      isLocal: true,
      last_completed_at: null,
      ...(localHeld.length > 0 ? { held_mirrors: localHeld } : {}),
    });

    for (const row of listRunners(this.db)) {
      const caps = this.parseRunnerCapabilities(row.capabilities);
      const vendors = caps.vendors.map((v) => v.id);
      const online = this.isRunnerOnline(row.name, row.last_seen);
      const unreachable = parseUnreachableRepos(row.unreachable_repos);
      const held = Array.isArray(caps.held_mirrors)
        ? caps.held_mirrors.filter(
            (k): k is string => typeof k === "string" && k !== "",
          )
        : [];
      out.push({
        name: row.name,
        vendors,
        online,
        isLocal: false,
        last_completed_at: row.last_completed_at ?? null,
        unreachable_repos:
          Object.keys(unreachable).length > 0 ? unreachable : undefined,
        ...(held.length > 0 ? { held_mirrors: held } : {}),
      });
    }
    this.fleetCache = { atMs: now, fleet: out };
    return out;
  }

  private invalidateFleetCache(): void {
    this.fleetCache = null;
  }

  /**
   * Vendors this daemon host can run: PATH bins (detectHarnesses) ∩ loaded
   * adapters, plus non-builtin plugin adapters present in the registry.
   */
  private localAdvertisedVendors(config: ParleyConfig): string[] {
    const { found, problems } = detectHarnessesDetailed(config, process.env);
    this.binProblems = problems;
    const detected = new Set(found);
    for (const id of this.adapters.keys()) {
      // Plugin / free-form adapters are a capability signal even without a bin.
      if (!detected.has(id)) {
        // Only auto-include when it's not a builtin that simply isn't on PATH.
        // Builtins without a bin are not advertised (same as fingerprint).
        const builtins = new Set([
          "claude",
          "cline",
          "codex",
          "cursor",
          "fake",
          "antigravity",
          "goose",
          "grok",
          "hermes",
          "kilo",
          "kimi",
          "openclaw",
          "opencode",
          "openhands",
          "pi",
        ]);
        if (!builtins.has(id)) detected.add(id);
      }
    }
    const ordered: string[] = [];
    for (const id of this.adapters.keys()) {
      if (detected.has(id)) ordered.push(id);
    }
    return ordered;
  }

  private parseRunnerCapabilities(raw: string): RunnerCapabilities {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { vendors?: unknown }).vendors)
      ) {
        const caps = parsed as RunnerCapabilities;
        // Normalize held_mirrors to string[] when present; drop malformed
        // shapes so fleet ranking never calls `.includes` on a non-array.
        if (Array.isArray(caps.held_mirrors)) {
          caps.held_mirrors = caps.held_mirrors.filter(
            (k): k is string => typeof k === "string" && k !== "",
          );
        } else {
          delete caps.held_mirrors;
        }
        return caps;
      }
    } catch {
      /* fall through */
    }
    return { vendors: [] };
  }

  // ---------------------------------------------------------------------------
  // Managed clones list / prune (#318)
  // ---------------------------------------------------------------------------

  /**
   * Live (non-terminal) task references for clones list/prune.
   * Keys + raw fetch URLs/paths so path-origin mirrors stay "used" mid-task.
   */
  private liveMirrorUsage(): LiveMirrorUsage {
    const repoKeys = new Set<string>();
    const refs = new Set<string>();
    for (const t of listTasks(this.db)) {
      if (isTerminalState(t.state)) continue;
      if (t.repo_key !== null && t.repo_key !== "") repoKeys.add(t.repo_key);
      if (t.repo_fetch_url !== null && t.repo_fetch_url !== "") {
        refs.add(t.repo_fetch_url);
      }
      if (t.repo !== null && t.repo !== "") refs.add(t.repo);
    }
    return { repoKeys, refs };
  }

  /** `GET /clones` — list managed mirrors with sizes and used flags. */
  listClones(): ManagedCloneInfo[] {
    return listManagedClones(this.paths.clones, this.liveMirrorUsage());
  }

  /**
   * `POST /clones/prune` — remove unused mirrors only. Never auto-called.
   * Returns removed + kept inventories after the walk.
   */
  pruneClones(): { removed: ManagedCloneInfo[]; kept: ManagedCloneInfo[] } {
    return pruneUnusedClones(this.paths.clones, this.liveMirrorUsage());
  }

  private isRunnerOnline(name: string, lastSeenIso: string): boolean {
    if (this.runnerOnlineProbe !== null) {
      return this.runnerOnlineProbe(name);
    }
    // Fallback without probe: treat recent last_seen as online (50s grace).
    const last = Date.parse(lastSeenIso);
    if (!Number.isFinite(last)) return false;
    return Date.now() - last <= 50_000;
  }

  /**
   * Arm an in-memory timer that fires at absolute `deadlineMs` (or immediately
   * if already past). The durable source of truth is `routing_deadline_at`.
   */
  private armRoutingTimeout(taskId: string, vendor: string, deadlineMs: number): void {
    this.clearRoutingTimeout(taskId);
    if (this.shuttingDown) return;
    const delay = Math.max(0, deadlineMs - Date.now());
    const timer = setTimeout(() => {
      this.routingTimeoutTimers.delete(taskId);
      if (this.shuttingDown) return;
      let task: TaskRow | undefined;
      try {
        task = getTask(this.db, taskId);
      } catch {
        // DB already closed (shutdown race on unref'd timer) — drop silently.
        return;
      }
      if (!task || task.state !== "pending") return;
      // Still remote-waiting if a deadline or queue_reason remains.
      if (task.routing_deadline_at === null && task.queue_reason === null) return;
      this.failRoutingTimeout(task);
    }, delay);
    timer.unref();
    this.routingTimeoutTimers.set(taskId, timer);
    void vendor; // retained for call-site clarity; diagnosis re-reads the row
  }

  private clearRoutingTimeout(taskId: string): void {
    const timer = this.routingTimeoutTimers.get(taskId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.routingTimeoutTimers.delete(taskId);
    }
  }

  /** Persist `queued` + `queued_at` and surface a `task.queued` transition. */
  private enqueueTask(taskId: string): void {
    const row = getTask(this.db, taskId);
    if (!row || isTerminalState(row.state)) return;
    if (row.state === "queued") return;
    this.taskTransitions.apply(taskId, "queued", {
      cause: "enqueue",
      fields: { queued_at: new Date().toISOString() },
    });
  }

  /**
   * True when every configured cap that applies to `task` has a free slot.
   * Counts DB slot-holders plus in-flight {@link admitted} prepares.
   */
  private canAdmit(task: TaskRow): boolean {
    // ADR-0019: panicked session ⇒ effective concurrency cap of 0.
    if (isPanickedSession(this.db, task.orchestrator_session_id)) {
      return false;
    }
    const caps = this.capsFor(task);
    if (caps.vendorMax === null && caps.profileMax === null) return true;

    if (caps.vendorMax !== null && task.vendor !== null) {
      const used = this.slotCountForVendor(task.vendor);
      if (used >= caps.vendorMax) return false;
    }
    if (caps.profileMax !== null && task.profile !== null) {
      const used = this.slotCountForProfile(task.profile);
      if (used >= caps.profileMax) return false;
    }
    return true;
  }

  private capsFor(task: TaskRow): {
    vendorMax: number | null;
    profileMax: number | null;
  } {
    let config: ParleyConfig;
    try {
      config = this.readParleyConfig();
    } catch {
      // Corrupt config: do not invent a cap (fail open to "no cap").
      return { vendorMax: null, profileMax: null };
    }
    const vendorMax =
      task.vendor !== null
        ? (config.vendors?.[task.vendor]?.maxConcurrent ?? null)
        : null;
    const profileMax =
      task.profile !== null
        ? (config.profiles?.[task.profile]?.maxConcurrent ?? null)
        : null;
    return {
      vendorMax: typeof vendorMax === "number" ? vendorMax : null,
      profileMax: typeof profileMax === "number" ? profileMax : null,
    };
  }

  private slotCountForVendor(vendor: string): number {
    let n = countSlotHoldingForVendor(this.db, vendor);
    for (const id of this.admitted) {
      const t = getTask(this.db, id);
      if (t && t.vendor === vendor && !SLOT_HOLDING_STATES.has(t.state)) n += 1;
    }
    return n;
  }

  private slotCountForProfile(profile: string): number {
    let n = countSlotHoldingForProfile(this.db, profile);
    for (const id of this.admitted) {
      const t = getTask(this.db, id);
      if (t && t.profile === profile && !SLOT_HOLDING_STATES.has(t.state)) n += 1;
    }
    return n;
  }

  /**
   * Which configured caps currently lack a free slot for `task` (#171).
   * Returns a stable string like `vendor:fake`, `profile:deep`, or
   * `vendor:fake+profile:deep`. Null when nothing is blocking (or no caps).
   */
  blockingCapFor(task: TaskRow): string | null {
    if (task.state !== "queued") return null;
    const caps = this.capsFor(task);
    const parts: string[] = [];
    if (caps.vendorMax !== null && task.vendor !== null) {
      if (this.slotCountForVendor(task.vendor) >= caps.vendorMax) {
        parts.push(`vendor:${task.vendor}`);
      }
    }
    if (caps.profileMax !== null && task.profile !== null) {
      if (this.slotCountForProfile(task.profile) >= caps.profileMax) {
        parts.push(`profile:${task.profile}`);
      }
    }
    // If nothing is full right now (race / about to drain), still name the
    // configured caps so the UI has something to show.
    if (parts.length === 0) {
      if (caps.vendorMax !== null && task.vendor !== null) {
        parts.push(`vendor:${task.vendor}`);
      } else if (caps.profileMax !== null && task.profile !== null) {
        parts.push(`profile:${task.profile}`);
      }
    }
    return parts.length > 0 ? parts.join("+") : null;
  }

  /**
   * Effective `maxConcurrent` for the cap(s) named by {@link blockingCapFor}
   * (#350). When multiple caps join with `+`, the tighter (min) value. Null
   * when not queued or no numeric cap is configured.
   */
  maxConcurrentFor(task: TaskRow): number | null {
    if (task.state !== "queued") return null;
    const blocking = this.blockingCapFor(task);
    if (blocking === null) return null;
    const caps = this.capsFor(task);
    let max: number | null = null;
    for (const part of blocking.split("+")) {
      let v: number | null = null;
      if (part.startsWith("vendor:")) v = caps.vendorMax;
      else if (part.startsWith("profile:")) v = caps.profileMax;
      if (typeof v === "number") max = max === null ? v : Math.min(max, v);
    }
    return max;
  }

  /**
   * 1-based FIFO position among queued peers for the primary blocking cap
   * (#171). Null when not queued.
   */
  queuePositionFor(task: TaskRow): number | null {
    if (task.state !== "queued") return null;
    const queued = listQueuedTasks(this.db);
    const caps = this.capsFor(task);
    const peers = queued.filter((t) => {
      if (caps.vendorMax !== null && task.vendor !== null) {
        return t.vendor === task.vendor;
      }
      if (caps.profileMax !== null && task.profile !== null) {
        return t.profile === task.profile;
      }
      // No cap configured (should not stay queued) — treat all queued as peers.
      return true;
    });
    const idx = peers.findIndex((t) => t.id === task.id);
    return idx === -1 ? null : idx + 1;
  }

  /**
   * Enrich a task row with computed queue observability fields (#171 / #350).
   * Safe for non-queued tasks (fields null).
   */
  withQueueInfo(task: TaskRow): TaskRow & {
    queue_position: number | null;
    blocking_cap: string | null;
    max_concurrent: number | null;
  } {
    return {
      ...task,
      queue_position: this.queuePositionFor(task),
      blocking_cap: this.blockingCapFor(task),
      max_concurrent: this.maxConcurrentFor(task),
    };
  }

  /**
   * Accept an in-process claim (#312): reserve a concurrency slot and kick off
   * the existing spawn path for `task`. Host callback for
   * {@link InProcessExecutor} (`executeClaimed`).
   */
  private admitAndStart(task: TaskRow): void {
    if (this.admitted.has(task.id)) return;
    if (isTerminalState(task.state)) return;
    this.admitted.add(task.id);
    // The child may stall and acquire new answer-resume ownership before this
    // admission settles. Cleanup must release only this admission's token.
    const releaseWorkspace = this.spawnWorkspaceReservations.get(task.id);
    void this.startAdmittedTask(task).catch((err: unknown) => {
      this.admitted.delete(task.id);
      releaseWorkspace?.();
      if (!this.shuttingDown && this.db.isOpen) {
        this.fail(task.id, err instanceof WorkspaceReuseError
          ? err.message : `task runner crashed: ${String(err)}`);
      }
    }).finally(() => releaseWorkspace?.());
  }

  /**
   * True when `repoPath` exists and, when `expectedKey` is set, its origin
   * normalizes to that key. Used for same-host fast path (#318).
   */
  private localPathMatchesRepo(
    repoPath: string,
    expectedKey: string | null,
  ): boolean {
    if (!fs.existsSync(repoPath)) return false;
    try {
      if (!fs.statSync(repoPath).isDirectory()) return false;
    } catch {
      return false;
    }
    if (expectedKey === null || expectedKey === "") {
      // No-origin / unparseable: path existence is enough for the fast path.
      return true;
    }
    const identity = resolveRepoIdentity(repoPath);
    return identity.key === expectedKey;
  }

  /**
   * For placement=local tasks whose worktree was deferred (remote-daemon /
   * missing path), prepare a managed mirror + worktree before spawn (#318).
   * No-ops when the task already has a worktree (same-host fast path), is a
   * run-owned step (pre-materialized fan-out / linear workspace, ADR-0018),
   * or was never a worktree task (`--cwd` leaves `base_sha` null).
   */
  private ensureLocalMirrorWorkspace(task: TaskRow): TaskRow {
    if (task.worktree !== null && task.worktree !== "") return task;
    if (task.placement === "remote") return task;
    // Run-owned steps intentionally record worktree=null (run owns checkout).
    if (task.run_id !== null && task.run_id !== "") return task;
    // --cwd / non-worktree tasks: base_sha is never set at create.
    if (task.base_sha === null || task.base_sha === "") return task;
    if (task.repo === null) return task;
    // Already prepared this process (meta has local_mirror).
    const existingMeta = this.readRunnerMeta(task.id);
    if (
      existingMeta.local_mirror !== null &&
      existingMeta.local_mirror !== undefined &&
      task.cwd !== null &&
      fs.existsSync(task.cwd)
    ) {
      return task;
    }

    // If the local path is usable, cut the worktree from it (late fast path).
    if (this.localPathMatchesRepo(task.repo, task.repo_key)) {
      try {
        const info = createWorktree({
          repoRoot: task.repo,
          worktreesDir: this.paths.worktrees,
          taskId: task.id,
          name: task.name,
          baseRef: task.base_sha ?? existingMeta.base_ref ?? "HEAD",
        });
        const contexts = existingMeta.contexts;
        materializeContext(info.path, task.prompt ?? "", contexts);
        updateTask(this.db, task.id, {
          worktree: info.path,
          branch: info.branch,
          cwd: info.path,
          base_sha: info.baseSha,
        });
        return getTask(this.db, task.id) ?? task;
      } catch (err) {
        throw new ClaimGitError(
          "no_repo_source",
          `failed to create local worktree: ${errorMessage(err)}`,
        );
      }
    }

    // Mirror path: require fetch URL.
    if (task.repo_fetch_url === null || task.repo_fetch_url === "") {
      throw new ClaimGitError(
        "no_repo_source",
        `no repo source for task: missing repo_fetch_url and no local path at ${task.repo}`,
      );
    }

    const leaseLike: RunnerLeaseSpec = {
      task_id: task.id,
      name: task.name,
      prompt: task.prompt ?? "",
      vendor: task.vendor ?? "",
      model: task.model,
      effort: task.effort,
      profile: task.profile,
      sandbox: task.sandbox,
      network: task.network === 1,
      answer_timeout_ms: task.answer_timeout_ms ?? 0,
      report_schema: {},
      base_ref: existingMeta.base_ref,
      base_sha: task.base_sha,
      repo_key: task.repo_key ?? null,
      repo_fetch_url: task.repo_fetch_url,
      repo: task.repo,
      contexts: existingMeta.contexts,
      extra_args: [],
      env: {},
    };
    const prepared = prepareClaimRepo(leaseLike, {
      repos: {},
      clonesDir: this.paths.clones,
    });
    let info;
    try {
      info = createWorktree({
        repoRoot: prepared.repoLocal,
        worktreesDir: this.paths.worktrees,
        taskId: task.id,
        name: task.name,
        baseRef: prepared.baseRef,
      });
    } catch (err) {
      if (prepared.preflightPushed) {
        deleteRemoteBranchBestEffort(prepared.repoLocal, prepared.branch);
      }
      throw new ClaimGitError(
        "mirror_clone_failed",
        `failed to create worktree from mirror: ${errorMessage(err)}`,
      );
    }
    materializeContext(info.path, task.prompt ?? "", existingMeta.contexts);
    this.writeRunnerMeta(task.id, {
      contexts: existingMeta.contexts,
      base_ref: existingMeta.base_ref,
      local_mirror: {
        push_to_origin: prepared.pushToOrigin,
        repo_local: prepared.repoLocal,
        preflight_pushed: prepared.preflightPushed,
        source: prepared.source,
      },
    });
    // Invalidate fleet cache so warm-clone advertisement sees the new mirror.
    this.invalidateFleetCache();
    updateTask(this.db, task.id, {
      worktree: info.path,
      branch: info.branch,
      cwd: info.path,
      base_sha: prepared.baseRef,
    });
    return getTask(this.db, task.id) ?? task;
  }

  /**
   * Fail-path cleanup for local-mirror tasks: drop orphan preflight remote
   * branches and detach the worktree so the bare mirror can fetch again.
   * Success-path push is inline in `completeAcceptedReport` (this method is
   * fail-only — the old `ok===true` branch was unreachable dead code).
   */
  private cleanupFailedLocalMirror(task: TaskRow): void {
    const meta = this.readRunnerMeta(task.id);
    const mirror = meta.local_mirror;
    if (mirror === null || mirror === undefined) return;
    // Detach first: deleting the remote branch with `:refs/heads/<branch>`
    // also drops the mirror-local tracking ref, so detach cannot resolve HEAD
    // and the retained worktree becomes git-unusable for diagnosis (#318 MEDIUM-B).
    if (task.worktree !== null && task.worktree !== "") {
      detachWorktreeHead(task.worktree);
    }
    if (mirror.push_to_origin && mirror.preflight_pushed) {
      const branch = task.branch;
      if (branch !== null && branch !== "") {
        deleteRemoteBranchBestEffort(mirror.repo_local, branch);
      }
    }
  }

  /**
   * Start a previously-admitted task: re-validate resume freshness at dequeue,
   * then spawn via run / resumeFix / runFreshFix as appropriate.
   */
  private async startAdmittedTask(task: TaskRow): Promise<void> {
    const vendor = task.vendor;
    if (vendor === null || vendor === "") {
      this.admitted.delete(task.id);
      this.fail(task.id, "task has no vendor; cannot start");
      return;
    }
    const adapter = this.adapterForTask(task);
    if (!adapter) {
      this.admitted.delete(task.id);
      this.fail(task.id, retiredVendorMessage(vendor) ?? `unknown vendor: ${vendor}`);
      return;
    }

    // Claim-time mirror/workspace for deferred local placement (#318).
    // Only when worktree was deferred at create (base_sha set, worktree null).
    // `--cwd` tasks also have null worktree but no base_sha — leave alone.
    // Run-owned steps (run_id set) keep a pre-materialized cwd and intentionally
    // record worktree=null (ADR-0018); never cut a task-owned worktree for them.
    let live = task;
    if (
      (task.worktree === null || task.worktree === "") &&
      task.placement !== "remote" &&
      (task.run_id === null || task.run_id === "") &&
      task.base_sha !== null &&
      task.base_sha !== ""
    ) {
      try {
        live = this.ensureLocalMirrorWorkspace(task);
      } catch (err) {
        this.admitted.delete(task.id);
        const msg =
          err instanceof ClaimGitError
            ? err.message
            : err instanceof Error
              ? err.message
              : String(err);
        const errorCategory =
          err instanceof ClaimGitError
            ? JSON.stringify({
                kind: "git_auth",
                operation: gitAuthOperationForCode(err.code),
                code: err.code,
                repo_key: task.repo_key ?? null,
                runner: LOCAL_EXECUTOR_ID,
              } satisfies TaskErrorCategory)
            : null;
        this.fail(task.id, msg, {
          error_category: errorCategory,
        });
        return;
      }
    }

    // Template profiles never resume (#195) — treat any residual resumed=1 as fresh.
    const useTemplate = this.profileUsesLaunchTemplate(live.profile);

    if (live.parent_task_id !== null) {
      // Reserve before composing TASK.md or calling the adapter. A queued loser
      // must not overwrite the winner's brief while the liveness check yields.
      const releaseWorkspace = this.spawnWorkspaceReservations.get(live.id)
        ?? this.trackSpawnWorkspace(live.id, this.reserveAttemptChain(live.id));
      try {
        await this.assertAttemptChainGroupsEmpty(live.id, live.id);
        if (this.shuttingDown || !this.db.isOpen || this.cancelling.has(live.id) ||
            isTerminalState(getTask(this.db, live.id)!.state)) return;

        // Freshness at dequeue for resumed fix attempts (#171).
        if (!useTemplate && live.resumed === 1) {
          const parent = getTask(this.db, live.parent_task_id);
          if (!parent) {
            this.admitted.delete(live.id);
            this.fail(live.id, `parent task ${live.parent_task_id} is gone; cannot resume`);
            return;
          }
          try {
            this.assertResumeWindow(parent, vendor);
          } catch (err) {
            this.admitted.delete(live.id);
            this.fail(live.id, err instanceof Error ? err.message : String(err));
            return;
          }
          await this.resumeFix(live, adapter, live.prompt ?? "");
        } else {
          await this.runFreshFix(live, adapter, live.prompt ?? "");
        }
      } finally {
        releaseWorkspace();
      }
      return;
    }

    await this.run(live, adapter);
  }

  /**
   * Resolve the adapter for a task: registered adapter when present; for a
   * launch-template free-form vendor, a generic HTTP-channel adapter that
   * only supplies parseEvent/sessionId stubs (#195).
   */
  private adapterForTask(task: TaskRow): VendorAdapter | undefined {
    const vendor = task.vendor ?? "";
    const registered = this.adapters.get(vendor);
    if (registered) return registered;
    if (this.profileUsesLaunchTemplate(task.profile)) {
      return createGenericTemplateAdapter(vendor);
    }
    return undefined;
  }

  /**
   * Walk the durable FIFO queue and claim any task that now fits under its
   * caps (#171 / #312). Re-entrancy and the admit walk live on
   * {@link InProcessExecutor.drain} (#326); this wrapper is the engine entry
   * point used by onSlotFreed / restart.
   *
   * #333: no-op until {@link setHubPort} — admitting reaches hubFor() and must
   * not run pre-bind (constructor rearm → fail → onSlotFreed, or an early
   * routing-timeout timer). {@link start} catch-up drains after bind.
   */
  private drainConcurrencyQueue(): void {
    if (this.hubPort === null) return;
    this.localExecutor.drain();
  }

  /**
   * Run-engine drain (#237 / #238 / ADR-0017): re-evaluate every `running`
   * run after a task settles (or on restart). Advance is pure in
   * `run-engine.ts`; this method is the host.
   *
   * Engine edit surface (keep small — later issues touch this file):
   * - `onSlotFreed` → `drainConcurrencyQueue()` then `drainRuns()`
   * - `start()` (after setHubPort) → `drainRuns()` after the concurrency
   *   re-drain (restart recovery; never from the constructor — #333)
   * - both drains no-op while hubPort is null (pre-bind onSlotFreed deferral)
   * - this method: re-entrancy guard + real host (loadDefinition / onEnter /
   *   onRetry / taskOutcome) + error logging
   * - `actionRun(verb)` public API for gate verbs
   * - `completeAcceptedReport`: outcome blocked → failed; run deliverables
   *   recorded *before* the completed transition (#264)
   *
   * Spawn-time errors block the run (never auto-fail). Definition parse
   * failures mark the run `failed` (nobody can advance it).
   */
  private drainRuns(): void {
    // #333: onEnter/spawn from run advance also needs a bound hub; defer until
    // start() the same way concurrency drain does.
    if (this.hubPort === null) return;
    if (this.drainingRuns || this.shuttingDown || this.cancellingRuns.size > 0) return;
    this.drainingRuns = true;
    try {
      drainRuns(this.db, this.buildRunDrainHost());
    } catch (err) {
      // Must not break onSlotFreed after concurrency drain already ran —
      // but a silent swallow made advance bugs invisible for a day (#238).
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[parley] drainRuns failed: ${message}`);
      if (err instanceof Error && err.stack) {
        console.error(err.stack);
      }
    } finally {
      this.drainingRuns = false;
      // ADR-0019: emit run.* firehose edges + bump run event-id seqs so the
      // inbox can surface gates/blocks without touching updateRun.
      this.syncRunTransitions();
    }
  }

  /**
   * Diff run rows against {@link runSnapshots} and emit `run.*` transitions
   * (ADR-0019). Called after drainRuns / actionRun. Gates spawn nothing — they
   * become visible only through these edges (`node_entered` + `blocked`).
   */
  private syncRunTransitions(): void {
    let any = false;
    for (const run of listRuns(this.db)) {
      if (run.state === "blocked") {
        this.ensureRunBlockReason(run);
      } else if (
        run.state === "running" ||
        run.state === "completed" ||
        run.state === "failed" ||
        run.state === "cancelled"
      ) {
        // Clear stale gate/block reason when the run has left blocked.
        if (getRunBlockReason(this.db, run.id) !== null) {
          setRunBlockReason(this.db, run.id, null);
        }
      }
      const prev = this.runSnapshots.get(run.id);
      const next = {
        state: run.state,
        current_node: run.current_node,
        iteration: run.iteration,
      };
      if (prev === undefined) {
        // Brand-new run observed for the first time this process.
        if (run.current_node) {
          this.runTransitions.record(run.id, {
            event: "run.node_entered",
            state: run.state,
            node: run.current_node,
            iteration: run.iteration,
            cause: "run_advance",
          });
          any = true;
        }
        if (run.state !== "running") {
          this.runTransitions.record(run.id, {
            event: `run.${run.state}`,
            state: run.state,
            node: run.current_node,
            iteration: run.iteration,
            cause: "run_advance",
          });
          any = true;
        } else if (!run.current_node) {
          // Running with no node yet — still allocate a seq baseline via started.
          this.runTransitions.record(run.id, {
            event: "run.started",
            state: run.state,
            node: null,
            iteration: run.iteration,
            cause: "run_advance",
          });
          any = true;
        }
      } else {
        const nodeChanged =
          prev.current_node !== next.current_node ||
          prev.iteration !== next.iteration;
        if (nodeChanged && next.current_node) {
          this.runTransitions.record(run.id, {
            event: "run.node_entered",
            state: run.state,
            node: next.current_node,
            iteration: next.iteration,
            cause: "run_advance",
          });
          any = true;
        }
        if (prev.state !== next.state) {
          this.runTransitions.record(run.id, {
            event: `run.${next.state}`,
            state: next.state,
            node: next.current_node,
            iteration: next.iteration,
            cause: next.state === "blocked" ? "run_gate" : "run_advance",
          });
          any = true;
        } else if (
          // Re-block on the same node (e.g. re-enter gate after redirect) still
          // needs a fresh event-id seq so the inbox redelivers.
          next.state === "blocked" &&
          nodeChanged
        ) {
          this.runTransitions.record(run.id, {
            event: "run.blocked",
            state: "blocked",
            node: next.current_node,
            iteration: next.iteration,
            cause: "run_gate",
          });
          any = true;
        }
      }
      this.runSnapshots.set(run.id, next);
    }
    // Wake even when only snapshots updated without edges? record() already wakes.
    void any;
  }

  /**
   * Ensure a blocked run has a stored `block_reason` for the inbox.
   * Prefer the reason already written by run-engine at block time; if missing
   * (legacy / restart), backfill with {@link inferBlockReason} when the
   * definition loads. Never invent a gate from free-text error alone.
   */
  private ensureRunBlockReason(run: RunRow): void {
    if (getRunBlockReason(this.db, run.id) !== null) return;
    try {
      const def = this.buildRunDrainHost().loadDefinition(run);
      if (def === null) return;
      const reason = inferBlockReason(run, def);
      // Store even "unknown" so we do not re-infer every peek; inbox treats
      // only exact "gate" as unackable tier 1.
      setRunBlockReason(this.db, run.id, reason);
    } catch {
      // Definition unparseable — leave null ⇒ inbox treats as non-gate.
    }
  }

  /**
   * Host for {@link drainRuns} / {@link actionRunVerb}: resolve definitions
   * via two-layer discovery, spawn step tasks, report outcomes for policy.
   */
  private buildRunDrainHost(): RunDrainHost {
    return {
      loadDefinition: (run) => {
        return loadRunDefinition(this.db, run.id)?.definition ?? null;
      },
      runInputs: (run) => {
        const root = this.resolveRunWorkspaceRoot(run);
        return readRunInputs(root);
      },
      taskOutcome: (taskId) => {
        const task = getTask(this.db, taskId);
        if (!task || task.report === null) return null;
        const report = parseJsonColumn<Record<string, unknown>>(task.report);
        if (report === null) return null;
        return typeof report.outcome === "string" ? report.outcome : null;
      },
      onEnter: (args) => this.spawnStepTasks(args),
      onRetry: (args) =>
        this.spawnStepTasks({
          run: args.run,
          definition: args.definition,
          step: args.step,
          iteration: args.iteration,
          inputs: args.inputs,
          loopFills: {},
          retryPlans: args.plans,
        }),
    };
  }

  /**
   * Gate / block verbs (ADR-0017 / #238): approve, reject, redirect, finish.
   * Only legal on a `blocked` run. Returns the updated run or throws
   * {@link DelegateError} on unknown id / illegal verb.
   *
   * On success, emits `run.verb` **before** the consequent state-transition
   * events from {@link syncRunTransitions} (#360) — cause then effect, with
   * monotonic seq. Invalid verbs emit nothing.
   */
  actionRun(
    runId: string,
    request: GateVerbRequest,
  ): { run: RunRow; decision: unknown } {
    const existing = getRun(this.db, runId);
    if (existing === undefined) {
      throw new DelegateError(`no such run: ${runId}`);
    }
    // Capture hold site before mutation — verb event names the node/iteration
    // the verb applied to, not the post-verb cursor.
    const holdNode = existing.current_node;
    const holdIteration = existing.iteration;
    const holdState = existing.state;
    const orchSession = existing.orchestrator_session_id;
    const result = actionRunVerb(this.db, runId, this.buildRunDrainHost(), request);
    if (result === null) {
      throw new DelegateError(`no such run: ${runId}`);
    }
    if (result.decision.kind === "error") {
      // Validation failure — no stream event (#360).
      throw new DelegateError(result.decision.message);
    }
    // #360: verb event first (cause), then state edges (effect).
    this.runTransitions.record(runId, {
      event: RUN_GATE_VERB_EVENT,
      state: holdState,
      node: holdNode,
      iteration: holdIteration,
      verb: request.verb,
      orchestrator_session_id: orchSession,
      cause: "run_gate",
    });
    // Gate actioned → emit run.* edges + new event-id seq (supersedes the gate
    // inbox event without an ack — ADR-0019).
    this.syncRunTransitions();
    return { run: result.run, decision: result.decision };
  }

  /**
   * `parley run start` (ADR-0022 / #249): bind inputs, preflight, create
   * workspace, insert run, enter node 1. Returns as soon as phase 2 commits
   * (ADR-0008); observation is `parley watch` / `parley run status`.
   */
  startRun(request: {
    workflow: string;
    fileInputs?: Record<string, unknown> | null;
    flagInputs?: InputFlag[];
    baseRef?: string | null;
    cwd: string;
    orchestratorSessionId?: string | null;
  }): StartRunResult {
    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch (err) {
      throw new DelegateError(
        `config unreadable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const host = {
      ...this.buildRunDrainHost(),
      worktreesDir: this.paths.worktrees,
      runsDir: this.paths.runs,
      config,
      configPath: this.paths.config,
      // #284: wire selection read for run-start preflight so the advisory
      // line is not dead plumbing (same lazy-on-rejection contract as
      // resolveModelAllowlist / spawnStepTasks).
      readSelectedModel: (v: string) => {
        try {
          return this.adapters.get(v)?.readSelectedModel?.() ?? null;
        } catch {
          return null;
        }
      },
    };
    const result = startRunImpl(this.db, host, {
      workflow: request.workflow,
      fileInputs: request.fileInputs,
      flagInputs: request.flagInputs,
      baseRef: request.baseRef,
      cwd: request.cwd,
      home: this.paths.home,
      orchestratorSessionId: request.orchestratorSessionId,
    });
    if (result.kind === "ok" || (result.kind === "error" && result.run !== undefined)) {
      this.syncRunTransitions();
      this.drainRuns();
    }
    if (result.kind === "ok") {
      return {
        ...result,
        run: getRun(this.db, result.run.id) ?? result.run,
      };
    }
    return result;
  }

  /**
   * `parley run fork` (ADR-0017 / #242): new run from a **terminal** parent.
   * Never overlaps with redirect (live-only). Inputs frozen; steer is `note`.
   */
  forkRun(request: ForkRunRequest): ForkApplyResult {
    const host = {
      ...this.buildRunDrainHost(),
      worktreesDir: this.paths.worktrees,
      runsDir: this.paths.runs,
      resolveWorkspaceRoot: (run: RunRow) => this.resolveRunWorkspaceRoot(run),
    };
    const result = forkRun(this.db, host, request);
    if (result.kind === "error") {
      throw new DelegateError(result.message);
    }
    this.syncRunTransitions();
    // Entry may have spawned tasks — drain so any immediate settle advances.
    this.drainRuns();
    return {
      ...result.result,
      run: getRun(this.db, result.result.run.id) ?? result.result.run,
    };
  }

  /**
   * `parley run cancel` (ADR-0017 / #242): abandon a live run so it can be
   * forked. Cancels every non-terminal child task (kills vendor children),
   * then marks the run `cancelled`. Terminal runs are refused.
   */
  async cancelRun(runId: string): Promise<RunRow> {
    const existing = getRun(this.db, runId);
    if (existing === undefined) {
      throw new DelegateError(`no such run: ${runId}`);
    }
    // Hold run advancement while sibling tasks settle; otherwise cancellation
    // could enter the next step before every sibling's group has stopped.
    this.cancellingRuns.add(runId);
    try {
      const cancellable = listCancellableRunTasks(this.db, runId);
      const settledGroups = listTasksForRun(this.db, runId).filter((task) =>
        isTerminalState(task.state) && task.process_group_id !== null);
      const stops = await Promise.allSettled([...cancellable, ...settledGroups].map(async (task) => {
        try {
          if (isTerminalState(task.state)) await this.stopChild(task.id);
          else await this.cancel(task.id);
        } catch (err) {
          if (err instanceof DelegateError && this.db.isOpen) {
            const current = getTask(this.db, task.id);
            if (current && isTerminalState(current.state)) return;
          }
          this.appendTaskDiag(task.id, `process group stop failed: ${errorMessage(err)}`);
        }
      }));
      // All siblings have settled before the run hold can be released, even if
      // an unexpected per-task failure escaped the best-effort diagnostic path.
      const rejected = stops.find((result) => result.status === "rejected");
      if (rejected?.status === "rejected") throw rejected.reason;
      if (this.shuttingDown || !this.db.isOpen) {
        throw new DelegateError(`run ${runId} cancellation interrupted by daemon shutdown`);
      }
      const result = cancelRunRow(this.db, runId);
      if (result.kind === "error") throw new DelegateError(result.message);
      this.syncRunTransitions();
      return result.run;
    } finally {
      this.cancellingRuns.delete(runId);
      if (this.db.isOpen) this.drainRuns();
    }
  }

  /**
   * Spawn one or more tasks for a step enter / retry. Returns `{ error }` on
   * fixable failure so the run parks on `blocked` (never auto-fails).
   */
  private spawnStepTasks(args: {
    run: RunRow;
    definition: WorkflowDefinition;
    step: WorkflowStepNode;
    iteration: number;
    inputs: Record<string, unknown>;
    loopFills: Record<string, unknown>;
    note?: string | null;
    retryPlans?: readonly { slot: string | null; failedAttempts: number; retries: number }[];
  }): void | { error: string } {
    try {
      this.spawnStepTasksOrThrow(args);
      return;
    } catch (err) {
      const message =
        err instanceof StepConfigError || err instanceof DelegateError
          ? err.message
          : errorMessage(err);
      return { error: message };
    }
  }

  private spawnStepTasksOrThrow(args: {
    run: RunRow;
    definition: WorkflowDefinition;
    step: WorkflowStepNode;
    iteration: number;
    inputs: Record<string, unknown>;
    loopFills: Record<string, unknown>;
    note?: string | null;
    retryPlans?: readonly { slot: string | null; failedAttempts: number; retries: number }[];
  }): void {
    const { run, definition, step, iteration, inputs, note } = args;
    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch (err) {
      throw new DelegateError(`invalid config: ${errorMessage(err)}`);
    }

    // Which (slot) siblings to spawn.
    type Sibling = { slotId: string | null; retryIndex: number };
    const siblings: Sibling[] = [];

    if (args.retryPlans !== undefined && args.retryPlans.length > 0) {
      for (const plan of args.retryPlans) {
        siblings.push({
          slotId: plan.slot,
          retryIndex: plan.failedAttempts, // -rN for the next attempt
        });
      }
    } else if (step.slots !== undefined && Object.keys(step.slots).length > 0) {
      for (const slotId of Object.keys(step.slots)) {
        siblings.push({ slotId, retryIndex: 0 });
      }
    } else if (step.over !== undefined) {
      // Data fan-out: keys from the filled `over` input.
      const overValue = inputs[step.over];
      if (overValue === undefined) {
        throw new DelegateError(
          `data fan-out port "${step.over}" has no filled value on step ${step.id}`,
        );
      }
      if (Array.isArray(overValue)) {
        for (let i = 0; i < overValue.length; i++) {
          siblings.push({ slotId: String(i), retryIndex: 0 });
        }
      } else if (overValue !== null && typeof overValue === "object") {
        for (const key of Object.keys(overValue as Record<string, unknown>)) {
          siblings.push({ slotId: key, retryIndex: 0 });
        }
      } else {
        throw new DelegateError(
          `data fan-out port "${step.over}" is not a container on step ${step.id}`,
        );
      }
    } else {
      siblings.push({ slotId: null, retryIndex: 0 });
    }

    if (siblings.length === 0) {
      throw new DelegateError(`step ${step.id} resolved zero tasks to spawn`);
    }

    // Workspace root for the run (must already exist from run start).
    const workspaceRoot = this.resolveRunWorkspaceRoot(run);
    if (workspaceRoot === null) {
      throw new DelegateError(
        `run ${run.id} has no workspace on disk (start the run first, or workspace was removed)`,
      );
    }

    const isFanOut = siblings.length > 1 || step.over !== undefined || step.slots !== undefined;

    // Run-owned steps share one repo path — resolve identity once (not per sibling).
    const runIdentity =
      run.repo !== null && run.repo !== ""
        ? resolveRepoIdentity(run.repo)
        : { key: null, fetchUrl: null };

    for (const sib of siblings) {
      const slot =
        sib.slotId !== null && step.slots !== undefined
          ? step.slots[sib.slotId]
          : null;
      const resolved = resolveStepExecution({
        step,
        slot: slot ?? null,
        slotId: sib.slotId,
        config,
        configPath: this.paths.config,
        // #284: wire selection read for run/workflow spawn so the advisory
        // line is not dead plumbing (same lazy-on-rejection contract as
        // resolveModelAllowlist — no disk I/O on the success path).
        readSelectedModel: (v) => {
          try {
            return this.adapters.get(v)?.readSelectedModel?.() ?? null;
          } catch {
            return null;
          }
        },
      });

      // Per-sibling input: data fan-out peels one element.
      const siblingInputs = { ...inputs };
      if (step.over !== undefined && sib.slotId !== null) {
        const container = inputs[step.over];
        if (Array.isArray(container)) {
          const idx = Number(sib.slotId);
          if (Number.isInteger(idx)) siblingInputs[step.over] = container[idx];
        } else if (container !== null && typeof container === "object") {
          siblingInputs[step.over] = (container as Record<string, unknown>)[sib.slotId];
        }
      }

      const address = formatStepAddress({
        node: step.id,
        iteration,
        slot: sib.slotId,
        retry: sib.retryIndex > 0 ? sib.retryIndex : null,
      });

      // Materialize inputs + compose body.
      const portSpecs: InputPortValue[] = [];
      for (const [name, port] of Object.entries(step.in)) {
        if (!(name in siblingInputs)) continue;
        portSpecs.push({
          name,
          type: port.type,
          value: siblingInputs[name],
        });
      }
      const materialized = materializeInputs({
        workspaceRoot,
        address,
        inputs: portSpecs,
      });
      const renderEntries: RenderInputEntry[] = materialized.ports.map((p) => ({
        name: p.port,
        type: p.type,
        value: siblingInputs[p.port],
        materializationPath: p.missingReferent ? undefined : p.relativePath,
        missingReferent: p.missingReferent,
      }));
      // Also render scalars that were not file-materialized as paths.
      for (const [name, port] of Object.entries(step.in)) {
        if (!(name in siblingInputs)) continue;
        if (renderEntries.some((e) => e.name === name)) continue;
        renderEntries.push({
          name,
          type: port.type,
          value: siblingInputs[name],
        });
      }
      const inputsSection = renderInputsSection(renderEntries);
      const snapshot = loadRunDefinition(this.db, run.id);
      if (snapshot === null) {
        throw new DelegateError(
          `run ${run.id} has no definition snapshot; cannot compose step ${step.id}`,
        );
      }
      const nodePrompt = snapshotNodePrompt(snapshot, step);
      if (nodePrompt === null) {
        throw new PromptPathError(
          `node prompt missing from snapshot: ${step.id}`,
        );
      }
      const slotAppend =
        sib.slotId !== null
          ? snapshotSlotAppend(snapshot, step.id, sib.slotId)
          : null;
      const body = composeStepBody({
        workflowPrompt: snapshot.prompts.workflow,
        nodePrompt,
        slotAppend,
        orchestratorNote: note ?? null,
        inputsSection,
      });

      const outPorts: Record<string, OutputPortSpec> = {};
      for (const [name, port] of Object.entries(step.out)) {
        outPorts[name] = { type: port.type, bounds: port.bounds };
      }
      const reportSchema = generateReportSchema(outPorts);

      // Allocate the task id before resolving the workspace. Isolated sibling
      // paths embed the task id, and for writable fan-out resolve is not pure
      // — it creates a worktree and cuts a branch named from the *address*.
      // Resolving once under a provisional id (`"pending"`) then again under
      // the real id collides on that branch (#265).
      const id = nextTaskId(this.db);

      // Resolve per-task cwd (shared run workspace or isolated sibling).
      // Run-owned tasks always record worktree/branch null (ADR-0018): the
      // run owns the checkout, so per-task auto-remove must not fire.
      let cwd = workspaceRoot;
      const worktree: string | null = null;
      const branch: string | null = null;
      let baseSha: string | null = null;
      if (run.workspace === "repo" && run.repo !== null) {
        try {
          const stepWs = resolveStepWorkspace({
            repoRoot: run.repo,
            worktreesDir: this.paths.worktrees,
            runId: run.id,
            runCheckoutPath: workspaceRoot,
            runBranch: runBranchName(run.id, run.workflow),
            taskId: id,
            address,
            sandbox: resolved.sandbox,
            fanOut: isFanOut,
          });
          cwd = stepWs.path;
          baseSha = stepWs.baseSha;
        } catch (err) {
          // Writable fan-out creation is required; surface the git error.
          // Linear / read-only paths only read the run checkout — fall back.
          if (isFanOut && resolved.sandbox !== "read-only") {
            throw new DelegateError(
              `failed to create sibling workspace for ${address}: ${errorMessage(err)}`,
            );
          }
          cwd = workspaceRoot;
        }
      } else if (run.workspace === "scratch") {
        try {
          const stepWs = resolveScratchStepWorkspace({
            runsDir: this.paths.runs,
            runId: run.id,
            runWorkspacePath: workspaceRoot,
            address,
            sandbox: resolved.sandbox,
            fanOut: isFanOut,
          });
          cwd = stepWs.path;
        } catch {
          cwd = workspaceRoot;
        }
      }

      const row = insertTask(this.db, {
        id,
        name: null,
        vendor: resolved.vendor,
        model: resolved.model,
        effort: resolved.effort,
        profile: resolved.profile,
        repo: run.repo,
        repo_key: runIdentity.key,
        repo_fetch_url: runIdentity.fetchUrl,
        cwd,
        prompt: body,
        orchestrator_session_id: run.orchestrator_session_id,
        worktree,
        branch,
        base_sha: baseSha,
        sandbox: resolved.sandbox,
        network: resolved.network,
        answer_timeout_ms: null,
        report_schema: JSON.stringify(reportSchema),
        size: null,
        difficulty: null,
        type: step.task_type ?? definition.type ?? "other",
        run_id: run.id,
        node: step.id,
        iteration,
        slot: sib.slotId,
        // Run-owned steps always execute in the pre-materialized workspace (#315).
        placement: "local",
      });

      // #312 / #315: placement=local → InProcessExecutor only.
      this.dispatchClaim(row);
    }
  }

  /**
   * Absolute path of the run's primary workspace, or null when missing.
   * `repo` mode: worktrees/<repo>/<runId>; `scratch`: runs/<runId>.
   */
  private resolveRunWorkspaceRoot(run: RunRow): string | null {
    if (run.workspace === "scratch") {
      const p = runScratchPath(this.paths.runs, run.id);
      return fs.existsSync(p) ? p : null;
    }
    if (run.repo === null || run.repo === "") return null;
    const p = runCheckoutPath(this.paths.worktrees, run.repo, run.id);
    return fs.existsSync(p) ? p : null;
  }

    /** Fresh run: spawn the vendor child via `prepare` (or template) and pump until exit. */
  private async run(task: TaskRow, adapter: VendorAdapter, releaseWorkspace?: () => void): Promise<void> {
    const prompt = this.initialPrompt(task, adapter);
    const plan = this.profileUsesLaunchTemplate(task.profile)
      ? this.buildTemplatePlan(task, prompt)
      : this.applyVendorConfig(task, await adapter.prepare({ ...this.buildSpec(task), prompt }, this.hubFor(task.id)));
    await this.runChild(task, adapter, plan, prompt, {
      started_at: new Date().toISOString(),
    }, releaseWorkspace);
  }

  /**
   * Resume a stalled task (spec §2): respawn via the adapter's `resume()` with
   * the persisted vendor session id; the orchestrator's answer is the resume
   * prompt, delivered to the child as the conversation's continuation.
   * `started_at` is kept from the original run.
   */
  private async resume(task: TaskRow, adapter: VendorAdapter, answer: string, releaseWorkspace?: () => void): Promise<void> {
    const prompt = this.resumePrompt(task, adapter, answer);
    const spec: TaskSpec = { ...this.buildSpec(task), prompt };
    const plan = this.applyVendorConfig(task, await adapter.resume(spec, this.hubFor(task.id)));
    await this.runChild(task, adapter, plan, prompt, {
      // Kept from the original run; stamped here only if that never happened.
      ...(task.started_at === null ? { started_at: new Date().toISOString() } : {}),
    }, releaseWorkspace);
  }

  /**
   * Resume a fix attempt (#152): respawn via the adapter's `resume()` with the
   * parent's vendor session (already seeded on the row) and the fix brief as
   * the continuation prompt. Fresh `started_at` — a fix is a new attempt.
   */
  private async resumeFix(task: TaskRow, adapter: VendorAdapter, fixBrief: string): Promise<void> {
    const prompt = this.fixResumePrompt(task, adapter, fixBrief);
    const spec: TaskSpec = { ...this.buildSpec(task), prompt };
    const plan = this.applyVendorConfig(task, await adapter.resume(spec, this.hubFor(task.id)));
    await this.runChild(task, adapter, plan, prompt, {
      started_at: new Date().toISOString(),
    });
  }

  /**
   * Fresh fix attempt (#158): blank session via `prepare()`, daemon-composed
   * opening context (original brief + attempt history + fix request) behind
   * the channel-matched preamble.
   */
  private async runFreshFix(
    task: TaskRow,
    adapter: VendorAdapter,
    fixBrief: string,
  ): Promise<void> {
    const prompt = this.freshFixPrompt(task, adapter, fixBrief);
    const plan = this.profileUsesLaunchTemplate(task.profile)
      ? this.buildTemplatePlan(task, prompt)
      : this.applyVendorConfig(
          task,
          await adapter.prepare({ ...this.buildSpec(task), prompt }, this.hubFor(task.id)),
        );
    await this.runChild(task, adapter, plan, prompt, {
      started_at: new Date().toISOString(),
    });
  }

  /**
   * Build a spawn plan from a profile's launch template (#195 / ADR-0015).
   * Replaces adapter argv composition entirely. Parley still owns env merge,
   * posture env, cwd, and (via runChild) hub injection + child-channel teaching.
   * `$VAR` / `$PROMPT` expand against the merged env + assembled prompt.
   */
  private buildTemplatePlan(task: TaskRow, prompt: string): SpawnPlan {
    let config: ParleyConfig;
    try {
      config = readConfig(this.paths.config);
    } catch (err) {
      throw new Error(`config: ${errorMessage(err)}`);
    }
    const profileName = task.profile;
    const profileCfg =
      profileName !== null ? config.profiles?.[profileName] : undefined;
    if (!profileHasLaunchTemplate(profileCfg) || profileCfg?.template === undefined) {
      throw new Error(
        `profile ${profileName ?? "(none)"} has no launch template at spawn`,
      );
    }
    const vendorId = task.vendor ?? "";
    const vendorCfg = config.vendors?.[vendorId];
    // Env merge order matches applyVendorConfig: plan base < vendor < profile.
    // Posture is exposed for expansion / child visibility (adapters map it
    // themselves; templates have no adapter mapping).
    const planEnv: Record<string, string> = {
      PARLEY_SANDBOX: task.sandbox,
      PARLEY_NETWORK: task.network === 1 ? "1" : "0",
      ...(vendorCfg?.env ?? {}),
      ...(profileCfg.env ?? {}),
    };
    // Hub vars are also injected in runChild; include them here so $PARLEY_*
    // expands correctly when the template references them.
    let hubUrl = "";
    try {
      hubUrl = this.hubBaseUrl();
    } catch {
      /* hub port not ready — expansion leaves them empty; runChild still injects */
    }
    const expandEnv: Record<string, string> = {
      ...planEnv,
      ...(hubUrl !== ""
        ? { PARLEY_HUB_URL: hubUrl, PARLEY_TASK_ID: task.id }
        : { PARLEY_TASK_ID: task.id }),
      PROMPT: prompt,
    };
    const argv = expandLaunchTemplate(profileCfg.template, expandEnv);
    if (argv.length === 0 || argv[0] === "") {
      throw new Error(
        `launch template for profile ${profileName} produced an empty argv`,
      );
    }
    return {
      argv,
      env: planEnv,
      files: [],
      cwd: task.cwd ?? process.cwd(),
    };
  }

  /**
   * Resume prompt for a fix attempt: re-teach the protocol, then deliver the
   * fix brief as the conversation's continuation.
   */
  private fixResumePrompt(task: TaskRow, adapter: VendorAdapter, fixBrief: string): string {
    // Large continuations have the same per-argument OS ceiling as fresh fixes.
    // Restore the brief and inherited files at spawn, even for small requests,
    // so a queued attempt reads its own context in a shared workspace.
    const large = Buffer.byteLength(fixBrief) > 32 * 1024;
    materializeContext(task.cwd ?? process.cwd(), fixBrief, this.readRunnerMeta(task.id).contexts);
    return [
      this.buildPreamble(task, adapter),
      "",
      "---",
      "",
      "The orchestrator is requesting a fix on the previous attempt:",
      "",
      large ? "Read the full fix request in `.parley/TASK.md`." : fixBrief,
      "",
      "Continue from the prior session context and finish by calling `submit_report`.",
    ].join("\n");
  }

  /**
   * Fresh-fix prompt (#397): channel-matched preamble pointing at the on-disk
   * composed body (original brief → attempt history → fix request). The new
   * row is already inserted, so exclude it from history (its report is empty).
   */
  private freshFixPrompt(task: TaskRow, adapter: VendorAdapter, fixBrief: string): string {
    const parentId = task.parent_task_id;
    const chain =
      parentId !== null
        ? collectAttemptChain(listTasks(this.db), parentId).filter((t) => t.id !== task.id)
        : [];
    const body = composeFreshFixBody(chain, fixBrief);
    materializeContext(task.cwd ?? process.cwd(), body, this.readRunnerMeta(task.id).contexts);
    return this.buildPreamble(task, adapter);
  }

  /** Spawn a planned vendor child and pump its stream until exit. */
  private async runChild(
    task: TaskRow,
    adapter: VendorAdapter,
    plan: SpawnPlan,
    /** Exact prompt string in argv — elided as `"<prompt>"` in launch_command. */
    prompt: string,
    onSpawn: TaskDataPatch,
    reservedWorkspace?: () => void,
  ): Promise<void> {
    // `cancel` may have landed while the adapter was preparing; don't spawn a
    // child for an already-terminal task.
    if (this.shuttingDown || !this.db.isOpen) {
      this.admitted.delete(task.id);
      return;
    }
    const beforeSpawn = getTask(this.db, task.id);
    if (!beforeSpawn || isTerminalState(beforeSpawn.state) || this.shuttingDown || this.cancelling.has(task.id)) {
      this.admitted.delete(task.id);
      this.drainConcurrencyQueue();
      return;
    }

    const releaseWorkspace = reservedWorkspace ?? this.spawnWorkspaceReservations.get(task.id);
    let child: ChildProcessByStdio<null, Readable, Readable>;
    let rawLog: fs.WriteStream;
    let stderrLog: fs.WriteStream;
    let diagLog: fs.WriteStream;
    try {
      if (beforeSpawn.process_group_id !== null) {
        const pgid = beforeSpawn.process_group_id;
        if ((await liveGroupPids(pgid))?.length !== 0) {
          throw new DelegateError(`task ${task.id}: process group ${pgid} still has live members; cannot respawn`);
        }
        this.forgetGroup(task.id, pgid);
      }
      // Async group checks may overlap a cancellation or shutdown.
      if (this.shuttingDown || !this.db.isOpen || this.cancelling.has(task.id) ||
          isTerminalState(getTask(this.db, task.id)!.state)) {
        this.admitted.delete(task.id);
        return;
      }

      const currentGroup = getTask(this.db, task.id)!.process_group_id;
      if (currentGroup !== null) {
        // Another resume may have spawned during an asynchronous group check.
        // Never replace a persisted group that has not been observed empty.
        throw new DelegateError(`task ${task.id}: process group ${currentGroup} has not been observed empty; cannot respawn`);
      }

      if (task.vendor === "opencode" && !task.session_id && !this.profileUsesLaunchTemplate(task.profile)) {
        setOpencodeChainSession(this.db, task.id);
      }

      // Engine-side hub injection for every adapter (ADR-0011): children reach
      // the REST/CLI fallback via these, independent of MCP config quality.
      const hubUrl = this.hubBaseUrl();
      const planEnv: Record<string, string> = {
        ...plan.env,
        PARLEY_HUB_URL: hubUrl,
        PARLEY_TASK_ID: task.id,
      };
      // #154: record the final spawn argv (prompt elided) + cwd + env *names*
      // only. Spawn-per-turn vendors append one entry per spawn.
      const launchEntry = captureLaunchCommand(plan, prompt, planEnv);
      const launch_command = appendLaunchCommand(beforeSpawn.launch_command, launchEntry);
      // Materialize alongside other `.parley/` context so a subprocess that loses
      // env can still find the hub. Worktrees already git-exclude `/.parley/`.
      try {
        materializeChildHub(plan.cwd, hubUrl, task.id);
      } catch (err) {
        console.error(
          `task ${task.id}: failed to materialize .parley/child.json: ${errorMessage(err)}`,
        );
      }

      // Git-exclude vendor plumbing before writing it so the child can never
      // stage secrets / MCP bridge scripts:
      //  - parley worktree → worktree-private exclude (never touches source repo)
      //  - --cwd inside a git repo → that repo's local .git/info/exclude (#286)
      //  - --cwd outside git → skip silently
      if (plan.files.length > 0) {
        const relPaths = plan.files.map((file) => file.path);
        try {
          if (task.worktree !== null) {
            excludeMaterializedFiles(task.worktree, relPaths);
          } else {
            excludeMaterializedFilesInCwdRepo(plan.cwd, relPaths);
          }
        } catch (err) {
          // Best-effort: a git failure here must not stop the task from running —
          // but it leaves plumbing visible as untracked (blocking auto-remove of
          // an untouched worktree), so record it in the daemon log, don't hide it.
          console.error(
            `task ${task.id}: failed to git-exclude vendor files in ${
              task.worktree ?? plan.cwd
            }: ${errorMessage(err)}`,
          );
        }
      }

      writeMaterializedFiles(plan.cwd, plan.files);

      const logDir = taskLogDir(this.paths, task.id);
      fs.mkdirSync(logDir, { recursive: true });
      rawLog = fs.createWriteStream(path.join(logDir, "vendor.jsonl"), { flags: "a" });
      stderrLog = fs.createWriteStream(path.join(logDir, "stderr.log"), { flags: "a" });
      // Distilled, greppable trail of adapter-tagged diagnostics (see
      // VENDOR_DIAG_PREFIX) — separate from the untouched raw stream so a human
      // or the orchestrator troubleshooting parley itself doesn't have to read
      // the full vendor.jsonl to find e.g. a vendor approval gate silently
      // cancelling submit_report/ask_orchestrator.
      diagLog = fs.createWriteStream(path.join(logDir, "diag.log"), { flags: "a" });
      // Spawn-time adapter diagnostics (#186) — preflight-probe findings and other
      // prepare-phase anomalies that have no stream event to ride on.
      for (const diag of plan.diagnostics ?? []) {
        diagLog.write(`${new Date().toISOString()} ${diag}\n`);
      }

      const [command, ...args] = plan.argv;
      if (!command) throw new Error(`adapter ${adapter.id} produced an empty argv`);
      // POSIX detached spawn makes this vendor the leader of its own process
      // group. Stop paths signal that group, containing ordinary descendants
      // without signalling the daemon or another task's vendor.
      child = spawn(command, args, {
        cwd: plan.cwd,
        env: task.vendor === "opencode"
          ? opencodeSpawnEnv(process.env, planEnv)
          : { ...process.env, ...planEnv },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      this.children.set(task.id, child);
      if (child.pid !== undefined) this.ownedGroups.set(child.pid, task.id);

      this.admitted.delete(task.id);
      // The child is live: `pending|queued → running` (fresh run) or
      // `stalled → running` (resume). Single published edge via transition module.
      this.taskTransitions.apply(task.id, "running", {
        cause: "spawn",
        fields: { ...onSpawn, process_group_id: child.pid ?? null, launch_command, queued_at: null },
      });
    } finally {
      releaseWorkspace?.();
    }

    const events: VendorEvent[] = [];
    let sessionId: string | undefined;
    let usage: Record<string, number> | undefined;
    // The most recent *fatal* error the vendor reported (codex `turn.failed`/
    // top-level `error`). Exit codes are often opaque (codex is 0/1 only), so a
    // child that dies without a report surfaces this as the failure detail.
    // Recoverable mid-run error items are deliberately not captured — the agent
    // may work past them, and a stale one would misattribute the failure.
    let lastError: string | undefined;
    // The most recent adapter-tagged diagnostic (VENDOR_DIAG_PREFIX) — kept
    // separately from `lastError` since it's non-fatal by construction, but
    // still worth carrying into the failure detail when the task ends without
    // a report and no fatal error explains why.
    let lastDiag: string | undefined;
    // Both output streams feed the adapter's parseEvent: several vendors put
    // load-bearing signal on stderr (hermes emits `session_id:` there, goose
    // warns about MCP-extension init failures, openclaw prints auth errors),
    // and a stdout-only feed silently loses it (adapter-validation-a/b docs,
    // #107). The raw records stay separate — stdout → vendor.jsonl, stderr →
    // stderr.log — so the durable logs are unchanged; only event extraction
    // sees both.
    const handleLine = (line: string, raw: fs.WriteStream): void => {
      // Raw stream is the durable record — stored untouched, unknown lines included.
      raw.write(`${line}\n`);
      if (this.shuttingDown || !this.db.isOpen) return;
      const lineEvents = adapter.parseEvent(line);
      if (lineEvents.length === 0) return;
      events.push(...lineEvents);

      const patch: TaskDataPatch = {};
      let usageChanged = false;
      for (const event of lineEvents) {
        if (event.kind === "session_meta" && event.usage !== undefined) {
          // Codex's `usage` is treated as a cumulative running total, so each
          // new object supersedes the prior one via shallow merge rather than
          // summing (docs/research/vendor-token-usage-coverage.md).
          usage = { ...usage, ...event.usage };
          usageChanged = true;
        }
        // #154: vendor-reported model/effort upgrade the resolved-at-spawn
        // values (source flips to `vendor`). Empty reports are ignored so we
        // never overwrite a known value with nothing.
        if (
          event.kind === "session_meta" &&
          (event.model !== undefined || event.effort !== undefined)
        ) {
          const row = getTask(this.db, task.id);
          if (event.model !== undefined) {
            const current: ResolvedTraceField = {
              value: row?.model ?? null,
              source: (row?.model_source as ResolvedTraceField["source"]) ?? null,
            };
            const upgraded = upgradeTraceField(current, event.model);
            if (upgraded.value !== current.value || upgraded.source !== current.source) {
              patch.model = upgraded.value;
              patch.model_source = upgraded.source;
            }
          }
          if (event.effort !== undefined) {
            const current: ResolvedTraceField = {
              value: row?.effort ?? null,
              source: (row?.effort_source as ResolvedTraceField["source"]) ?? null,
            };
            const upgraded = upgradeTraceField(current, event.effort);
            if (upgraded.value !== current.value || upgraded.source !== current.source) {
              patch.effort = upgraded.value;
              patch.effort_source = upgraded.source;
            }
          }
        }
        if (event.kind === "error" && event.fatal === true && event.text) {
          lastError = event.text;
        }
        if (event.kind === "error" && event.text?.startsWith(VENDOR_DIAG_PREFIX)) {
          lastDiag = event.text;
          diagLog.write(`${new Date().toISOString()} ${event.text}\n`);
        }
      }
      // Only re-extract when this line could have changed the answer.
      if (lineEvents.some((e) => e.kind === "session_meta" && e.session_id !== undefined)) {
        const found = adapter.sessionId(events);
        if (found !== undefined && found !== sessionId) {
          sessionId = found;
          patch.session_id = found;
        }
      }
      if (usageChanged && usage !== undefined) Object.assign(patch, this.usagePatch(usage));
      if (Object.keys(patch).length > 0) updateTask(this.db, task.id, patch);
    };
    const lines = readline.createInterface({ input: child.stdout });
    lines.on("line", (line) => handleLine(line, rawLog));
    const errLines = readline.createInterface({ input: child.stderr });
    errLines.on("line", (line) => handleLine(line, stderrLog));

    await new Promise<void>((resolve) => {
      // A resume replaces this task's entry in `children` — once that has
      // happened this child is stale (a stall's SIGTERM straggler) and its
      // exit is no longer a lifecycle event for the task.
      const isCurrentChild = (): boolean => this.children.get(task.id) === child;
      let settled = false;
      const closeStreams = (): void => {
        lines.close();
        errLines.close();
        rawLog.end();
        stderrLog.end();
        diagLog.end();
      };
      child.on("error", (err) => {
        // A spawn failure (bad binary → ENOENT) fails the task with a clear
        // error rather than hanging. `close` may or may not follow; guard once.
        if (settled) return;
        settled = true;
        const current = isCurrentChild();
        if (current) this.children.delete(task.id);
        closeStreams();
        if (!this.shuttingDown && current && !this.cancelling.has(task.id)) {
          // fail() promotes an already-accepted report to completed (#72).
          this.fail(task.id, `failed to spawn vendor child: ${errorMessage(err)}`);
        }
        resolve();
      });
      child.on("close", (code) => {
        if (child.pid !== undefined) {
          const pgid = child.pid;
          void this.observeClosedGroup(task.id, pgid).catch((err: unknown) => {
            this.appendTaskDiag(task.id, `process group exit check failed: ${errorMessage(err)}`);
          });
        }
        if (settled) return;
        settled = true;
        const current = isCurrentChild();
        if (current) this.children.delete(task.id);
        closeStreams();
        if (this.shuttingDown || !current || this.cancelling.has(task.id)) {
          // Daemon-initiated kill (db is closing) or a superseded child:
          // either way, not a task outcome.
          resolve();
          return;
        }
        // A child that died while blocked on ask_orchestrator leaves its parked
        // call behind — settle it so nothing leaks (the stall path has already
        // settled its own).
        this.settlePending(task.id, {
          error: "vendor child exited while its question was pending",
        });
        const row = getTask(this.db, task.id);
        if (row && !isSettledState(row.state)) {
          if (row.report !== null) {
            // Accepted report wins over exit status (#72): commit completed +
            // final accumulated usage atomically, then notify waiters.
            this.completeAcceptedReport(task.id, usage);
          } else {
            // `completed` strictly requires submit_report (spec §2): exit
            // without one is a failure, whatever the exit code says. A `stalled`
            // exit is the stall stopping the child, not a failure. Codex exit
            // codes are 0/1 only, so any `turn.failed`/`error` detail from the
            // stream is the real diagnosis — append it when present.
            let detail = `vendor child exited (code ${code ?? "?"}) without submitting a report`;
            if (lastError !== undefined) detail += `: ${lastError}`;
            // Surfaced even when a fatal error already explains the exit — a
            // vendor approval gate cancelling submit_report is often the reason
            // the report never landed even when the turn itself "succeeded".
            if (lastDiag !== undefined) detail += ` [${lastDiag}]`;
            this.fail(task.id, detail);
          }
        }
        // The child has exited, so a cleanly completed task's untouched worktree
        // is reclaimed; a failed/cancelled task retains its worktree and logs
        // for the orchestrator to diagnose (spec §6).
        this.maybeAutoRemoveWorktree(task.id);
        resolve();
      });
    });
  }
}
