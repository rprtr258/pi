#!/usr/bin/env bun
/**
 * Minimal assertion harness for the standalone verification scripts
 * (loop/apply-test.ts, loop/chaos-*.ts): one printed line per check, a
 * failures list for the summary, and a non-zero exit code when anything
 * failed.
 */
export class Checks {
  private readonly problems: string[] = [];

  check(what: string, ok: boolean, detail = ""): void {
    if (ok) {
      console.log(`PASS  ${what}`);
      return;
    }
    this.problems.push(detail === "" ? what : `${what} — ${detail}`);
    console.log(`FAIL  ${what}${detail === "" ? "" : ` — ${detail}`}`);
  }

  /** Record an unexpected script-level error (crash paths). */
  failure(what: string, detail = ""): void {
    this.check(what, false, detail);
  }

  /** Print the script-level verdict; returns the process exit code (0 | 1). */
  finish(label: string): number {
    if (this.problems.length === 0) {
      console.log(`${label}: ALL PASS`);
      return 0;
    }
    console.log(`${label}: ${this.problems.length} FAILURE(S)`);
    for (const problem of this.problems) console.log(`  ${problem}`);
    return 1;
  }
}
