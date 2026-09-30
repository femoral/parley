/** Identity of an independently failed retention operation. */
export interface GcFailure {
  task_id?: string;
  run_id?: string;
  chain_root_id?: string;
  sweep?: "opencode_databases";
  error: string;
}

/** Shared CLI and scheduled-daemon labels for retention failures. */
export function gcFailureLabel(failure: Omit<GcFailure, "error">): string {
  if (failure.task_id) return failure.task_id;
  if (failure.run_id) return failure.run_id;
  if (failure.chain_root_id !== undefined) return `opencode chain ${failure.chain_root_id}`;
  if (failure.sweep === "opencode_databases") return "opencode database sweep";
  return "?";
}
