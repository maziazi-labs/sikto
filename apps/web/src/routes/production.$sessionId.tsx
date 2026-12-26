import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useEffect, useState, type FormEvent } from "react";

import { Button, Field } from "@sikto/ui";

export const Route = createFileRoute("/production/$sessionId")({
  component: ProductionPage,
});

interface ProductionRecord {
  _id: string;
  connector: string;
  resourceType: string;
  resourceId: string;
  fields: Record<string, string | number | boolean>;
  baseline: Record<string, string | number | boolean>;
  updatedAt: number;
}

interface SessionChangeSet {
  _id: string;
  status: string;
  title: string;
  createdAt: number;
}

interface BundleSnapshot {
  connector: string;
  resourceType: string;
  resourceId: string;
}

const getForSessionRef = makeFunctionReference<
  "query",
  { demoSessionId: string },
  ProductionRecord[]
>("sandboxProduction:getForSession");
const seedRef = makeFunctionReference<
  "mutation",
  { demoSessionId: string },
  { demoSessionId: string }
>("sandboxProduction:seed");
const updateFieldRef = makeFunctionReference<
  "mutation",
  {
    demoSessionId: string;
    connector: string;
    resourceType: string;
    resourceId: string;
    field: string;
    value: string | number | boolean;
  },
  { field: string; value: string | number | boolean }
>("sandboxProduction:updateField");
const listBySessionRef = makeFunctionReference<
  "query",
  { sessionId: string; orgId?: string; demoSessionId?: string },
  SessionChangeSet[]
>("changeSets:listBySession");
const getBundleRef = makeFunctionReference<
  "query",
  { changeSetId: string; orgId?: string; demoSessionId?: string },
  { readSnapshots: BundleSnapshot[] } | null
>("changeSets:getBundle");

const FIELD_OPTIONS: Record<string, readonly string[]> = {
  "subscription.plan": ["pro", "starter", "enterprise"],
  "invoice.state": ["open", "paid", "past_due"],
  "charge.status": ["succeeded", "refunded"],
};

/** Money fields name their unit; values stay in the stored unit (cents / USD). */
const FIELD_META: Record<string, { hint?: string; step?: string }> = {
  "charge.amount_refunded": {
    hint: "Amount refunded, in cents. 9900 = $99.00.",
    step: "1",
  },
  "invoice.amount_paid": {
    hint: "Amount paid so far, in cents.",
    step: "1",
  },
  "wallet.balanceUsd": {
    hint: "Simulated Hedra wallet balance, in US dollars.",
    step: "any",
  },
  "subscription.seats": { step: "1" },
};

function fieldLabel(field: string): string {
  if (field === "charge.amount_refunded") return "charge.amount_refunded (cents)";
  if (field === "invoice.amount_paid") return "invoice.amount_paid (cents)";
  if (field === "wallet.balanceUsd") return "wallet.balanceUsd (USD)";
  return field;
}

function recordTitle(record: ProductionRecord): string {
  if (record.connector === "hedra" && record.resourceType === "wallet") {
    return "Hedra wallet";
  }
  if (record.resourceType === "charge") return `Charge ${record.resourceId}`;
  return `${record.resourceType} ${record.resourceId}`;
}

/** The oldest still-open pull request of the session, if there is one. */
function pickOpenChangeSet(
  list: SessionChangeSet[] | undefined,
): SessionChangeSet | undefined {
  if (!list || list.length === 0) return undefined;
  const byAge = [...list].sort((a, b) => a.createdAt - b.createdAt);
  return (
    byAge.find((item) => item.status === "OPEN") ??
    byAge.find((item) => item.status === "CONFLICT")
  );
}

function isCharge(record: ProductionRecord): boolean {
  return (
    record.connector === "stripe" &&
    record.resourceType === "charge" &&
    record.resourceId === "ch_456"
  );
}

function isWallet(record: ProductionRecord): boolean {
  return (
    record.connector === "hedra" &&
    record.resourceType === "wallet" &&
    record.resourceId === "hedra_wallet"
  );
}

function ProductionPage() {
  const { sessionId } = Route.useParams();
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;

  return (
    <div className="space-y-6">
      <header className="space-y-2 border-l-4 border-role-production pl-4">
        <p className="text-support font-semibold uppercase tracking-[0.2em] text-role-production">
          Production · Simulated
        </p>
        <h1 className="text-title font-semibold tracking-tight text-ink-primary">
          Production console
        </h1>
        <p className="max-w-3xl text-body text-ink-body">
          You are now the other person — the one changing production data. Session{" "}
          <code className="break-all rounded-control bg-surface-raised px-1.5 py-0.5 font-mono text-support">
            {sessionId}
          </code>
          . Change a value here, save, then merge in the other tab: it will
          stop because production changed.
        </p>
      </header>

      {convexUrl ? (
        <ProductionForms sessionId={sessionId} />
      ) : (
        <div className="rounded-panel border border-role-permanent bg-surface-raised p-4 text-support text-ink-body">
          VITE_CONVEX_URL is not configured; real cross-tab drift requires the
          Convex backend.
        </div>
      )}
    </div>
  );
}

function ProductionForms({ sessionId }: { sessionId: string }) {
  const records = useQuery(getForSessionRef, { demoSessionId: sessionId });
  const changeSets = useQuery(listBySessionRef, {
    sessionId,
    orgId: "demo-org",
    demoSessionId: sessionId,
  }) as SessionChangeSet[] | undefined;
  const openChangeSet = pickOpenChangeSet(changeSets);
  const bundle = useQuery(
    getBundleRef,
    openChangeSet
      ? {
          changeSetId: openChangeSet._id,
          orgId: "demo-org",
          demoSessionId: sessionId,
        }
      : "skip",
  ) as { readSnapshots: BundleSnapshot[] } | null | undefined;
  const seed = useMutation(seedRef);
  const updateField = useMutation(updateFieldRef);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void seed({ demoSessionId: sessionId }).catch((error: unknown) => {
      setMessage(error instanceof Error ? error.message : String(error));
    });
  }, [seed, sessionId]);

  async function saveRecord(event: FormEvent<HTMLFormElement>, record: ProductionRecord) {
    event.preventDefault();
    const form = event.currentTarget;
    setSaving(true);
    setMessage(null);
    try {
      let changed = 0;
      for (const [field, baselineValue] of Object.entries(record.baseline)) {
        const input = form.elements.namedItem(field) as
          | HTMLInputElement
          | HTMLSelectElement
          | null;
        if (!input) continue;
        const raw = input.value;
        let value: string | number | boolean;
        if (typeof baselineValue === "number") {
          const parsed = Number(raw);
          if (raw.trim() === "" || !Number.isFinite(parsed)) {
            throw new Error(`"${field}" must be a number.`);
          }
          value = parsed;
        } else if (typeof baselineValue === "boolean") {
          value = raw === "true";
        } else {
          value = raw;
        }
        if (value === record.fields[field]) continue;
        await updateField({
          demoSessionId: sessionId,
          connector: record.connector,
          resourceType: record.resourceType,
          resourceId: record.resourceId,
          field,
          value,
        });
        changed += 1;
      }
      setMessage(
        changed > 0
          ? "Saved. Go back to the open pull request and merge — it will stop: production changed."
          : "Nothing changed, so production still matches what the agent saw.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  const allRecords = records ?? [];
  const snapshot = bundle?.readSnapshots?.[0];
  const watched = snapshot
    ? allRecords.filter(
        (record) =>
          record.connector === snapshot.connector &&
          record.resourceType === snapshot.resourceType &&
          record.resourceId === snapshot.resourceId,
      )
    : [];
  const fallback =
    allRecords.find(isCharge) ?? allRecords.find(isWallet);
  const visibleRecords =
    watched.length > 0 ? watched : fallback ? [fallback] : [];

  const loading =
    records === undefined ||
    changeSets === undefined ||
    (openChangeSet !== undefined && bundle === undefined);

  return (
    <div className="min-w-0 space-y-4">
      {message ? (
        <p
          role="status"
          className="rounded-panel border border-line-control bg-surface-raised px-4 py-2 text-support text-ink-primary"
        >
          {message}
        </p>
      ) : null}
      {loading ? (
        <p role="status" className="text-support text-ink-muted">
          Loading production…
        </p>
      ) : visibleRecords.length === 0 ? (
        <p className="text-support text-ink-muted">
          No production record for the open pull request yet.
        </p>
      ) : (
        visibleRecords.map((record) => (
          <form
            key={record._id}
            onSubmit={(event) => void saveRecord(event, record)}
            className="space-y-3 rounded-panel border border-line-hairline bg-surface-raised p-5"
          >
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-3">
              <h2 className="min-w-0 break-words text-body font-semibold text-ink-primary">
                {recordTitle(record)}
              </h2>
              <span className="shrink-0 font-mono text-support text-ink-muted">
                {record.connector} / {record.resourceType} / {record.resourceId}
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {Object.entries(record.baseline).map(([field, baselineValue]) => {
                const options = FIELD_OPTIONS[field];
                const meta = FIELD_META[field];
                if (options) {
                  return (
                    <div key={field} className="flex min-w-0 flex-col gap-1.5">
                      <label
                        htmlFor={`${record._id}-${field}`}
                        className="text-support font-medium text-ink-body"
                      >
                        {fieldLabel(field)}
                      </label>
                      <select
                        id={`${record._id}-${field}`}
                        name={field}
                        defaultValue={String(record.fields[field] ?? baselineValue)}
                        disabled={saving}
                        className="min-h-11 w-full rounded-control border border-line-control bg-surface-raised px-3 py-2 text-body text-ink-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {options.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                }
                return (
                  <Field
                    key={field}
                    id={`${record._id}-${field}`}
                    name={field}
                    label={fieldLabel(field)}
                    hint={meta?.hint}
                    type={typeof baselineValue === "number" ? "number" : "text"}
                    step={
                      typeof baselineValue === "number"
                        ? (meta?.step ?? "any")
                        : undefined
                    }
                    defaultValue={String(record.fields[field] ?? baselineValue)}
                    disabled={saving}
                    className="min-w-0"
                  />
                );
              })}
            </div>
            <Button type="submit" disabled={saving}>
              Save to production
            </Button>
          </form>
        ))
      )}
    </div>
  );
}
