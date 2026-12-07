import {
  adjustContractorReceivable,
  MINIMUM_CONTRACTOR_RECEIVABLE_MINOR,
} from "@/lib/contractor-financials";

describe("adjustContractorReceivable", () => {
  it("converts negative and sub-AFN-1000 receivables to zero", () => {
    expect(adjustContractorReceivable(-500)).toBe(0);
    expect(adjustContractorReceivable(0)).toBe(0);
    expect(adjustContractorReceivable(999.99)).toBe(0);
  });

  it("preserves receivables at and above AFN 1000", () => {
    expect(adjustContractorReceivable(1_000)).toBe(1_000);
    expect(adjustContractorReceivable(1_250.75)).toBe(1_250.75);
  });

  it("uses AFN minor units at the threshold boundary", () => {
    expect(MINIMUM_CONTRACTOR_RECEIVABLE_MINOR).toBe(100_000);
    expect(adjustContractorReceivable(999.994)).toBe(0);
    expect(adjustContractorReceivable(999.995)).toBe(1_000);
  });

  it("rejects non-finite amounts instead of silently adjusting them", () => {
    expect(() => adjustContractorReceivable(Number.NaN)).toThrow(RangeError);
    expect(() => adjustContractorReceivable(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
