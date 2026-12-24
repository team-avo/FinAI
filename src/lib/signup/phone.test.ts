import { describe, expect, it } from "vitest";
import { indianMobile, prettyIndianMobile } from "./phone";

describe("indianMobile", () => {
  it("reads the ways people type an Indian mobile number", () => {
    for (const typed of [
      "98765 43210",
      "+91 98765 43210",
      "919876543210",
      "09876543210",
      "9876-543-210",
    ]) {
      expect(indianMobile(typed)).toBe("+919876543210");
    }
  });

  it("refuses numbers that aren't Indian mobiles", () => {
    expect(indianMobile("12345 67890")).toBeNull();
    expect(indianMobile("98765")).toBeNull();
    expect(indianMobile("+44 7700 900123")).toBeNull();
  });

  it("formats for showing", () => {
    expect(prettyIndianMobile("+919876543210")).toBe("+91 98765 43210");
  });
});
