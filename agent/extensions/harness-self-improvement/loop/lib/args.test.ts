import {describe, expect, test} from "bun:test";

import {intFlag, parseArgs, splitCommandArgs, strFlag} from "./args.ts";

describe("splitCommandArgs", () => {
  test("whitespace tokens, empties dropped, trims the raw string", () => {
    expect(splitCommandArgs("  start --suite   smoke-*  ")).toEqual(["start", "--suite", "smoke-*"]);
    expect(splitCommandArgs("")).toEqual([]);
  });
});

describe("parseArgs", () => {
  test("--name value, --name=value and valueless forms", () => {
    const {flags} = parseArgs(["--suite", "smoke-*", "--limit=3", "--dry-run"]);
    expect(flags).toEqual({"suite": "smoke-*", "limit": "3", "dry-run": true});
  });

  test("a following --token is never consumed as a value; it becomes a valueless flag", () => {
    const {flags} = parseArgs(["--fixture", "--dry-run"]);
    expect(flags).toEqual({fixture: true, "dry-run": true});
  });

  test("positionals and the -- separator", () => {
    const {flags, positionals} = parseArgs(["run-1", "--cached", "--", "--not-a-flag", "x"]);
    expect(flags).toEqual({cached: true});
    expect(positionals).toEqual(["run-1", "--not-a-flag", "x"]);
  });

  test("one layer of matching quotes is stripped", () => {
    const {flags, positionals} = parseArgs(['--suite', '"smoke-*"', "'abc'"]);
    expect(flags.suite).toBe("smoke-*");
    expect(positionals).toEqual(["abc"]);
  });

  test("a repeated flag keeps the last value", () => {
    const {flags} = parseArgs(["--sample", "2", "--sample", "5"]);
    expect(flags.sample).toBe("5");
  });

  test("unknown is empty without knownFlags and lists unlisted flags with them", () => {
    expect(parseArgs(["--a", "1"]).unknown).toEqual([]);
    const {unknown} = parseArgs(["--a", "1", "--b", "--c=2"], ["a", "c"]);
    expect(unknown).toEqual(["b"]);
  });
});

describe("strFlag", () => {
  test("absent or valueless → undefined; value → string", () => {
    const {flags} = parseArgs(["--a", "x", "--b"]);
    expect(strFlag(flags, "a")).toBe("x");
    expect(strFlag(flags, "b")).toBeUndefined();
    expect(strFlag(flags, "missing")).toBeUndefined();
  });
});

describe("intFlag", () => {
  test("absent → undefined; string integer → number; junk or boolean → NaN", () => {
    const {flags} = parseArgs(["--a", "3", "--b", "2.5", "--c", "x", "--d"]);
    expect(intFlag(flags, "a")).toBe(3);
    expect(intFlag(flags, "b")).toBeNaN();
    expect(intFlag(flags, "c")).toBeNaN();
    expect(intFlag(flags, "d")).toBeNaN();
    expect(intFlag(flags, "missing")).toBeUndefined();
  });

  test("call-site validation pattern rejects NaN and sub-1", () => {
    const {flags} = parseArgs(["--limit", "0", "--sample", "--mine", "4"]);
    const limit = intFlag(flags, "limit") ?? NaN;
    const sample = intFlag(flags, "sample") ?? NaN;
    const mine = intFlag(flags, "mine") ?? NaN;
    expect(Number.isInteger(limit) && limit >= 1).toBe(false);
    expect(Number.isInteger(sample) && sample >= 1).toBe(false);
    expect(Number.isInteger(mine) && mine >= 1).toBe(true);
  });
});
