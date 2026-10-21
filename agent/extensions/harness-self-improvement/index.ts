/**
 * Harness — recurring agent-harness improvement cycle trigger.
 *
 * /harness injects the cycle instructions (analyze -> plan -> confirm) as a
 * user message. The process definition lives in PLAN.md; this extension is
 * only the trigger plus the findings-annotation tool used by the Confirm step.
 * Manually triggered, never automatic.
 */
import type {ExtensionAPI, ExtensionCommandContext} from "@earendil-works/pi-coding-agent";
import {Type} from "@earendil-works/pi-ai";
import {chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";

import {parseArgs, intFlag, splitCommandArgs, strFlag} from "./loop/lib/args.ts";
import {errorText} from "./loop/lib/errors.ts";
import {runLoop, type LoopState} from "./loop/driver.ts";
import {loadLoopConfig, revertByRunId} from "./loop/lib/apply.ts";
import {extensionRoot, ledgerPath, newRunId, readLedger, realPiAgentDir} from "./loop/lib/ledger.ts";
import {buildDraftPrompt, extractDraft, MINE_SYSTEM_PROMPT, mineStamp, printEpisodes, scanSessions} from "./loop/mine.ts";
import {captureModelFlag, captureModelSettings} from "./loop/lib/stage.ts";
import {resolveRoleModels} from "./loop/lib/roles.ts";
import {listTaskDirs, loadTask, suiteRoot} from "./loop/lib/suite.ts";
import {calibrateJudge, isCalibrated, runReplayChannel} from "./loop/lib/replay.ts";

const CYCLE_PROMPT = `Run one agent harness improvement cycle.

Read PLAN.md first — it defines scope, evidence rules, and the cycle.

1. Analyze: mine session logs for inefficiencies. Start with:
   $ ./stats.ts            — enriched summary (tokens, cost, durations, response times, interruptions, git, languages, concurrency)
   $ ./stats.ts --sessions — compact per-session list; pick classification targets from it
   Keep session bytes out of your context: delegate drilling to subagents. Have subagents classify
   sampled sessions into facets (session type, outcome, satisfaction, friction[]) and write
   harness-facets.json — ./stats.ts auto-merges it and --html renders its distributions.
   Every finding needs evidence (file, count, or user quote).
2. Plan: rank concrete improvement candidates (what / why / how to verify / risk).
3. Confirm: write findings + ranked candidates to harness-findings.md (findings with evidence, then
   candidates: what / why / how to verify / risk). Optionally run ./stats.ts --html for a browsable
   report. Then call the harness_annotate_findings tool with that file — it opens the browser
   annotation UI and returns my notes and next-step marks.
   Wait — no change without my explicit per-change approval (my annotations and my reply both count).`;

/** AssistantMessage subset used here (shape per pi-ai types). */
type AssistantMessageLike = {
  content: Array<{type: string, text?: string}>,
  stopReason: string,
  errorMessage?: string,
};

/**
 * Minimal structural view of ctx.modelRegistry on the RUNNING pi (1.3.0).
 * `streamSimple(model, {systemPrompt, messages}, {temperature, maxTokens})` and
 * `find(provider, modelId)` exist on pi >= 1.x (docs/extensions.md), but the
 * types resolved at compile time come from the stale 0.80.3 package pinned in
 * extensions/node_modules, which predates them — hence the cast, not a type
 * error. Remove this type alias once that pin is upgraded to >= 1.3.
 */
type SimpleStreamRegistryView = {
  find(provider: string, modelId: string): unknown,
  streamSimple(
    model: unknown,
    context: {systemPrompt?: string, messages: Array<{role: "user", content: string, timestamp: number}>},
    options?: {temperature?: number, maxTokens?: number},
  ): {result(): Promise<AssistantMessageLike>},
};

/**
 * Real-model callModel adapter: binds the pure proposer core to the session's
 * model via ctx.modelRegistry.streamSimple. Signature per pi-ai:
 *   streamSimple(model, {systemPrompt, messages}, {temperature, maxTokens})
 *     -> AssistantMessageEventStream; .result() resolves the AssistantMessage.
 * Model pick: the session's current model, else the captured defaultProvider/
 * defaultModel from settings.json (same capture stage.ts uses for nested runs).
 */
async function callModelViaRegistry(ctx: ExtensionCommandContext, system: string, user: string, options?: {temperature?: number, maxTokens?: number, model?: string}): Promise<string> {
  const registry = ctx.modelRegistry as unknown as SimpleStreamRegistryView;
  // A role-resolved model arrives as options.model in
  // the captureModelFlag form "provider/model". A value without "/" cannot
  // be split into (provider, modelId) — fall back to the session model.
  let roleModel: unknown;
  if (options?.model) {
    const slash = options.model.indexOf("/");
    if (slash !== -1) roleModel = registry.find(options.model.slice(0, slash), options.model.slice(slash + 1));
    else console.error(`[hloop] role model '${options.model}' has no "provider/model" prefix — using the session model`);
  }
  let model: unknown = roleModel ?? ctx.model;
  if (!model) {
    const captured = captureModelSettings(realPiAgentDir());
    model = captured.defaultProvider !== undefined && captured.defaultModel !== undefined
      ? registry.find(captured.defaultProvider, captured.defaultModel)
      : undefined;
  }
  if (!model) throw new Error("no model: ctx.model is unset and the captured default model was not found in the registry");
  const stream = registry.streamSimple(
    model,
    {systemPrompt: system, messages: [{role: "user", content: user, timestamp: Date.now()}]},
    {temperature: options?.temperature, maxTokens: options?.maxTokens ?? 16384},
  );
  const message = await stream.result();
  if (message.stopReason === "error" || message.errorMessage !== undefined) {
    throw new Error(`model call failed: ${message.errorMessage ?? message.stopReason}`);
  }
  return message.content
    .filter((c): c is {type: "text", text: string} => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("");
}

const hloopRunsDir = join(extensionRoot, "runs");
const hloopStopFlagPath = join(extensionRoot, "loop", ".stop");

/** The run whose state.json has the newest updatedTs, or null. */
function hloopLatestRun(): {runId: string, state: LoopState} | null {
  const runsDir = hloopRunsDir;
  if (!existsSync(runsDir)) return null;
  let best: {runId: string, state: LoopState} | null = null;
  for (const entry of readdirSync(runsDir, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue;
    const statePath = join(runsDir, entry.name, "state.json");
    if (!existsSync(statePath)) continue;
    try {
      const state = JSON.parse(readFileSync(statePath, "utf8")) as LoopState;
      if (typeof state.updatedTs !== "string") continue;
      if (best === null || state.updatedTs > best.state.updatedTs) best = {runId: entry.name, state};
    } catch {
      // unreadable state file — not a candidate for "latest"
    }
  }
  return best;
}

async function hloopStart(argv: string[], ctx: ExtensionCommandContext): Promise<void> {
  const {flags, unknown} = parseArgs(argv, ["iterations", "suite", "max-candidates", "mode", "resume"]);
  if (unknown.length > 0) {
    console.error(`/hloop start: unknown argument '--${unknown[0]}'`);
    return;
  }
  const iterations = intFlag(flags, "iterations");
  const maxCandidates = intFlag(flags, "max-candidates");
  for (const [name, value] of [["--iterations", iterations], ["--max-candidates", maxCandidates]] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
      console.error(`/hloop start: ${name} must be an integer >= 1`);
      return;
    }
  }
  if (flags.suite === true) {
    console.error(`/hloop start: --suite requires a value (a task-name glob like "smoke-*"), not another flag`);
    return;
  }
  const suiteGlob = strFlag(flags, "suite");
  if (flags.resume === true) {
    console.error(`/hloop start: --resume requires a value (a run id), not another flag`);
    return;
  }
  const resumeRunId = strFlag(flags, "resume");
  const modeRaw = flags.mode;
  if (modeRaw !== undefined && modeRaw !== "surface" && modeRaw !== "targeted") {
    console.error('/hloop start: --mode must be "surface" or "targeted"');
    return;
  }
  const mode = modeRaw as "surface" | "targeted" | undefined;

  const config = loadLoopConfig();
  // Nested probes + the proposer follow the session's CURRENTLY used model
  // (ctx.model), not settings.json's defaultProvider/defaultModel: the session
  // model has a proven working auth path in this environment. The driver's
  // captureModelFn feeds --model to every nested pi run and the fingerprint.
  const sessionModelFlag = ctx.model === undefined ? undefined : `${ctx.model.provider}/${ctx.model.id}`;
  console.log("[hloop] COST WARNING: /hloop runs the whole loop synchronously in this handler — the session BLOCKS until it finishes (nested pi probes + proposer model calls, real tokens).");
  console.log(`[hloop] model: ${sessionModelFlag ?? "<pi default — no session model>"} (session's current model — probes + proposer)`);
  console.log(`[hloop] budget metric: TOKENS (cost.total is always 0 on this gateway); config budget.maxTotalTokens=${config.budget.maxTotalTokens}, budget.maxIterations=${config.budget.maxIterations}, candidates.maxPerIteration=${config.candidates.maxPerIteration}${iterations !== undefined ? ` (--iterations ${iterations} overrides maxIterations)` : ""}`);
  console.log(`[hloop] apply.dryRun is currently ${config.apply.dryRun}${config.apply.dryRun ? " — winners are NOT written to the live agent config; to enable real apply edit loop/config.json (\"apply\": {\"dryRun\": false})" : " — winners WILL be committed to the live agent config"}`);
  console.log(`[hloop] suite: ${suiteGlob ?? "<full suite>"} — the first live run should use --suite "smoke-*"`);
  if (mode !== undefined) console.log(`[hloop] mode: ${mode} (explicit --mode — overrides auto-switching for every iteration)`);

  try {
    const result = await runLoop({
      iterations,
      suiteGlob,
      maxCandidates,
      resumeRunId,
      captureModelFn: () => sessionModelFlag,
      mode,
      callModel: (system, user, options) => callModelViaRegistry(ctx, system, user, options),
      log: (line) => console.log(line),
    });
    console.log(`[hloop] finished: status ${result.status}${result.stopReason ? ` (${result.stopReason})` : ""}, ${result.iterationsCompleted} iteration(s) completed, ${result.budgetSpent} tokens spent`);
    if (result.statePath !== null) console.log(`[hloop] state: ${result.statePath}`);
    if (!result.ok && result.stopReason !== null) console.error(`[hloop] run did not complete: ${result.stopReason}`);
  } catch (err) {
    console.error(`[hloop] runLoop failed: ${errorText(err)}`);
  }
}

async function hloopMine(argv: string[], ctx: ExtensionCommandContext): Promise<void> {
  const {flags, unknown} = parseArgs(argv, ["limit", "project", "scan-only"]);
  if (unknown.length > 0) {
    console.error(`/hloop mine: unknown argument '--${unknown[0]}'`);
    return;
  }
  const limit = intFlag(flags, "limit") ?? 5;
  if (!Number.isInteger(limit) || limit < 1) {
    console.error("/hloop mine: --limit must be an integer >= 1");
    return;
  }
  const projectGlob = strFlag(flags, "project");
  const scanOnly = flags["scan-only"] === true;
  const sessionsRoot = join(realPiAgentDir(), "sessions");
  if (!existsSync(sessionsRoot)) {
    console.error(`[hloop-mine] no sessions directory: ${sessionsRoot}`);
    return;
  }
  console.log(`[hloop-mine] scanning ${sessionsRoot}${projectGlob !== undefined ? ` (project glob: ${projectGlob})` : ""} — deterministic, no model calls ...`);
  const {episodes, filesScanned} = scanSessions(sessionsRoot, {projectGlob});
  const outDir = join(hloopRunsDir, "mine", mineStamp());
  mkdirSync(outDir, {recursive: true});
  const indexPath = join(outDir, "episodes.jsonl");
  writeFileSync(indexPath, episodes.map((e) => JSON.stringify(e)).join("\n") + (episodes.length > 0 ? "\n" : ""));
  console.log(`[hloop-mine] scanned ${filesScanned} session file(s) → ${episodes.length} candidate episode(s); index: ${indexPath}`);
  const top = episodes.slice(0, limit);
  printEpisodes(top, top.length);
  if (scanOnly || top.length === 0) return;

  console.log(`[hloop-mine] drafting ${top.length} task(s) with the session model (real tokens) — drafts land in loop/suite-drafts/ (git-tracked: review them with git diff), nothing touches loop/suite/`);
  const draftsDir = join(extensionRoot, "loop", "suite-drafts");
  mkdirSync(draftsDir, {recursive: true});
  let drafted = 0;
  for (const [i, ep] of top.entries()) {
    try {
      const raw = await callModelViaRegistry(ctx, MINE_SYSTEM_PROMPT, buildDraftPrompt(ep), {temperature: 0.2, maxTokens: 8192});
      const draft = extractDraft(raw);
      // Collision with an earlier draft of the same name → suffix, never overwrite.
      let dirName = draft.name;
      for (let n = 2; existsSync(join(draftsDir, dirName)); n++) dirName = `${draft.name}-${n}`;
      const dir = join(draftsDir, dirName);
      mkdirSync(dir, {recursive: true});
      writeFileSync(join(dir, "TASK.md"), `---\nname: ${draft.name}\ndescription: ${draft.summary.replace(/\n+/g, " ")}\ntimeout_s: 300\n---\n\n${draft.taskMd}\n`);
      writeFileSync(join(dir, "check.ts"), draft.checker.endsWith("\n") ? draft.checker : `${draft.checker}\n`);
      chmodSync(join(dir, "check.ts"), 0o755);
      writeFileSync(join(dir, "draft.json"), `${JSON.stringify({draft, provenance: {episode: ep}}, null, 2)}\n`);
      drafted++;
      console.log(`draft ${i + 1}/${top.length}: ${dir} (${draft.difficulty}) — ${draft.summary.replace(/\n+/g, " ").slice(0, 100)}`);
      console.log(`   preserved challenge: ${draft.challenge.replace(/\n+/g, " ").slice(0, 160)}`);
    } catch (err) {
      console.error(`[hloop-mine] draft ${i + 1}/${top.length} failed: ${errorText(err)}`);
    }
  }
  console.log(`[hloop-mine] ${drafted}/${top.length} draft(s) written under ${draftsDir}`);
  console.log("[hloop-mine] NEXT STEPS (human review gate — the loop never auto-adds tasks):");
  console.log("  1. Review each draft (git diff / read loop/suite-drafts/<name>/): TASK.md + check.ts against the provenance in draft.json; the checker is a DRAFT — verify it against a workspace you build yourself.");
  console.log("  2. ACCEPT: build broken/ (reconstruct from draft.json broken_files + notes) and ref/ (the correct outcome) inside the draft dir, verify check.ts, delete draft.json, then: mv loop/suite-drafts/<name> loop/suite/<name>");
  console.log("  3. REJECT: just rm -rf loop/suite-drafts/<name> (the draft never entered the suite).");
  console.log('  4. Calibrate before a loop run: /hloop start --suite "<new-task-name>" (exact name or category glob like "git-*") — dryRun stays true, nothing is applied.');
}

function hloopStatus(): void {
  const runsDir = hloopRunsDir;
  const latest = hloopLatestRun();
  if (latest === null) {
    console.log("[hloop] no runs recorded (no state.json under runs/)");
  } else {
    const s = latest.state;
    console.log(`[hloop] latest run ${s.runId}: status ${s.status}${s.stopReason ? ` (${s.stopReason})` : ""}`);
    console.log(`  started ${s.startedTs}, updated ${s.updatedTs}, model ${s.model ?? "<pi default>"}, suite ${s.suiteGlob ?? "<full>"}`);
    console.log(`  budget: ${s.budgetSpent}/${s.config.maxTotalTokens} tokens; config: maxIterations ${s.config.maxIterations}, maxCandidates ${s.config.maxCandidates}, dryRun ${s.config.dryRun}`);
    for (const it of s.iterations) {
      const base = it.baseline === null ? "?" : `${it.baseline.passCount}/${it.baseline.total}${it.baseline.cached ? " (cached)" : ""}`;
      const cands = it.candidates.map((c) => `#${c.index}:${c.decision}`).join(", ") || "none";
      const mode = it.mode ? ` [${it.mode}${it.modeReason ? `: ${it.modeReason}` : ""}]` : "";
      console.log(`  iter ${it.index} [${it.phase}]${mode} baseline ${base}${it.decision ? ` — decision: ${it.decision}` : ""}; candidates: ${cands}`);
    }
    console.log(`  state: ${join(runsDir, s.runId, "state.json")}`);
  }
  const entries = readLedger(ledgerPath).slice(-5);
  console.log(`[hloop] last ${entries.length} ledger entr${entries.length === 1 ? "y" : "ies"}:`);
  for (const e of entries) console.log(`  ${JSON.stringify(e)}`);
}

function hloopStop(): void {
  mkdirSync(join(extensionRoot, "loop"), {recursive: true});
  writeFileSync(hloopStopFlagPath, `${new Date().toISOString()}\n`);
  console.log(`[hloop] stop flag created: ${hloopStopFlagPath} — a running loop stops before its next probe/iteration and deletes the flag.`);
}

function hloopRevert(argv: string[]): void {
  const runId = parseArgs(argv).positionals[0];
  if (runId === undefined || runId.startsWith("-")) {
    console.error("usage: /hloop revert <runId>");
    return;
  }
  const res = revertByRunId(runId);
  if (res.ok) {
    console.log(`[hloop] reverted run ${runId}: method ${res.method}${res.sha !== undefined ? `, commit ${res.sha}` : ""}`);
  } else {
    console.error(`[hloop] revert failed for run ${runId}: ${res.error ?? "unknown error"}`);
  }
}

function hloopReport(argv: string[]): void {
  const runId = argv[0] ?? hloopLatestRun()?.runId;
  if (runId === undefined) {
    console.error("[hloop] report: no runId given and no runs recorded");
    return;
  }
  const runDir = join(hloopRunsDir, runId);
  if (!existsSync(runDir)) {
    console.error(`[hloop] report: no run directory ${runDir}`);
    return;
  }
  const reports: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, {withFileTypes: true}).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "report.md") reports.push(full);
    }
  };
  walk(runDir);
  console.log(`[hloop] report for run ${runId} (${reports.length} report.md file(s)):`);
  for (const r of reports) console.log(`  ${r}`);
  const statePath = join(runDir, "state.json");
  if (existsSync(statePath)) {
    try {
      const s = JSON.parse(readFileSync(statePath, "utf8")) as LoopState;
      for (const it of s.iterations) {
        if (it.baseline === null) continue;
        console.log(`  iter ${it.index}: baseline ${it.baseline.passCount}/${it.baseline.total} (${it.baseline.totalTokens} tokens${it.baseline.cached ? ", cached" : ""}) — ${it.decision ?? it.phase}`);
      }
      console.log(`  budget spent: ${s.budgetSpent} tokens; status ${s.status}${s.stopReason ? ` (${s.stopReason})` : ""}`);
    } catch {
      // state unreadable — reports above still listed
    }
  }
}

/**
 * /hloop command group — start | mine | status | stop | revert | report.
 * start runs the recursive optimization loop's state machine (loop/driver.ts
 * runLoop) to completion INSIDE the command handler — the session blocks for
 * the whole loop (nested pi probes + proposer model calls; expect minutes).
 */
function registerHloop(pi: ExtensionAPI): void {
  pi.registerCommand("hloop", {
    description: "recursive optimization loop — start | mine | status | stop | revert <runId> | report [runId]",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const argv = splitCommandArgs(args);
      const sub = argv.shift() ?? "";
      if (sub === "start") return hloopStart(argv, ctx);
      if (sub === "mine") return hloopMine(argv, ctx);
      if (sub === "status") return hloopStatus();
      if (sub === "stop") return hloopStop();
      if (sub === "revert") return hloopRevert(argv);
      if (sub === "report") return hloopReport(argv);
      console.error("usage: /hloop start [--iterations N] [--suite <glob>] [--max-candidates K] [--mode surface|targeted] [--resume <runId>] | mine [--limit N] [--project <glob>] [--scan-only] | status | stop | revert <runId> | report [runId]");
    },
  });
}

/**
 * Replay channel commands (loop/lib/replay.ts + judge.ts): mine tasks from
 * real session history, probe + LLM-judge them. ADVISORY only — not wired
 * into selection (config replay.enabled defaults false) until judge-vs-checker
 * agreement reaches replay.minAgreement via /hloop-calibrate (isCalibrated).
 */
function registerHloopReplayChannel(pi: ExtensionAPI): void {
  pi.registerCommand("hloop-calibrate", {
    description: "judge-vs-checker agreement on suite tasks; verdict calibrated/advisory (default all tasks, --sample N limits)",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const {flags, unknown} = parseArgs(splitCommandArgs(args), ["sample"]);
      if (unknown.length > 0) {
        console.error(`/hloop-calibrate: unknown argument '--${unknown[0]}'`);
        return;
      }
      const sample = intFlag(flags, "sample");
      if (sample !== undefined && (!Number.isInteger(sample) || sample < 1)) {
        console.error("/hloop-calibrate: --sample must be an integer >= 1");
        return;
      }
      let config;
      let tasks;
      try {
        config = loadLoopConfig();
        const root = suiteRoot();
        tasks = listTaskDirs(root).map((dirName) => loadTask(root, dirName)).filter((t) => t.meta !== null && t.shapeErrors.length === 0);
      } catch (err) {
        console.error(`/hloop-calibrate: setup failed: ${errorText(err)}`);
        return;
      }
      if (tasks.length === 0) {
        console.error("/hloop-calibrate: no valid suite tasks found — run `bun run loop/lib/suite.ts validate`");
        return;
      }
      console.log(`[hloop-calibrate] COST WARNING: judge calls on ${sample ?? tasks.length} suite task(s) — real model tokens (trajectories reused from the baseline cache when the fingerprint matches; fresh probes otherwise).`);
      // Judge calibration is KEYED BY THE JUDGE MODEL (roles.judge;
      // session model when unset) and fresh probe rollouts run on the probe
      // model (roles.probe). A calibration measured with judge model A never
      // calibrates judge model B (replay.ts isCalibrated).
      const roles = resolveRoleModels(config.roles, captureModelFlag() ?? null);
      const runId = newRunId();
      const runDir = join(hloopRunsDir, runId);
      try {
        const result = await calibrateJudge({
          sample,
          tasks,
          callModel: (system, user, options) => callModelViaRegistry(ctx, system, user, {...options, model: roles.judge ?? undefined}),
          judgeModel: roles.judge,
          probeModel: roles.probe ?? undefined,
          runDir,
          minAgreement: config.replay.minAgreement,
        });
        console.log(`[hloop-calibrate] run ${runId} — ${result.rows.length} task(s), trajectories: ${result.cacheHits} cached / ${result.freshProbes} fresh (judge model: ${roles.judge ?? "<session default>"})`);
        console.log("| task | checker | judge | agree | src | rationale |");
        for (const r of result.rows) {
          const agree = (r.judgeScore >= 7) === r.checkerPass ? "✓" : "✗";
          console.log(`| ${r.task} | ${r.checkerPass ? "pass" : "FAIL"} | ${r.judgeScore}${r.abstained ? " (abst)" : ""} | ${agree} | ${r.trajectorySource} | ${r.rationale} |`);
        }
        const pct = result.agreement === null ? "n/a" : `${(result.agreement * 100).toFixed(0)}%`;
        console.log(`[hloop-calibrate] agreement: ${pct} (threshold ${config.replay.minAgreement})`);
        console.log(`[hloop-calibrate] verdict: ${result.calibrated ? "CALIBRATED" : "ADVISORY — replay channel stays advisory until agreement ≥ " + config.replay.minAgreement}`);
        console.log(`[hloop-calibrate] report: ${result.reportPath}`);
      } catch (err) {
        console.error(`[hloop-calibrate] failed: ${errorText(err)}`);
      }
    },
  });

  pi.registerCommand("hloop-replay", {
    description: "mine replay tasks from real sessions, probe + judge them (--sample N probes, --mine M candidates)",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const {flags, unknown} = parseArgs(splitCommandArgs(args), ["sample", "mine"]);
      if (unknown.length > 0) {
        console.error(`/hloop-replay: unknown argument '--${unknown[0]}'`);
        return;
      }
      const sample = intFlag(flags, "sample");
      const mine = intFlag(flags, "mine");
      for (const [name, value] of [["--sample", sample], ["--mine", mine]] as const) {
        if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
          console.error(`/hloop-replay: ${name} must be an integer >= 1`);
          return;
        }
      }
      const config = loadLoopConfig();
      if (!config.replay.enabled) {
        console.log("[hloop-replay] NOTE: replay channel is NOT wired into selection (config replay.enabled=false) — this run is advisory evidence only.");
      }
      const gate = isCalibrated(readLedger(), config.replay.minAgreement, resolveRoleModels(config.roles, captureModelFlag() ?? null).judge);
      console.log(`[hloop-replay] calibration gate: ${gate.calibrated ? "calibrated" : "advisory"}${gate.agreement === null ? " (never calibrated — run /hloop-calibrate first)" : ` (agreement ${(gate.agreement * 100).toFixed(0)}% from ${gate.ts})`}`);
      console.log("[hloop-replay] COST WARNING: probes run real nested pi sessions on real-task prompts (up to 300s each) + one judge call per probe — real model tokens.");
      const runId = newRunId();
      const roles = resolveRoleModels(config.roles, captureModelFlag() ?? null);
      try {
        const result = await runReplayChannel({
          sample: sample ?? 3,
          mine: mine ?? 8,
          runId,
          callModel: (system, user, options) => callModelViaRegistry(ctx, system, user, {...options, model: roles.judge ?? undefined}),
          judgeModel: roles.judge,
          probeModel: roles.probe ?? undefined,
        });
        if (result.rows.length === 0) {
          console.log(`[hloop-replay] no replay candidates qualified — report: ${result.reportPath}`);
          return;
        }
        for (const r of result.rows) {
          console.log(`== replay ${r.taskId} [${r.quality}] ==`);
          console.log(`  provenance: ${r.provenance}`);
          console.log(`  judge: ${r.judge.score}/10${r.judge.abstained ? " (ABSTAINED — neutral 5)" : ""} — ${r.judge.rationale}`);
          console.log(`  tokens: ${r.tokens}, exit: ${r.exit}${r.timedOut ? " (TIMED OUT)" : ""}, ${r.durationMs}ms`);
        }
        console.log(`[hloop-replay] report: ${result.reportPath}`);
        console.log(`[hloop-replay] ledger: ${result.rows.length} kind-"replay" entr(y|ies) in run-history.jsonl`);
      } catch (err) {
        console.error(`[hloop-replay] failed: ${errorText(err)}`);
      }
    },
  });
}

export default function (pi: ExtensionAPI) {
  registerHloop(pi);
  registerHloopReplayChannel(pi);

  pi.registerCommand("harness", {
    description: "Run an agent harness improvement cycle (see PLAN.md)",
    handler: async () => {
      pi.sendUserMessage(CYCLE_PROMPT);
    },
  });

  pi.registerCommand("harness-report", {
    description: "Generate the harness HTML session report (./stats.ts --html)",
    handler: async () => {
      pi.sendUserMessage(
        "Generate the harness HTML report: run `./stats.ts --html` and report the output path. If harness-facets.json exists, ./stats.ts merges it automatically.",
      );
    },
  });

  // Confirm step: open the findings file in plannotator's annotation UI and
  // block until the user is done, then hand their notes back to the agent.
  pi.registerTool({
    name: "harness_annotate_findings",
    label: "Annotate Findings",
    description: "Open a harness findings markdown file in the browser annotation UI so the user can leave notes, comments, and next-step marks. Blocks until the user finishes; returns their feedback text.",
    parameters: Type.Object({
      filePath: Type.String({description: "Path to the findings .md file"}),
    }),
    async execute(_toolCallId, params) {
      const response: any = await new Promise((resolve) => {
        pi.events.emit("plannotator:request", {
          requestId: crypto.randomUUID(),
          action: "annotate",
          payload: {filePath: params.filePath, gate: true},
          respond: resolve,
        });
      });
      if (response?.status !== "handled") {
        return {
          content: [{type: "text", text: `Plannotator unavailable: ${response?.error ?? JSON.stringify(response)}`}],
          details: {ok: false},
        };
      }
      const r = response.result ?? {};
      const text = r.feedback || (r.exit ? "(user closed the UI without notes)" : "(no notes)");
      return {
        content: [{type: "text", text}],
        details: {ok: true, approved: r.approved ?? null, exit: r.exit ?? null},
      };
    },
  });
}
