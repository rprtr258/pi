import {describe, expect, test} from "bun:test";

import {Checks} from "./checks.ts";

describe("Checks", () => {
  test("passing checks print and produce exit code 0", () => {
    const checks = new Checks();
    checks.check("a", true);
    expect(checks.finish("label")).toBe(0);
  });

  test("failing checks are collected with their detail and fail the run", () => {
    const checks = new Checks();
    checks.check("ok one", true);
    checks.check("bad one", false, "expected x");
    checks.failure("crash", "boom");
    expect(checks.finish("label")).toBe(1);
  });
});
