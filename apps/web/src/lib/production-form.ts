/**
 * The form on the Production page: dollars on screen, stored units in Convex.
 * `charge.amount_refunded` is stored in cents, `wallet.balanceUsd` in dollars.
 */

export const STATUS_FIELD = "charge.status";
export const AMOUNT_FIELD = "charge.amount_refunded";
export const BALANCE_FIELD = "wallet.balanceUsd";

type Values = Record<string, string | number | boolean>;

export interface ProductionDraft {
  status: string;
  amount: string;
}

/** The change this demo is about: a teammate already refunded, or the wallet ran low. */
const SUGGESTED = {
  charge: { status: "refunded", amount: "99.00" },
  wallet: { status: "", amount: "1.50" },
} as const;

/** Dollars typed by a person, or null when it is not an amount of zero or more. */
export function parseUsd(text: string): number | null {
  const trimmed = text.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  return Number(trimmed);
}

export function differsFromAgent(values: Values, baseline: Values): boolean {
  return Object.entries(values).some(
    ([field, value]) => value !== baseline[field],
  );
}

/**
 * While production still matches what the agent saw, the form suggests the
 * change to make. After that it shows what production holds.
 */
export function initialDraft(record: {
  fields: Values;
  baseline: Values;
}): ProductionDraft {
  const wallet = BALANCE_FIELD in record.baseline;
  if (!differsFromAgent(record.fields, record.baseline)) {
    return wallet ? SUGGESTED.wallet : SUGGESTED.charge;
  }
  const amount = wallet
    ? Number(record.fields[BALANCE_FIELD])
    : Number(record.fields[AMOUNT_FIELD]) / 100;
  return {
    status: String(record.fields[STATUS_FIELD] ?? ""),
    amount: amount.toFixed(2),
  };
}

/** What to store, or null when the amount is missing or not a number. */
export function toProductionValues(
  draft: ProductionDraft,
  amountField: typeof AMOUNT_FIELD | typeof BALANCE_FIELD,
): Values | null {
  const usd = parseUsd(draft.amount);
  if (usd === null) return null;
  if (amountField === BALANCE_FIELD) return { [BALANCE_FIELD]: usd };
  return {
    [STATUS_FIELD]: draft.status,
    [AMOUNT_FIELD]: Math.round(usd * 100),
  };
}
