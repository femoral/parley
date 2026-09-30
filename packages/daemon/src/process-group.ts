import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";

const exec = promisify(execFile);

function validateGroup(pgid: number): void {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) throw new Error(`invalid process group: ${pgid}`);
}

/** ESRCH proves absence; permission and enumeration failures conservatively mean live. */
function groupExists(pgid: number): boolean {
  try { process.kill(-pgid, 0); return true; }
  catch (err) { return (err as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Live members only (excluding zombies). Null means live with unknown membership. */
export async function liveGroupPids(pgid: number): Promise<number[] | null> {
  validateGroup(pgid);
  if (!groupExists(pgid)) return [];
  try {
    if (process.platform === "linux") {
      const entries = await fs.promises.readdir("/proc");
      const members = await Promise.all(entries.filter((pid) => /^\d+$/.test(pid)).map(async (pid) => {
        try {
          const stat = await fs.promises.readFile(`/proc/${pid}/stat`, "utf8");
          // comm may contain spaces and parentheses; fields after its final ')' are stable.
          const [state, , group] = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
          return Number(group) === pgid && state !== "Z" && state !== "X" ? Number(pid) : null;
        } catch (err) {
          if (["ENOENT", "ESRCH"].includes((err as NodeJS.ErrnoException).code ?? "")) return null;
          throw err;
        }
      }));
      return members.filter((pid): pid is number => pid !== null);
    }
    const { stdout } = await exec("ps", ["-eo", "pid=,pgid=,stat="], { timeout: 1000 });
    return stdout.split("\n").flatMap((line) => {
      const [pid, group, stat] = line.trim().split(/\s+/);
      return Number(group) === pgid && stat && !stat.startsWith("Z") ? [Number(pid)] : [];
    });
  } catch {
    return groupExists(pgid) ? null : [];
  }
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  validateGroup(pgid);
  try { process.kill(-pgid, signal); }
  catch (err) {
    if (!["ESRCH", "EPERM"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
  }
}

const CHILD_STOP_GRACE_MS = 2000;
const GROUP_KILL_WAIT_MS = 1000;

/** Signal synchronously for exit hooks, then asynchronously verify/escalate the stop. */
export async function stopProcessGroup(pgid: number, hard = false): Promise<number[] | null> {
  signalGroup(pgid, hard ? "SIGKILL" : "SIGTERM");
  const killAt = Date.now() + (hard ? 0 : CHILD_STOP_GRACE_MS);
  const deadline = killAt + GROUP_KILL_WAIT_MS;
  let killed = hard;
  for (;;) {
    const pids = await liveGroupPids(pgid);
    if (pids?.length === 0) return pids;
    if (!killed && Date.now() >= killAt) {
      signalGroup(pgid, "SIGKILL");
      killed = true;
    }
    if (Date.now() >= deadline) return pids;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
