export const ATTENDANCE_PAID_DAY_FACTORS: Readonly<Record<string, number>> = {
  PRESENT: 1,
  HALF_DAY: 0.5,
  SICK: 0.5,
  HOLIDAY: 1,
  OFF_DAY: 1,
  ABSENT: 0,
  LEAVE: 0,
};

export function attendancePaidDayFactor(status: string): number {
  return ATTENDANCE_PAID_DAY_FACTORS[status] ?? 0;
}

export function calculatePaidAttendanceDays(records: readonly { status: string }[]): number {
  return records.reduce((total, record) => total + attendancePaidDayFactor(record.status), 0);
}
