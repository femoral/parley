/**
 * #118 — `parley metrics` CLI + delegate --size/--difficulty flag validation.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { getShippedRubric, type MetricsResponse, type RubricAnswers } from "@useparley/core";
import { cleanupHome, makeHome, makeTaskDir, runCli } from "./helpers.js";

/** Build coding-rubric answers that score exactly `target` (negatives all false). */
function codingAnswersForScore(target: number): RubricAnswers {
  const rubric = getShippedRubric("coding")!;
  // Prefer heavier positives first so small targets are reachable.
  const positives = rubric.criteria
    .filter((c) => c.kind === "positive")
    .sort((a, b) => b.weight - a.weight);
  const chosen = new Set<string>();
  // brute-force subset search for the exact daemon score
  const n = positives.length;
  for (let mask = 0; mask < 1 << n; mask++) {
    chosen.clear();
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) chosen.add(positives[i]!.id);
    }
    const answers: RubricAnswers = {};
    for (const c of rubric.criteria) {
      answers[c.id] = c.kind === "positive" ? chosen.has(c.id) : false;
    }
    // score = round(10 * (13 + passed) / 27)
    let passed = 0;
    for (const c of positives) if (chosen.has(c.id)) passed += c.weight;
    const score = Math.round((10 * (13 + passed)) / 27);
    if (score === target) return answers;
  }
  throw new Error(`no coding-rubric subset yields score ${target}`);
}

let home: string;
let taskDir: string;

const REPORT = { summary: "done", outcome: "success", files_changed: [] as string[] };

beforeEach(() => {
  home = makeHome();
  taskDir = makeTaskDir([{ submit_report: REPORT }]);
});

afterEach(() => {
  cleanupHome(home);
  fs.rmSync(taskDir, { recursive: true, force: true });
});

describe("delegate --size / --difficulty (#118)", () => {
  it("accepts valid classification flags and surfaces them on status --json", async () => {
    const del = await runCli(
      [
        "delegate",
        "--vendor",
        "fake",
        "--cwd",
        taskDir,
        "--size",
        "M",
        "--difficulty",
        "hard",
        "do the thing",
      ],
      home,
    );
    expect(del.code).toBe(0);
    const ack = JSON.parse(del.stdout) as { task_id: string };
    // Wait for completion so the daemon has fully written the row.
    await runCli(["watch", ack.task_id], home);

    const status = await runCli(["status", ack.task_id, "--json", "--all"], home);
    expect(status.code).toBe(0);
    const row = JSON.parse(status.stdout) as { size: string; difficulty: string };
    expect(row.size).toBe("M");
    expect(row.difficulty).toBe("hard");
  });

  it("rejects invalid --size with exit 2", async () => {
    const res = await runCli(
      ["delegate", "--vendor", "fake", "--cwd", taskDir, "--size", "huge", "x"],
      home,
    );
    expect(res.code).toBe(2);
    // Project-set validation (daemon hot-read); lists shipped defaults when no
    // classification.json is present (#161).
    expect(res.stderr).toMatch(/invalid size: huge/);
    expect(res.stderr).toMatch(/XS\|S\|M\|L\|XL/);
  });

  it("rejects invalid --difficulty with exit 2", async () => {
    const res = await runCli(
      ["delegate", "--vendor", "fake", "--cwd", taskDir, "--difficulty", "insane", "x"],
      home,
    );
    expect(res.code).toBe(2);
    expect(res.stderr).toMatch(/invalid difficulty: insane/);
    expect(res.stderr).toMatch(/trivial\|easy\|medium\|hard\|extreme/);
  });
});

describe("parley metrics (#118)", () => {
  it("renders a human table and --json against a test daemon", async () => {
    // Two completed tasks with rubric evals so per-size lines appear under the group.
    // Scores 7 and 9 (avg 8) via coding-rubric answer subsets (#157).
    for (const [name, size, score] of [
      ["a", "S", 7],
      ["b", "M", 9],
    ] as const) {
      const dir = makeTaskDir([{ submit_report: REPORT }]);
      const del = await runCli(
        [
          "delegate",
          "--vendor",
          "fake",
          "--cwd",
          dir,
          "--name",
          name,
          "--size",
          size,
          "--difficulty",
          "easy",
          "--type",
          "coding",
          "work",
        ],
        home,
      );
      expect(del.code).toBe(0);
      const ack = JSON.parse(del.stdout) as { task_id: string };
      // Completed tasks surface as watch exit 6 (not all-done 0).
      const watch = await runCli(["watch", ack.task_id], home);
      expect(watch.code).toBe(6);
      const evalRes = await runCli(
        [
          "eval",
          ack.task_id,
          "--answers",
          JSON.stringify(codingAnswersForScore(score)),
          "--feedback",
          "ok",
        ],
        home,
      );
      expect(evalRes.code).toBe(0);
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const human = await runCli(["metrics"], home);
    expect(human.code).toBe(0);
    expect(human.stderr).toBe("");
    expect(human.stdout).toMatch(/GROUP/);
    expect(human.stdout).toMatch(/fake/);
    expect(human.stdout).toMatch(/evals by size/);
    expect(human.stdout).toMatch(/evals by difficulty/);

    const json = await runCli(["metrics", "--json"], home);
    expect(json.code).toBe(0);
    const body = JSON.parse(json.stdout) as MetricsResponse;
    expect(body.groups.length).toBeGreaterThanOrEqual(1);
    const fake = body.groups.find((g) => g.key === "fake");
    expect(fake).toBeDefined();
    expect(fake!.tasks.completed).toBe(2);
    expect(fake!.success_rate).toBe(1);
    expect(fake!.evals.count).toBe(2);
    expect(fake!.evals.avg).toBe(8);
    expect(typeof body.generated_at).toBe("string");

    const bySize = await runCli(["metrics", "--group-by", "size", "--json"], home);
    expect(bySize.code).toBe(0);
    const sizeBody = JSON.parse(bySize.stdout) as MetricsResponse;
    expect(sizeBody.groups.map((g) => g.key).sort()).toEqual(["M", "S"]);
  });

  it("rejects invalid --group-by with exit 2", async () => {
    const res = await runCli(["metrics", "--group-by", "nope"], home);
    expect(res.code).toBe(2);
    expect(res.stderr).toMatch(/invalid --group-by/);
  });
});

describe("parley metrics / status surfacing (#164)", () => {
  async function completeWithEval(
    name: string,
    opts: {
      type?: string;
      size?: string;
      score: number;
    },
  ): Promise<string> {
    const dir = makeTaskDir([{ submit_report: REPORT }]);
    const args = [
      "delegate",
      "--vendor",
      "fake",
      "--cwd",
      dir,
      "--name",
      name,
      "--type",
      opts.type ?? "coding",
      "work",
    ];
    if (opts.size) args.splice(args.length - 1, 0, "--size", opts.size);
    const del = await runCli(args, home);
    expect(del.code).toBe(0);
    const ack = JSON.parse(del.stdout) as { task_id: string };
    await runCli(["watch", ack.task_id], home);
    const evalRes = await runCli(
      [
        "eval",
        ack.task_id,
        "--answers",
        JSON.stringify(codingAnswersForScore(opts.score)),
        "--feedback",
        "ok",
      ],
      home,
    );
    expect(evalRes.code).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
    return ack.task_id;
  }

  it("groups by type and filters metrics by type", async () => {
    await completeWithEval("coding-task", { type: "coding", score: 8 });
    // design type uses design rubric — eval with coding answers would fail validation;
    // just delegate+complete without eval for the second type, and filter by type alone.
    const dir = makeTaskDir([{ submit_report: REPORT }]);
    const del = await runCli(
      ["delegate", "--vendor", "fake", "--cwd", dir, "--name", "design-task", "--type", "design", "x"],
      home,
    );
    expect(del.code).toBe(0);
    const designId = JSON.parse(del.stdout).task_id as string;
    await runCli(["watch", designId], home);
    fs.rmSync(dir, { recursive: true, force: true });

    const byType = await runCli(["metrics", "--group-by", "type", "--json"], home);
    expect(byType.code).toBe(0);
    const body = JSON.parse(byType.stdout) as MetricsResponse;
    const keys = body.groups.map((g) => g.key).sort();
    expect(keys).toContain("coding");
    expect(keys).toContain("design");

    const filtered = await runCli(["metrics", "--type", "coding", "--json"], home);
    expect(filtered.code).toBe(0);
    const fBody = JSON.parse(filtered.stdout) as MetricsResponse;
    const total = fBody.groups.reduce((s, g) => s + g.tasks.total, 0);
    expect(total).toBe(1);
    expect(fBody.groups[0]!.evals.count).toBe(1);
    expect(fBody.groups[0]!.evals.avg_baseline).not.toBeNull();
  });

  it("exposes avg_baseline/avg_delta/below_baseline_rate and criterion_failures in --json", async () => {
    await completeWithEval("m1", { score: 10 });
    const json = await runCli(["metrics", "--json"], home);
    expect(json.code).toBe(0);
    const body = JSON.parse(json.stdout) as MetricsResponse;
    const g = body.groups.find((x) => x.key === "fake")!;
    expect(g.evals.count).toBe(1);
    expect(g.evals.avg).toBe(10);
    expect(g.evals.avg_baseline).toBe(5);
    expect(g.evals.avg_delta).toBe(5);
    expect(g.evals.below_baseline_rate).toBe(0);
    expect(g.evals.first_attempt.count).toBe(1);
    expect(g.evals.fix.count).toBe(0);
    expect(typeof g.evals.criterion_failures).toBe("object");
  });

  it("renders Session / Eval / Attempts on status and mirrors them in --json", async () => {
    const id = await completeWithEval("status-me", { score: 10 });

    const human = await runCli(["status", id], home);
    expect(human.code).toBe(0);
    expect(human.stdout).toMatch(/Session/);
    expect(human.stdout).toMatch(/Eval/);
    expect(human.stdout).toMatch(/Attempts/);
    expect(human.stdout).toMatch(/score: 10/);
    expect(human.stdout).toMatch(/rubric: coding@v1/);
    expect(human.stdout).toMatch(/#1/);
    expect(human.stdout).toMatch(/criteria:/);

    const json = await runCli(["status", id, "--json"], home);
    expect(json.code).toBe(0);
    const row = JSON.parse(json.stdout) as {
      eval_answers: RubricAnswers;
      eval_rubric: string;
      eval_rubric_version: number;
      eval_feedback: string;
      eval_score: number;
      session: { session_id: string | null };
      eval_detail: {
        score: number;
        baseline: number;
        delta: number;
        legacy: boolean;
        criteria: { id: string; pass: boolean; weight: number }[];
      };
      attempts: { id: string; attempt: number }[];
    };
    expect(row.eval_score).toBe(10);
    expect(row.eval_answers).toEqual(codingAnswersForScore(10));
    expect(row.eval_rubric).toBe("coding");
    expect(row.eval_rubric_version).toBe(1);
    expect(row.eval_feedback).toBe("ok");
    expect(row.eval_detail.score).toBe(10);
    expect(row.eval_detail.baseline).toBe(5);
    expect(row.eval_detail.delta).toBe(5);
    expect(row.eval_detail.legacy).toBe(false);
    expect(row.eval_detail.criteria.length).toBeGreaterThan(0);
    expect(row.attempts).toHaveLength(1);
    expect(row.attempts[0]!.id).toBe(id);
    expect(row.session).toBeDefined();
  });

  it("filters list by type", async () => {
    await completeWithEval("listed-coding", { type: "coding", score: 7 });
    const dir = makeTaskDir([{ submit_report: REPORT }]);
    const del = await runCli(
      ["delegate", "--vendor", "fake", "--cwd", dir, "--name", "listed-design", "--type", "design", "x"],
      home,
    );
    expect(del.code).toBe(0);
    await runCli(["watch", JSON.parse(del.stdout).task_id], home);
    fs.rmSync(dir, { recursive: true, force: true });

    const list = await runCli(["list", "--all", "--type", "coding", "--json"], home);
    expect(list.code).toBe(0);
    const rows = JSON.parse(list.stdout) as { type: string; name: string | null }[];
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((r) => r.type === "coding")).toBe(true);
  });

  it("rejects invalid --rubric-version", async () => {
    const res = await runCli(["metrics", "--rubric-version", "nope"], home);
    expect(res.code).toBe(2);
    expect(res.stderr).toMatch(/rubric-version/);
  });
});
