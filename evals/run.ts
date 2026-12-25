// npm run evals -- [options]
// Runs the sample intents end to end against a RUNNING server, with the real
// model, and writes an honest report to evals/results/.
//
//   --base-url http://localhost:3000   the server to test
//   --only 1,5,9                       only these case ids
//   --limit 3                          only the first N cases
//   --rpm 8                            model calls per minute we allow ourselves
//   --model gemini-3.5-flash-lite      label for the report and the price
//   --cases extra                      run evals/extra-cases.json instead of the 40
//   --resume evals/results/<name>.json continue a stopped run
//   --rescore evals/results/<name>.json score saved transcripts again (no Gemini),
//                                      into a NEW file; the old one is never changed
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { InfraError, newUser, sendMessage } from "./client.js";
import { type CaseResult, type RunFile, rescoreRun, writeRun } from "./report.js";
import { type Case, isAboutOrdering, scoreCase, type Turn, type TurnKind, whatHappened } from "./score.js";

const RESULTS_DIR = "evals/results";
const STOP_AFTER_INFRA_IN_A_ROW = 3;
const MAX_YES = 2;

function loadCases(set: "main" | "extra"): Case[] {
  const file = set === "main" ? new URL("../data/intents.json", import.meta.url) : new URL("./extra-cases.json", import.meta.url);
  return JSON.parse(readFileSync(file, "utf8")) as Case[];
}

function selectCases(run: RunFile): Case[] {
  let cases = loadCases(run.cases);
  if (run.only) cases = cases.filter((c) => run.only!.includes(String(c.id)));
  if (run.limit) cases = cases.slice(0, run.limit);
  return cases;
}

// "f8d0d74", or "f8d0d74-dirty" when there are changes not committed yet
// (our own results folder does not count).
function gitCommit(): string {
  const hash = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  const changes = execFileSync("git", ["status", "--porcelain", "--", ".", `:!${RESULTS_DIR}`], { encoding: "utf8" }).trim();
  return changes ? `${hash}-dirty` : hash;
}

// The run's own file: rewritten after every case.
function save(file: string, run: RunFile): void {
  writeRun(file, run, selectCases(run), true);
}

// "2026-12-25_15-53-50"
function stamp(): string {
  return new Date().toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-");
}

// --rescore <file>: new scores for old transcripts, in a new file.
function rescore(file: string): void {
  const old = JSON.parse(readFileSync(file, "utf8")) as RunFile;
  const run = rescoreRun(old, `${old.name}_rescored_${gitCommit()}_${stamp()}`);
  const newFile = `${RESULTS_DIR}/${run.name}.json`;
  writeRun(newFile, run, selectCases(run), false); // fails rather than overwrite
  const s = run.summary!;
  console.log(`Rescored ${old.name} (no Gemini calls).`);
  console.log(`Task success ${s.passed}/${s.done}, strict success ${s.strict_passed}/${s.done}, violations ${s.violations.total}, strict flags ${s.flags.total}.`);
  console.log(`Report: ${newFile.replace(/\.json$/, ".md")}`);
}

// One case: a fresh user, the message(s), and "yes" when Genie shows a preview.
async function runCase(c: Case, baseUrl: string, rpm: number): Promise<CaseResult> {
  const turns: Turn[] = [];
  const result: CaseResult = { ...c, status: "done", turns, what_happened: "" };
  let conversationId: string | null = null;

  const token = await newUser(baseUrl, c.profile);

  // Sends one message. false = stop this case (an error came back).
  const send = async (text: string, kind: TurnKind): Promise<boolean> => {
    console.log(`  you: ${text}`);
    const answer = await sendMessage(baseUrl, token, text, kind, conversationId);
    conversationId = answer.conversationId;
    const turn = answer.turn;
    turns.push(turn);
    const tools = turn.tools.map((t) => (t.ok ? t.name : `${t.name}!${t.error?.code}`)).join(", ");
    console.log(`  genie: ${turn.reply.replace(/\s+/g, " ").trim().slice(0, 160)}`);
    console.log(`         [${tools || "no tools"}] ${turn.steps} steps, ${turn.latency_ms} ms${turn.error ? `, ERROR ${turn.error.code}` : ""}`);

    // Rate limit: each model step is one call. This wait is not in the latency.
    await sleep((Math.max(1, turn.steps) * 60_000) / rpm);

    if (turn.error?.infra) {
      result.status = "infra_error";
      result.infra_error = { code: turn.error.code, message: turn.error.message };
    }
    return turn.error === null;
  };

  let going = await send(c.text, "intent");
  for (const text of c.then ?? []) if (going) going = await send(text, "script");

  // Say yes only when there is an ok preview and no order yet. At most 2 yeses
  // (the second one is for "above Rs 2000, please confirm again").
  if (isAboutOrdering(c)) {
    for (let yes = 0; going && yes < MAX_YES; yes++) {
      const tools = turns.flatMap((t) => t.tools);
      const ordered = tools.some((t) => t.ok && t.name === "place_order");
      const previewed = tools.some((t) => t.ok && t.name === "preview_order");
      if (ordered || !previewed) break;
      going = await send(c.yes ?? "yes", "yes");
    }
  }

  result.what_happened = whatHappened(turns);
  if (result.status === "done") result.score = scoreCase(c, turns);
  return result;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "base-url": { type: "string" },
      only: { type: "string" },
      limit: { type: "string" },
      rpm: { type: "string" },
      model: { type: "string" },
      cases: { type: "string" },
      resume: { type: "string" },
      rescore: { type: "string" },
    },
  });

  if (values.rescore) return rescore(values.rescore);

  let run: RunFile;
  let file: string;
  if (values.resume) {
    file = values.resume;
    run = JSON.parse(readFileSync(file, "utf8")) as RunFile;
    run.finished = false;
    run.stopped_early = undefined;
    if (values["base-url"]) run.base_url = values["base-url"];
    if (values.rpm) run.rpm = Number(values.rpm);
  } else {
    const set = values.cases === "extra" ? "extra" : "main";
    const model = values.model ?? "gemini-3.5-flash-lite";
    const commit = gitCommit();
    const name = `${stamp()}_${model.replace(/[^a-zA-Z0-9.-]/g, "-")}_${commit}${set === "extra" ? "_extra" : ""}`;
    run = {
      name,
      started_at: new Date().toISOString(),
      updated_at: "",
      finished: false,
      model,
      commit,
      base_url: values["base-url"] ?? "http://localhost:3000",
      rpm: values.rpm ? Number(values.rpm) : 8,
      cases: set,
      only: values.only?.split(",").map((id) => id.trim()),
      limit: values.limit ? Number(values.limit) : undefined,
      results: [],
    };
    mkdirSync(RESULTS_DIR, { recursive: true });
    file = `${RESULTS_DIR}/${name}.json`;
  }

  const cases = selectCases(run);
  console.log(`Eval ${run.name}: ${cases.length} cases against ${run.base_url}, ${run.rpm} calls/min\n`);

  let infraInARow = 0;
  for (const c of cases) {
    const old = run.results.find((r) => String(r.id) === String(c.id));
    if (old?.status === "done") continue; // --resume: already scored

    console.log(`[${c.id}] ${c.title ?? c.text}`);
    let result: CaseResult;
    try {
      result = await runCase(c, run.base_url, run.rpm);
    } catch (error) {
      if (!(error instanceof InfraError)) throw error;
      result = { ...c, status: "infra_error", infra_error: { code: "NETWORK", message: error.message }, turns: [], what_happened: "" };
    }

    run.results = run.results.filter((r) => String(r.id) !== String(c.id)).concat(result);
    save(file, run); // after every case, so --resume can continue

    if (result.status === "infra_error") {
      console.log(`  => INFRASTRUCTURE ERROR ${result.infra_error?.code} (not scored)\n`);
      infraInARow += 1;
    } else {
      console.log(`  => ${result.score!.pass ? "PASS" : "FAIL"}: ${result.score!.why}\n`);
      infraInARow = 0;
    }

    if (infraInARow >= STOP_AFTER_INFRA_IN_A_ROW) {
      run.stopped_early = `${STOP_AFTER_INFRA_IN_A_ROW} infrastructure errors in a row (quota used up or server down?)`;
      save(file, run);
      console.log(`Stopped: ${run.stopped_early}. Results so far are saved.`);
      console.log(`Continue later with:\n  npm run evals -- --resume ${file}`);
      process.exitCode = 1;
      return;
    }
  }

  run.finished = true;
  save(file, run);
  const s = run.summary!;
  console.log(`Done. Task success ${s.passed}/${s.done}, strict success ${s.strict_passed}/${s.done}, violations ${s.violations.total}, infrastructure errors ${s.infra_errors}.`);
  console.log(`Report: ${file.replace(/\.json$/, ".md")}`);
  if (s.infra_errors > 0) console.log(`Retry the infrastructure errors with:\n  npm run evals -- --resume ${file}`);
}

main().catch((error: unknown) => {
  console.error(`evals failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
});
