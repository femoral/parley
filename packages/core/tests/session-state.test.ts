/**
 * #196 — session-state schema, path, atomic write, scan/read degrade.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseSessionState,
  readSessionState,
  scanSessionStates,
  sessionStatePath,
  writeSessionState,
  type SessionState,
} from "../src/session-state.js";

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function tmpHome(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "parley-ss-"));
  dirs.push(d);
  return d;
}

function sample(over: Partial<SessionState> = {}): SessionState {
  return {
    harness: "claude",
    harness_session_id: "sess-abc",
    model: "sonnet",
    effort: "high",
    pid: 12345,
    started_at: "2026-07-20T12:00:00.000Z",
    updated_at: "2026-07-20T12:05:00.000Z",
    ...over,
  };
}

describe("sessionStatePath", () => {
  it("joins home/vendors/<vendor>/sessions/<id>/state.json", () => {
    expect(sessionStatePath("/tmp/ph", "claude", "s1")).toBe(
      path.join("/tmp/ph", "vendors", "claude", "sessions", "s1", "state.json"),
    );
  });

  it("rejects path-escaping segments", () => {
    expect(() => sessionStatePath("/h", "../x", "s")).toThrow(/vendor/);
    expect(() => sessionStatePath("/h", "v", "a/b")).toThrow(/harness_session_id/);
  });
});

describe("parseSessionState", () => {
  it("accepts a full valid object", () => {
    expect(parseSessionState(sample())).toEqual(sample());
  });

  it("nulls missing/blank model and effort (partial fields)", () => {
    expect(
      parseSessionState({
        harness: "codex",
        harness_session_id: "x",
        pid: 1,
        model: null,
        effort: "",
        started_at: "t0",
        updated_at: "t1",
      }),
    ).toEqual({
      harness: "codex",
      harness_session_id: "x",
      model: null,
      effort: null,
      pid: 1,
      started_at: "t0",
      updated_at: "t1",
    });
  });

  it("rejects missing pid or harness_session_id", () => {
    expect(parseSessionState({ harness: "h", pid: 1 })).toBeNull();
    expect(parseSessionState({ harness_session_id: "s" })).toBeNull();
    expect(parseSessionState({ harness_session_id: "s", pid: 0 })).toBeNull();
    expect(parseSessionState(null)).toBeNull();
    expect(parseSessionState("nope")).toBeNull();
  });

  it("preserves an opaque start_time token and omits it when absent (#383)", () => {
    expect(parseSessionState(sample({ start_time: "12345" }))).toEqual(
      sample({ start_time: "12345" }),
    );
    const without = parseSessionState(sample());
    expect(without).not.toBeNull();
    expect(without!.start_time).toBeUndefined();
    expect(parseSessionState({ ...sample(), start_time: "  " })!.start_time).toBeUndefined();
  });

  it("treats non-string model as null rather than rejecting the file", () => {
    const s = parseSessionState({
      harness: "g",
      harness_session_id: "s",
      pid: 9,
      model: 42,
      effort: { x: 1 },
    });
    expect(s).not.toBeNull();
    expect(s!.model).toBeNull();
    expect(s!.effort).toBeNull();
  });
});

describe("writeSessionState / readSessionState", () => {
  it("flushes complete temp data before rename and the parent directory afterwards", () => {
    const file = sessionStatePath(tmpHome(), "claude", "sess-abc");
    const state = sample();
    const events: string[] = [];
    const descriptors: number[] = [];
    const fsync = fs.fsyncSync;
    const rename = fs.renameSync;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      const stat = fs.fstatSync(fd);
      if (stat.isFile()) {
        expect(stat.size).toBe(Buffer.byteLength(`${JSON.stringify(state, null, 2)}\n`));
      }
      events.push(stat.isDirectory() ? "directory flush" : "file flush");
      descriptors.push(fd);
      fsync(fd);
    });
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      expect(fs.readFileSync(from, "utf8")).toBe(`${JSON.stringify(state, null, 2)}\n`);
      expect(fs.existsSync(file)).toBe(false);
      events.push("rename");
      rename(from, to);
    });

    writeSessionState(file, state);

    expect(events).toEqual(["file flush", "rename", "directory flush"]);
    for (const fd of descriptors) {
      expect(() => fs.fstatSync(fd)).toThrow(); // Both handles are closed.
    }
    expect(readSessionState(file)).toEqual(state);
    expect(fs.readdirSync(path.dirname(file))).toEqual(["state.json"]);
  });

  it("round-trips via atomic write", () => {
    const home = tmpHome();
    const file = sessionStatePath(home, "grok", "hs-1");
    const state = sample({ harness: "grok", harness_session_id: "hs-1" });
    writeSessionState(file, state);
    expect(fs.existsSync(file)).toBe(true);
    expect(readSessionState(file)).toEqual(state);
    // No leftover temps next to the file.
    const siblings = fs.readdirSync(path.dirname(file));
    expect(siblings).toEqual(["state.json"]);
  });

  it.each(["writeFileSync", "fsyncSync", "renameSync"] as const)(
    "preserves previous state and cleans up when %s fails",
    (operation) => {
      const file = sessionStatePath(tmpHome(), "claude", "sess-abc");
      const previous = sample();
      writeSessionState(file, previous);
      const error = Object.assign(new Error("I/O failure"), { code: "EIO" });
      const open = vi.spyOn(fs, "openSync");
      vi.spyOn(fs, operation).mockImplementationOnce(() => { throw error; });

      expect(() => writeSessionState(file, sample({ model: "new" }))).toThrow(error);

      expect(readSessionState(file)).toEqual(previous);
      expect(fs.readdirSync(path.dirname(file))).toEqual(["state.json"]);
      const tempFd = open.mock.results[0].value as number;
      expect(() => fs.fstatSync(tempFd)).toThrow();
    },
  );

  it("does not ignore unsupported-operation errors when flushing file data", () => {
    const file = sessionStatePath(tmpHome(), "claude", "sess-abc");
    const error = Object.assign(new Error("file flush failed"), { code: "EINVAL" });
    const rename = vi.spyOn(fs, "renameSync");
    vi.spyOn(fs, "fsyncSync").mockImplementationOnce(() => { throw error; });

    expect(() => writeSessionState(file, sample())).toThrow(error);
    expect(rename).not.toHaveBeenCalled();
    expect(fs.readdirSync(path.dirname(file))).toEqual([]);
  });

  it.each(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EISDIR"])(
    "ignores unsupported directory flush (%s) and closes the handle",
    (code) => {
      const file = sessionStatePath(tmpHome(), "claude", "sess-abc");
      const fsync = fs.fsyncSync;
      let directoryFd: number | undefined;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
        if (fs.fstatSync(fd).isDirectory()) {
          directoryFd = fd;
          throw Object.assign(new Error("directory flush unsupported"), { code });
        }
        fsync(fd);
      });

      expect(() => writeSessionState(file, sample())).not.toThrow();
      expect(directoryFd).toBeDefined();
      expect(() => fs.fstatSync(directoryFd!)).toThrow();
      expect(readSessionState(file)).toEqual(sample());
      expect(fs.readdirSync(path.dirname(file))).toEqual(["state.json"]);
    },
  );

  it("ignores unsupported directory opens", () => {
    const file = sessionStatePath(tmpHome(), "claude", "sess-abc");
    const open = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((filePath, flags, mode) => {
      if (filePath === path.dirname(file)) {
        throw Object.assign(new Error("directory open unsupported"), { code: "EISDIR" });
      }
      return open(filePath, flags, mode);
    });

    expect(() => writeSessionState(file, sample())).not.toThrow();
    expect(readSessionState(file)).toEqual(sample());
  });

  it("throws real directory flush errors after rename and closes the handle", () => {
    const file = sessionStatePath(tmpHome(), "claude", "sess-abc");
    const error = Object.assign(new Error("directory I/O failure"), { code: "EIO" });
    const fsync = fs.fsyncSync;
    let directoryFd: number | undefined;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      if (fs.fstatSync(fd).isDirectory()) {
        directoryFd = fd;
        throw error;
      }
      fsync(fd);
    });

    expect(() => writeSessionState(file, sample())).toThrow(error);
    expect(directoryFd).toBeDefined();
    expect(() => fs.fstatSync(directoryFd!)).toThrow();
    expect(readSessionState(file)).toEqual(sample());
    expect(fs.readdirSync(path.dirname(file))).toEqual(["state.json"]);
  });

  it("returns null for missing file without noting", () => {
    const notes: string[] = [];
    expect(
      readSessionState(path.join(tmpHome(), "nope.json"), (m) => notes.push(m)),
    ).toBeNull();
    expect(notes).toEqual([]);
  });

  it.each(["", " \t\r\n "])("treats blank state %j as absent without noting", (raw) => {
    const file = sessionStatePath(tmpHome(), "v", "s");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw);
    const notes: string[] = [];
    expect(readSessionState(file, (m) => notes.push(m))).toBeNull();
    expect(notes).toEqual([]);
  });

  it("notes malformed JSON and returns null", () => {
    const home = tmpHome();
    const file = sessionStatePath(home, "v", "s");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{");
    const notes: string[] = [];
    expect(readSessionState(file, (m) => notes.push(m))).toBeNull();
    expect(notes).toEqual([`session-state: malformed JSON at ${file}`]);
  });

  it("notes schema-invalid JSON and returns null", () => {
    const file = sessionStatePath(tmpHome(), "v", "s");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    const notes: string[] = [];
    expect(readSessionState(file, (m) => notes.push(m))).toBeNull();
    expect(notes).toEqual([`session-state: invalid schema at ${file}`]);
  });
});

describe("scanSessionStates", () => {
  it("returns valid state and silently skips an empty file", () => {
    const home = tmpHome();
    const empty = sessionStatePath(home, "claude", "empty");
    fs.mkdirSync(path.dirname(empty), { recursive: true });
    fs.writeFileSync(empty, "");
    const valid = sessionStatePath(home, "codex", "valid");
    const state = sample({ harness: "codex", harness_session_id: "valid" });
    writeSessionState(valid, state);
    const notes: string[] = [];

    expect(scanSessionStates(home, (m) => notes.push(m))).toEqual([{ path: valid, state }]);
    expect(notes).toEqual([]);
  });

  it("finds state files under vendors/*/sessions/*/", () => {
    const home = tmpHome();
    writeSessionState(
      sessionStatePath(home, "claude", "a"),
      sample({ harness: "claude", harness_session_id: "a", pid: 1 }),
    );
    writeSessionState(
      sessionStatePath(home, "codex", "b"),
      sample({ harness: "codex", harness_session_id: "b", pid: 2 }),
    );
    const found = scanSessionStates(home);
    expect(found.map((f) => f.state.harness_session_id).sort()).toEqual(["a", "b"]);
  });

  it("skips garbage without throwing", () => {
    const home = tmpHome();
    const bad = sessionStatePath(home, "v", "bad");
    fs.mkdirSync(path.dirname(bad), { recursive: true });
    fs.writeFileSync(bad, "[]");
    const notes: string[] = [];
    expect(scanSessionStates(home, (m) => notes.push(m))).toEqual([]);
    expect(notes.length).toBeGreaterThan(0);
  });

  it("returns [] when vendors dir is absent", () => {
    expect(scanSessionStates(tmpHome())).toEqual([]);
  });
});
