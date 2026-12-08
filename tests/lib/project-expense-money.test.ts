import { describe, expect, it } from "vitest";
import {
  formatProjectExpenseMinor,
  parseProjectExpenseAmountMinor,
} from "@/lib/project-expense-money";

describe("project expense money helpers", () => {
  describe("parseProjectExpenseAmountMinor", () => {
    it.each([
      ["1", 100],
      ["1.2", 120],
      ["1.20", 120],
      ["  1250.75  ", 125075],
      ["999999999999.99", 99999999999999],
    ])("converts %s to integer minor units", (input, expected) => {
      expect(parseProjectExpenseAmountMinor(input)).toBe(expected);
    });

    it.each([
      "",
      "0",
      "0.00",
      "-1",
      "+1",
      "1,000.00",
      "1.234",
      ".50",
      "1.",
      "1e3",
      "1000000000000.00",
      "abc",
    ])("rejects invalid or non-positive amount %s", (input) => {
      expect(parseProjectExpenseAmountMinor(input)).toBeNull();
    });
  });

  describe("formatProjectExpenseMinor", () => {
    it("formats integer minor units as a two-decimal currency amount", () => {
      expect(formatProjectExpenseMinor(125050, "AFN")).toContain("1,250.50");
    });

    it("falls back safely for an invalid currency code", () => {
      expect(formatProjectExpenseMinor(12345, "ABCD")).toBe("123.45 ABCD");
    });
  });
});
