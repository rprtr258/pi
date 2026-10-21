#!/usr/bin/env bun
/**
 * Chaos scenario (c) — "killed between write and commit", simulated by
 * design: an apply that died after writing files but before committing
 * leaves UNCOMMITTED residue under the managed paths; the dirty-tree
 * preflight makes the NEXT apply (and revert) REFUSE until the residue is
 * resolved manually. This script reproduces exactly that state on a TEMP
 * agent-dir git repo (never the real ~/.pi/agent) and asserts:
 *   1. a pre-dirty managed path + a real (dryRun: false) applyCandidate →
 *      decision "rejected" with the dirty-tree reason, BEFORE any write;
 *   2. after the residue is committed (the manual resolution the preflight
 *      demands), the SAME apply succeeds.
 *
 *   bun run loop/chaos-apply-refusal.ts     exit 0 = scenario passed
 */
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {applyCandidate, DEFAULT_LOOP_CONFIG, runGit} from "./lib/apply.ts";
import {Checks} from "./lib/checks.ts";
import type {ProposedCandidate} from "./lib/proposer.ts";

const root = mkdtempSync(join(tmpdir(), "hloop-chaos-apply-"));
const agentDir = join(root, "agent");
// Fixture setup must never proceed on a silently failed git call.
const git = (args: string[]): void => {
  const res = runGit(agentDir, args);
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
};

// 1. Fake agent config repo with a committed baseline.
mkdirSync(join(agentDir, "skills", "x"), {recursive: true});
writeFileSync(join(agentDir, "AGENTS.md"), "# base agents\n");
writeFileSync(join(agentDir, "skills/x/SKILL.md"), "---\ndescription: x\n---\nbase skill body\n");
git(["init", "-q"]);
git(["config", "user.email", "harness-loop-chaos@example.invalid"]);
git(["config", "user.name", "harness-loop-chaos"]);
git(["add", "AGENTS.md", "skills/"]);
git(["commit", "-q", "-m", "seed"]);

const winner: ProposedCandidate = {
  rationale: "chaos: kill-between-write-and-commit simulation",
  edits: [{path: "AGENTS.md", content: "# base agents\n\nimproved by the loop\n"}],
  fingerprint: "chaos-fp",
  verdict: "accepted",
  reasons: [],
};
const applyOnce = () =>
  applyCandidate({
    candidates: [winner],
    winner,
    runId: "chaos-apply-refusal",
    config: {...DEFAULT_LOOP_CONFIG, apply: {dryRun: false}},
    agentDir,
    ledgerPath: join(root, "history.jsonl"),
  });

const checks = new Checks();

// 2. Simulate the crash residue: files written, commit never happened.
writeFileSync(join(agentDir, "AGENTS.md"), "# base agents\n# half-applied loop write (residue)\n");

// 3. The NEXT apply must refuse on the dirty-tree preflight, before any write.
const refused = applyOnce();
checks.check(`next apply refuses on a dirty tree (decision=${refused.decision})`, refused.decision === "rejected");
checks.check(`rejection cites the dirty managed paths (${JSON.stringify(refused.reasons)})`, refused.reasons.some((r) => r.includes("working tree dirty")));
checks.check("refusal happened BEFORE any write (residue untouched)", readFileSync(join(agentDir, "AGENTS.md"), "utf8").includes("half-applied loop write"));

// 4. Manual resolution (commit the residue) → the same apply now proceeds.
git(["add", "AGENTS.md"]);
git(["commit", "-q", "-m", "manual resolution of the half-applied loop write"]);
const applied = applyOnce();
checks.check(`apply succeeds after the residue is resolved (decision=${applied.decision})`, applied.decision === "applied");
checks.check("apply wrote the candidate content", readFileSync(join(agentDir, "AGENTS.md"), "utf8") === "# base agents\n\nimproved by the loop\n");

rmSync(root, {recursive: true, force: true});
process.exitCode = checks.finish("chaos-apply-refusal");
