import {describe, expect, test} from "bun:test";

import {errorText} from "./errors.ts";

describe("errorText", () => {
  test("Error → message; other throwables → string form", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("plain string")).toBe("plain string");
    expect(errorText(42)).toBe("42");
    expect(errorText(undefined)).toBe("undefined");
  });
});
