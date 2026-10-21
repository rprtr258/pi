#!/usr/bin/env bun
/**
 * Shared argv parsing for the /hloop commands and the CLI scripts.
 *
 * Grammar: a flag is `--name value`, `--name=value`, or a valueless
 * `--name` (parsed as boolean `true`); a token starting with `--` is never
 * consumed as a value. `--` ends flag parsing; everything after it (and all
 * non-flag tokens) are positionals. One layer of matching surrounding quotes
 * is stripped from values and positionals (pi's slash-command tokenizer
 * preserves them). A repeated flag keeps its LAST value.
 *
 * Unknown-flag rejection is the caller's policy: pass `knownFlags` to get
 * an `unknown` list back, or ignore it to stay lenient.
 */
export type ParsedArgs = {
  /** `--name value` / `--name=value` → string; valueless `--name` → true. */
  flags: Record<string, string | true>,
  /** Non-flag tokens in order. */
  positionals: string[],
  /** Parsed flags whose name is not in `knownFlags` (empty when omitted). */
  unknown: string[],
};

export function parseArgs(argv: string[], knownFlags?: readonly string[]): ParsedArgs {
  const flags: Record<string, string | true> = {};
  const positionals: string[] = [];
  let positionalOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (positionalOnly) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      positionals.push(unquote(arg));
      continue;
    }
    const name = arg.slice(2);
    const eq = name.indexOf("=");
    if (eq !== -1) {
      flags[name.slice(0, eq)] = unquote(name.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[name] = unquote(next);
      i++;
    } else {
      flags[name] = true;
    }
  }
  const unknown = knownFlags === undefined ? [] : Object.keys(flags).filter((name) => !knownFlags.includes(name));
  return {flags, positionals, unknown};
}

/**
 * Tokenize a slash-command argument string into parseArgs' argv form:
 * whitespace-separated, empty tokens dropped (pi passes the raw string).
 */
export function splitCommandArgs(raw: string): string[] {
  return raw.trim().split(/\s+/).filter(Boolean);
}

/** Strip one layer of matching surrounding quotes (pi's slash-command tokenizer keeps them). */
function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Integer flag value: undefined when absent, the number when the value
 * parses as an integer, NaN otherwise — so `Number.isInteger(n) && n >= 1`
 * at the call site rejects valueless flags and junk alike.
 */
export function intFlag(flags: ParsedArgs["flags"], name: string): number | undefined {
  const value = flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") return NaN;
  const n = Number(value);
  return Number.isInteger(n) ? n : NaN;
}

/** String flag value: undefined when absent or valueless. */
export function strFlag(flags: ParsedArgs["flags"], name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" ? value : undefined;
}
