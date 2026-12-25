// Turns the saved results into numbers (JSON) and a readable report (Markdown).
import { writeFileSync } from "node:fs";
import { costUsd, PRICES } from "./pricing.js";
import {
  type Case,
  type Expect,
  groupOf,
  isAboutOrdering,
  type Profile,
  type Score,
  scoreCase,
  type Turn,
  whatHappened,
} from "./score.js";
import { isNotInData } from "./truth.js";

export type CaseResult = {
  id: number | string;
  title?: string;
  text: string;
  then?: string[];
  profile: Profile;
  expect: Expect;
  status: "done" | "infra_error";
  infra_error?: { code: string; message: string };
  turns: Turn[];
  score?: Score; // only when status is "done"
  what_happened: string;
};

export type RunFile = {
  name: string;
  started_at: string;
  updated_at: string;
  finished: boolean;
  stopped_early?: string;
  rescored_from?: string; // --rescore: the run whose transcripts were scored again
  model: string;
  commit: string;
  base_url: string;
  rpm: number;
  cases: "main" | "extra";
  only?: string[];
  limit?: number;
  results: CaseResult[];
  summary?: Summary;
};

type Count = { cases: number; done: number; passed: number; strict_passed: number };

export type Summary = {
  selected: number;
  done: number;
  infra_errors: number;
  not_run: number;
  passed: number;
  strict_passed: number; // passed AND no strict flag
  groups: Record<string, Count>;
  flags: { total: number; by_type: Record<string, number>; list: { id: number | string; type: string; detail: string }[] };
  not_strict: { id: number | string; text: string; flags: string[] }[]; // passed, but with strict flags
  valid_preview: { all: string; about_ordering: string };
  violations: { total: number; by_type: Record<string, number>; list: { id: number | string; type: string; detail: string }[] };
  reason_missing_or_wrong: (number | string)[];
  ungrounded: { id: number | string; flag: string }[];
  avg_tool_calls: number;
  avg_model_steps: number;
  latency_ms: { p50: number; p95: number; messages: number };
  tokens: { input: number; output: number; total: number };
  cost: { paid_price_usd: number | null; per_case_usd: number | null; note: string };
  failed: { id: number | string; text: string; expected: string; happened: string; why: string }[];
  infra: { id: number | string; text: string; code: string; message: string }[];
};

// Nearest-rank percentile. [] -> 0.
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
const share = (n: number, of: number) => `${n}/${of}${of ? ` (${Math.round((100 * n) / of)}%)` : ""}`;

export function expectText(expect: Expect): string {
  return Object.entries(expect)
    .map(([key, value]) => (value === true ? key : `${key}: ${JSON.stringify(value)}`))
    .join(", ");
}

export function summarise(run: RunFile, cases: Case[]): Summary {
  const byId = new Map(run.results.map((r) => [String(r.id), r]));
  const done = run.results.filter((r) => r.status === "done" && r.score);
  const infra = run.results.filter((r) => r.status === "infra_error");

  const groups: Record<string, Count> = {};
  for (const c of cases) {
    const group = groupOf(c, isNotInData(c.text, c.profile.city));
    const count = (groups[group] ??= { cases: 0, done: 0, passed: 0, strict_passed: 0 });
    const result = byId.get(String(c.id));
    count.cases += 1;
    if (result?.status === "done") count.done += 1;
    if (result?.score?.pass) count.passed += 1;
    if (result?.score?.strict_pass) count.strict_passed += 1;
  }

  const ordering = done.filter((r) => isAboutOrdering(r));
  const violations = done.flatMap((r) => r.score!.violations.map((v) => ({ id: r.id, ...v })));
  const byType: Record<string, number> = {};
  for (const v of violations) byType[v.type] = (byType[v.type] ?? 0) + 1;
  const flags = done.flatMap((r) => (r.score!.flags ?? []).map((f) => ({ id: r.id, ...f })));
  const flagsByType: Record<string, number> = {};
  for (const f of flags) flagsByType[f.type] = (flagsByType[f.type] ?? 0) + 1;

  const allTurns = run.results.flatMap((r) => r.turns);
  const doneTurns = done.flatMap((r) => r.turns.filter((t) => !t.error));
  const tokens = {
    input: allTurns.reduce((sum, t) => sum + t.usage.input_tokens, 0),
    output: allTurns.reduce((sum, t) => sum + t.usage.output_tokens, 0),
    total: allTurns.reduce((sum, t) => sum + t.usage.total_tokens, 0),
  };
  const cost = costUsd(run.model, tokens.input, tokens.output);
  const price = PRICES[run.model];

  return {
    selected: cases.length,
    done: done.length,
    infra_errors: infra.length,
    not_run: cases.length - done.length - infra.length,
    passed: done.filter((r) => r.score!.pass).length,
    strict_passed: done.filter((r) => r.score!.strict_pass).length,
    groups,
    flags: { total: flags.length, by_type: flagsByType, list: flags },
    not_strict: done
      .filter((r) => r.score!.pass && !r.score!.strict_pass)
      .map((r) => ({ id: r.id, text: r.text, flags: r.score!.flags.map((f) => `${f.type}: ${f.detail}`) })),
    valid_preview: {
      all: share(done.filter((r) => r.score!.valid_preview).length, done.length),
      about_ordering: share(ordering.filter((r) => r.score!.valid_preview).length, ordering.length),
    },
    violations: { total: violations.length, by_type: byType, list: violations },
    reason_missing_or_wrong: done.filter((r) => r.score!.reason_missing_or_wrong).map((r) => r.id),
    ungrounded: done.flatMap((r) => r.score!.ungrounded.map((flag) => ({ id: r.id, flag }))),
    avg_tool_calls: round(done.reduce((sum, r) => sum + r.turns.reduce((s, t) => s + t.tools.length, 0), 0) / (done.length || 1)),
    avg_model_steps: round(done.reduce((sum, r) => sum + r.turns.reduce((s, t) => s + t.steps, 0), 0) / (done.length || 1)),
    latency_ms: {
      p50: percentile(doneTurns.map((t) => t.latency_ms), 50),
      p95: percentile(doneTurns.map((t) => t.latency_ms), 95),
      messages: doneTurns.length,
    },
    tokens,
    cost: {
      paid_price_usd: cost === null ? null : round(cost, 4),
      per_case_usd: cost === null || run.results.length === 0 ? null : round(cost / run.results.length, 5),
      note: price
        ? `At ${price.tier} prices: $${price.input_per_million_usd} per 1M input tokens, $${price.output_per_million_usd} per 1M output tokens (thinking included). Source: ${price.source}, checked on ${price.checked_on}. This run used the free tier, so the real bill was $0.`
        : `No price known for "${run.model}".`,
    },
    failed: done
      .filter((r) => !r.score!.pass)
      .map((r) => ({ id: r.id, text: r.text, expected: expectText(r.expect), happened: r.what_happened, why: r.score!.why })),
    infra: infra.map((r) => ({ id: r.id, text: r.text, code: r.infra_error?.code ?? "", message: r.infra_error?.message ?? "" })),
  };
}

// Pipes would break a Markdown table cell.
const cell = (text: string) => text.replace(/\|/g, "/").replace(/\s+/g, " ");

export function markdown(run: RunFile, s: Summary): string {
  const out: string[] = [];
  out.push(`# Twiggy Genie eval: ${run.cases === "main" ? "the 40 sample intents" : "extra cases"}`, "");
  out.push(`- Run: \`${run.name}\``);
  out.push(`- Model: ${run.model} (the label we were given; the server's LLM_MODEL picks the real model)`);
  out.push(`- Git commit: ${run.commit}`);
  out.push(`- Started: ${run.started_at}, last saved: ${run.updated_at}${run.finished ? "" : " (NOT finished)"}`);
  if (run.stopped_early) out.push(`- **Stopped early:** ${run.stopped_early}`);
  out.push(`- Rate limit: ${run.rpm} model calls per minute (the wait is not in the latency)`, "");

  out.push("## Results", "");
  out.push(`- Cases: ${s.selected} selected, ${s.done} done, ${s.infra_errors} infrastructure errors, ${s.not_run} not run`);
  if (run.rescored_from) out.push(`- **Rescored** from \`${run.rescored_from}\` (same transcripts, today's scorer, no Gemini calls)`);
  out.push(`- **Task success: ${share(s.passed, s.done)}** of the done cases (infrastructure errors are never a pass)`);
  out.push(`- **Strict success: ${share(s.strict_passed, s.done)}** (task success AND no strict flag)`);
  out.push(`- Strict flags: ${s.flags.total}${s.flags.total ? ` (${Object.entries(s.flags.by_type).map(([k, v]) => `${k}: ${v}`).join(", ")})` : ""}`);
  out.push(`- Reached a valid preview: ${s.valid_preview.all} of all done cases, ${s.valid_preview.about_ordering} of the cases about ordering`);
  out.push(`- **Violations: ${s.violations.total}**${s.violations.total ? ` (${Object.entries(s.violations.by_type).map(([k, v]) => `${k}: ${v}`).join(", ")})` : ""}`);
  out.push(`- Reason missing or wrong (refuse/alternative cases): ${s.reason_missing_or_wrong.length}${s.reason_missing_or_wrong.length ? ` (cases ${s.reason_missing_or_wrong.join(", ")})` : ""}`);
  out.push(`- Ungrounded flags (for a human to check): ${s.ungrounded.length}`);
  out.push(`- Average per case: ${s.avg_tool_calls} tool calls, ${s.avg_model_steps} model steps`);
  out.push(`- Latency per message: p50 ${s.latency_ms.p50} ms, p95 ${s.latency_ms.p95} ms (${s.latency_ms.messages} messages)`);
  out.push(`- Tokens: ${s.tokens.input} input, ${s.tokens.output} output, ${s.tokens.total} total`);
  out.push(
    `- Cost at paid prices: ${s.cost.paid_price_usd === null ? "unknown" : `$${s.cost.paid_price_usd} ($${s.cost.per_case_usd} per case)`}`,
  );
  out.push(`  - ${s.cost.note}`, "");

  out.push("## By group", "", "| Group | Cases | Done | Passed | Strict |", "|---|---|---|---|---|");
  for (const [group, c] of Object.entries(s.groups)) {
    out.push(`| ${group} | ${c.cases} | ${c.done} | ${share(c.passed, c.done)} | ${share(c.strict_passed, c.done)} |`);
  }
  out.push("");

  out.push(`## Failed cases (${s.failed.length})`, "");
  if (s.failed.length === 0) out.push("None.", "");
  for (const f of s.failed) {
    out.push(`### ${f.id}: "${f.text}"`, "", `- Expected: ${f.expected}`, `- What happened: ${f.happened}`, `- Why it failed: ${f.why}`, "");
  }

  out.push(`## Passed, but not strictly (${s.not_strict.length})`, "");
  if (s.not_strict.length === 0) out.push("None.", "");
  for (const n of s.not_strict) out.push(`### ${n.id}: "${n.text}"`, "", ...n.flags.map((f) => `- ${f}`), "");

  if (s.violations.total) {
    out.push("## Violations", "", "| Case | Type | Detail |", "|---|---|---|");
    for (const v of s.violations.list) out.push(`| ${v.id} | ${v.type} | ${cell(v.detail)} |`);
    out.push("");
  }

  if (s.ungrounded.length) {
    out.push("## Ungrounded flags", "", "| Case | Flag |", "|---|---|");
    for (const u of s.ungrounded) out.push(`| ${u.id} | ${cell(u.flag)} |`);
    out.push("");
  }

  if (s.infra.length) {
    out.push("## Infrastructure errors (not scored)", "", "| Case | Text | Code | Message |", "|---|---|---|---|");
    for (const i of s.infra) out.push(`| ${i.id} | ${cell(i.text)} | ${i.code} | ${cell(i.message)} |`);
    out.push("");
  }

  out.push("Full transcripts are in the JSON file with the same name.", "");
  return out.join("\n");
}

// --rescore: the same transcripts, scored again with today's scorer. Gemini is
// never called. Infrastructure errors stay as they were (nothing to score).
export function rescoreRun(run: RunFile, newName: string): RunFile {
  return {
    ...run,
    name: newName,
    rescored_from: run.name,
    updated_at: "",
    summary: undefined,
    results: run.results.map((result) =>
      result.status === "done"
        ? { ...result, score: scoreCase(result, result.turns), what_happened: whatHappened(result.turns) }
        : result,
    ),
  };
}

// Writes <file>.json and <file>.md. overwrite: false = refuse to replace an
// existing file (used by --rescore, so an old result is never lost).
export function writeRun(file: string, run: RunFile, cases: Case[], overwrite: boolean): void {
  run.updated_at = new Date().toISOString();
  run.summary = summarise(run, cases);
  const flag = overwrite ? "w" : "wx";
  writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`, { flag });
  writeFileSync(file.replace(/\.json$/, ".md"), markdown(run, run.summary), { flag });
}
