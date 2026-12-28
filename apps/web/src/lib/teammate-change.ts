/**
 * The other person in the demo: a teammate who changes production while a
 * pull request waits. The change is a normal edit of the visitor's
 * `sandboxProduction` records, the same one the Production page saves.
 */

import {
  HEDRA_WALLET_SPENT_BALANCE_USD,
  HEDRA_WALLET_STARTING_BALANCE_USD,
} from "@sikto/registry";
import type { ChangeSetBundle } from "@sikto/ui";

export type DemoCase = "hedra" | "double-billing";

export interface ProductionRecordState {
  connector: string;
  fields: Record<string, unknown>;
  baseline: Record<string, unknown>;
}

export interface ProductionUpdate {
  connector: string;
  resourceType: string;
  resourceId: string;
  field: string;
  value: string | number;
}

const WALLET_FIELD = "wallet.balanceUsd";
const REFUNDED_FIELD = "charge.amount_refunded";

const CHARGE = {
  connector: "stripe",
  resourceType: "charge",
  resourceId: "ch_456",
};
const WALLET = {
  connector: "hedra",
  resourceType: "wallet",
  resourceId: "hedra_wallet",
};

/** The edits that make the teammate's change, or take it back. */
export function teammateUpdates(
  demoCase: DemoCase,
  changed: boolean,
): ProductionUpdate[] {
  if (demoCase === "hedra") {
    return [
      {
        ...WALLET,
        field: WALLET_FIELD,
        value: changed ? HEDRA_WALLET_SPENT_BALANCE_USD : HEDRA_WALLET_STARTING_BALANCE_USD,
      },
    ];
  }
  return [
    { ...CHARGE, field: REFUNDED_FIELD, value: changed ? 9900 : 0 },
    {
      ...CHARGE,
      field: "charge.status",
      value: changed ? "refunded" : "succeeded",
    },
  ];
}

export function demoCaseOf(steps: readonly { connector: string }[]): DemoCase {
  return steps.some((step) => step.connector === "hedra")
    ? "hedra"
    : "double-billing";
}

/** True when a record of this case no longer matches its first value. */
export function productionChanged(
  records: readonly ProductionRecordState[] | undefined,
  demoCase: DemoCase,
): boolean {
  const connector = demoCase === "hedra" ? "hedra" : "stripe";
  return (records ?? []).some(
    (record) =>
      record.connector === connector &&
      Object.entries(record.baseline).some(
        ([field, value]) =>
          JSON.stringify(value) !== JSON.stringify(record.fields[field]),
      ),
  );
}

function agentSawWallet(bundle: ChangeSetBundle): number | undefined {
  const snapshot = (bundle.readSnapshots ?? []).find(
    (entry) => entry.connector === "hedra",
  );
  if (!snapshot) return undefined;
  try {
    const values = JSON.parse(snapshot.watchedValuesJson) as Record<
      string,
      unknown
    >;
    const balance = values[WALLET_FIELD];
    return typeof balance === "number" ? balance : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the visitor can do as the teammate for this pull request.
 *
 * - `ready`: production still matches what the agent saw.
 * - `changed`: it no longer does, so the next approval stops.
 * - `none`: the change would not touch this plan.
 */
export function teammateState(
  bundle: ChangeSetBundle | undefined,
  records: readonly ProductionRecordState[] | undefined,
): "ready" | "changed" | "none" {
  if (!bundle || bundle.changeSet.kind !== "NORMAL") return "none";
  if (bundle.changeSet.status !== "OPEN") return "none";
  if (demoCaseOf(bundle.steps) === "hedra") {
    const seen = agentSawWallet(bundle);
    if (seen === undefined) return "none";
    const wallet = (records ?? []).find(
      (record) => record.connector === "hedra",
    );
    const live = wallet?.fields[WALLET_FIELD] ?? HEDRA_WALLET_STARTING_BALANCE_USD;
    if (live !== seen) return "changed";
    return seen > HEDRA_WALLET_SPENT_BALANCE_USD ? "ready" : "none";
  }
  const refunds = bundle.steps.some(
    (step) => step.action === "refunds.create" && !step.omitted,
  );
  if (!refunds) return "none";
  return productionChanged(records, "double-billing") ? "changed" : "ready";
}
