import { defineConfig } from "vitest/config";

// When the suite runs inside a parley child (a delegated task working on this
// repo), the child's own hub coordinates are in the environment. Tests that
// spawn `parley child …` would otherwise report to that real hub as the
// enclosing task, and the real daemon would accept it. Scrub them here, in the
// main process, before any worker forks and inherits them.
delete process.env.PARLEY_HUB_URL;
delete process.env.PARLEY_TASK_ID;

// Project definitions (include globs, pools, timeouts) live in
// vitest.workspace.ts: a parallel `unit` project and a serialized
// `integration` project. This root config only carries options that apply
// across the whole workspace run.
export default defineConfig({
  test: {},
});
