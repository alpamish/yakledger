import { describe, expect, it } from "vitest";
import { resolveProjectExpenseCostCenterId } from "@/lib/project-expense-dimensions";

describe("resolveProjectExpenseCostCenterId", () => {
  it("inherits the project's default when no explicit cost center is selected", () => {
    expect(resolveProjectExpenseCostCenterId("", "default-center")).toBe("default-center");
  });

  it("uses an explicitly selected cost center instead of the project default", () => {
    expect(resolveProjectExpenseCostCenterId("selected-center", "default-center")).toBe("selected-center");
  });

  it("leaves the dimension empty when neither selection nor project default exists", () => {
    expect(resolveProjectExpenseCostCenterId("", null)).toBeUndefined();
    expect(resolveProjectExpenseCostCenterId("", undefined)).toBeUndefined();
  });
});
