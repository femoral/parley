import fs from "node:fs";
import path from "node:path";
import { resolveHome, VENDOR_DIAG_PREFIX, type TaskSpec } from "@useparley/core";

function pathSegment(identity: string): string {
  return encodeURIComponent(identity).replaceAll(".", "%2E");
}

/** Each spawning authority sweeps only its own chain namespace. */
export function opencodeChainsDir(home: string, runner?: TaskSpec["opencodeRunner"]): string {
  const vendor = path.join(home, "vendors", "opencode");
  return runner === undefined
    ? path.join(vendor, "chains")
    : path.join(vendor, "runners", pathSegment(runner.name), pathSegment(runner.daemonId), "chains");
}

export const OPENCODE_LEGACY_DIAG_PREFIX = `${VENDOR_DIAG_PREFIX} opencode legacy session:`;

export function opencodeLegacyDiagnostic(env: NodeJS.ProcessEnv): string {
  const database = env.OPENCODE_DB === undefined
    ? "shared default database"
    : `OPENCODE_DB=${env.OPENCODE_DB}`;
  return `${OPENCODE_LEGACY_DIAG_PREFIX} using ${database} for resume`;
}

export function opencodeDatabasePlan(
  task: TaskSpec,
  env: NodeJS.ProcessEnv,
  resume: boolean,
): { env: Record<string, string>; diagnostics: string[] } {
  // A fresh fix can create this chain's DB without migrating older sessions.
  if (resume && task.opencodeChainSession !== true) {
    return { env: {}, diagnostics: [opencodeLegacyDiagnostic(env)] };
  }
  const root = task.attemptRootId ?? task.id;
  const dir = path.join(
    opencodeChainsDir(task.parleyHome ?? resolveHome(env), task.opencodeRunner),
    pathSegment(root),
  );
  const db = path.join(dir, "opencode.db");
  fs.mkdirSync(dir, { recursive: true });
  // Refresh even on resumes: SQLite writes need not change the directory mtime.
  const now = new Date();
  fs.utimesSync(dir, now, now);
  return {
    env: { OPENCODE_DB: db },
    diagnostics: [
      `${VENDOR_DIAG_PREFIX} opencode OPENCODE_DB=${db} (verified on 1.18.32); if a future version ignores it, check OPENCODE_DB with opencode db path`,
    ],
  };
}

/** Override inherited values only when a database was explicitly selected. */
export function opencodeSpawnEnv(
  inherited: NodeJS.ProcessEnv,
  selected: Record<string, string>,
): NodeJS.ProcessEnv {
  return { ...inherited, ...selected };
}

export interface OpencodeDatabaseEntry {
  chain_root_id: string;
  directory: string;
  bytes: number;
}

function directoryBytes(dir: string): number {
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) bytes += directoryBytes(file);
    else if (entry.isFile()) bytes += fs.statSync(file).size;
  }
  return bytes;
}

/** Only an authoritative set of retained task roots can authorize removal. */
export function sweepOpencodeDatabases(
  home: string,
  retainedRoots: Iterable<string>,
  onError: (root: string | null, error: unknown) => void,
  options: { dryRun?: boolean; graceMs?: number; runner?: TaskSpec["opencodeRunner"] } = {},
): OpencodeDatabaseEntry[] {
  const chains = opencodeChainsDir(home, options.runner);
  const removed: OpencodeDatabaseEntry[] = [];
  if (!fs.existsSync(chains)) return removed;
  const retained = new Set(retainedRoots);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(chains, { withFileTypes: true });
  } catch (err) {
    // Enumeration is a sweep failure, not a failure of a particular chain.
    onError(null, err);
    return removed;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    let root: string;
    try {
      root = decodeURIComponent(entry.name);
    } catch {
      continue; // An unrecognized directory is not ours to delete.
    }
    if (retained.has(root)) continue;
    const directory = path.join(chains, entry.name);
    try {
      if (options.graceMs !== undefined && Date.now() - fs.statSync(directory).mtimeMs < options.graceMs) continue;
      const bytes = directoryBytes(directory);
      if (!options.dryRun) fs.rmSync(directory, { recursive: true, force: true });
      removed.push({ chain_root_id: root, directory, bytes });
    } catch (err) {
      onError(root, err);
    }
  }
  return removed;
}
