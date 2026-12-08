/**
 * Parse a user-entered major-unit amount into the ledger's integer minor units.
 * YakLedger's current accounting money contract uses two decimal places.
 */
export function parseProjectExpenseAmountMinor(value: string): number | null {
  const normalized = value.trim();
  const match = /^(\\d{1,12})(?:\\.(\\d{1,2}))?$/.exec(normalized);
  if (!match) return null;

  const minor =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  return minor;
}

export function formatProjectExpenseMinor(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value / 100);
  } catch {
    return `${(value / 100).toFixed(2)} ${currency}`;
  }
}
