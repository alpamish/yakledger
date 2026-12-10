import { attendancePaidDayFactor, calculatePaidAttendanceDays } from "@/lib/attendance-pay";

describe("attendance paid-day factors", () => {
  it("pays present, holiday, and off days at 100%", () => {
    for (const status of ["PRESENT", "HOLIDAY", "OFF_DAY"]) {
      expect(attendancePaidDayFactor(status)).toBe(1);
    }
  });

  it("pays sick and half days at 50%", () => {
    expect(attendancePaidDayFactor("SICK")).toBe(0.5);
    expect(attendancePaidDayFactor("HALF_DAY")).toBe(0.5);
  });

  it("pays absent and generic leave at zero", () => {
    expect(attendancePaidDayFactor("ABSENT")).toBe(0);
    expect(attendancePaidDayFactor("LEAVE")).toBe(0);
    expect(attendancePaidDayFactor("UNKNOWN")).toBe(0);
  });

  it("sums mixed attendance with half-day precision", () => {
    expect(calculatePaidAttendanceDays([
      { status: "PRESENT" }, { status: "SICK" }, { status: "HALF_DAY" },
      { status: "HOLIDAY" }, { status: "OFF_DAY" }, { status: "ABSENT" },
      { status: "LEAVE" },
    ])).toBe(4);
  });
});
