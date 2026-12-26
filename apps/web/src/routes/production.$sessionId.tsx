import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { Button, Field, formatUsd } from "@sikto/ui";

import { linkButton } from "../lib/link-button";
import {
  AMOUNT_FIELD,
  BALANCE_FIELD,
  STATUS_FIELD,
  differsFromAgent,
  initialDraft,
  parseUsd,
  toProductionValues,
  type ProductionDraft,
} from "../lib/production-form";
import { useDemoSessionId } from "../lib/use-sandbox";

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

const STATUSES = [
  { value: "succeeded", label: "Succeeded" },
  { value: "refunded", label: "Refunded" },
] as const;

function ProductionPage() {
  const { sessionId } = Route.useParams();
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;

  return (
    <div className="flex flex-col lg:min-h-[calc(100dvh-4rem)] lg:flex-row">
      <header className="flex flex-col gap-3 bg-role-production px-4 py-6 text-body text-ink-on-slab lg:w-1/3 lg:max-w-[480px] lg:px-12 lg:py-10">
        <h1 className="text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] lg:text-[length:clamp(2.5rem,4.45vw,4rem)] lg:leading-[1.06]">
          Production
        </h1>
        <p>You are now the other person who changes the data.</p>
        <p className="hidden lg:block">
          The agent does not see this until Sikto checks production again.
        </p>
      </header>

      <div className="flex min-w-0 flex-1 flex-col gap-6 px-4 py-6 lg:px-12 lg:py-10">
        {convexUrl ? (
          <ProductionForms sessionId={sessionId} />
        ) : (
          <Notice title="Production is not connected here">
            This page needs the Convex backend. Set VITE_CONVEX_URL and open it
            again.
          </Notice>
        )}
      </div>
    </div>
  );
}

function Title({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-title font-medium leading-tight tracking-[-0.01em] text-ink-primary">
      {children}
    </h2>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <Title>{title}</Title>
      <p className="max-w-2xl text-body text-ink-body">{children}</p>
    </>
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
  const [seedError, setSeedError] = useState<string | null>(null);
  const hasDemo = changeSets !== undefined && changeSets.length > 0;

  useEffect(() => {
    if (!hasDemo) return;
    void seed({ demoSessionId: sessionId }).catch((error: unknown) => {
      setSeedError(error instanceof Error ? error.message : String(error));
    });
  }, [seed, sessionId, hasDemo]);

  if (seedError) {
    return <Notice title="Production did not load">{seedError}</Notice>;
  }

  if (changeSets?.length === 0) {
    return (
      <>
        <Notice title="This link has expired">
          The demo it belongs to was reset. Open production again from Demo
          controls.
        </Notice>
        <Link to="/review" className={`${linkButton("primary")} lg:self-start`}>
          Go to the pull request
        </Link>
      </>
    );
  }

  const editable = (records ?? []).filter(
    (record) => isCharge(record) || isWallet(record),
  );
  const snapshots = bundle?.readSnapshots ?? [];
  const record =
    editable.find((candidate) =>
      snapshots.some(
        (snapshot) =>
          candidate.connector === snapshot.connector &&
          candidate.resourceType === snapshot.resourceType &&
          candidate.resourceId === snapshot.resourceId,
      ),
    ) ?? editable.find(isCharge) ?? editable[0];

  if (
    records === undefined ||
    changeSets === undefined ||
    (openChangeSet !== undefined && bundle === undefined) ||
    !record
  ) {
    return (
      <p role="status" className="text-body text-ink-muted">
        Loading production…
      </p>
    );
  }

  return (
    <RecordForm
      key={record._id}
      record={record}
      sessionId={sessionId}
      changeSetId={openChangeSet?._id}
    />
  );
}

function RecordForm({
  record,
  sessionId,
  changeSetId,
}: {
  record: ProductionRecord;
  sessionId: string;
  changeSetId: string | undefined;
}) {
  const wallet = isWallet(record);
  const amountField = wallet ? BALANCE_FIELD : AMOUNT_FIELD;
  const updateField = useMutation(updateFieldRef);
  const { demoSessionId } = useDemoSessionId();
  const [draft, setDraft] = useState<ProductionDraft>(() => initialDraft(record));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [amountMissing, setAmountMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function edit(patch: Partial<ProductionDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setSaved(false);
    setAmountMissing(false);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = toProductionValues(draft, amountField);
    if (!values) {
      setAmountMissing(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      for (const [field, value] of Object.entries(values)) {
        if (value === record.fields[field]) continue;
        await updateField({
          demoSessionId: sessionId,
          connector: record.connector,
          resourceType: record.resourceType,
          resourceId: record.resourceId,
          field,
          value,
        });
      }
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  const agentAmount = Number(record.baseline[amountField] ?? 0);
  const values = toProductionValues(draft, amountField);
  const changed = values !== null && differsFromAgent(values, record.baseline);
  const amountHint = wallet
    ? `The agent saw ${formatUsd(agentAmount)}`
    : saved
      ? "Saved just now"
      : parseUsd(draft.amount) === agentAmount / 100
        ? "Same as what the agent saw"
        : `The agent still thinks this is ${(agentAmount / 100).toFixed(2)}`;

  return (
    <form
      noValidate
      onSubmit={(event) => void save(event)}
      className="flex w-full max-w-[560px] flex-col gap-6"
    >
      {wallet ? (
        <div className="flex flex-col gap-1">
          <Title>Hedra wallet</Title>
          <p className="text-body text-ink-body">
            A simulated wallet for this demo. No real money is in it.
          </p>
        </div>
      ) : (
        <Title>Payment {record.resourceId}</Title>
      )}

      {wallet ? null : (
        <div className="flex flex-col gap-2">
          <label
            htmlFor="production-status"
            className="text-review font-medium text-ink-primary"
          >
            Status
          </label>
          <div className="relative">
            <select
              id="production-status"
              value={draft.status}
              disabled={saving}
              aria-describedby="production-status-hint"
              onChange={(event) => edit({ status: event.currentTarget.value })}
              className="min-h-12 w-full appearance-none rounded-control border border-line-control bg-surface-raised pl-3 pr-10 text-body text-ink-primary hover:border-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent disabled:cursor-not-allowed disabled:opacity-50"
            >
              {STATUSES.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </select>
            <svg
              aria-hidden="true"
              viewBox="0 0 8 4"
              className="pointer-events-none absolute right-4 top-1/2 h-1 w-2 -translate-y-1/2 overflow-visible fill-none stroke-ink-primary stroke-[1.5]"
            >
              <path d="m0 0 4 4 4-4" />
            </svg>
          </div>
          <p id="production-status-hint" className="text-support text-ink-muted">
            The payment status in Stripe
          </p>
        </div>
      )}

      <Field
        id="production-amount"
        label={wallet ? "Balance, in US dollars" : "Amount refunded, in US dollars"}
        inputMode="decimal"
        autoComplete="off"
        value={draft.amount}
        disabled={saving}
        onChange={(event) => edit({ amount: event.currentTarget.value })}
        hint={amountHint}
        {...(amountMissing
          ? { error: `Enter an amount, for example ${wallet ? "1.50" : "99.00"}` }
          : {})}
      />

      {error ? (
        <p role="alert" className="text-review text-role-permanent">
          {error}
        </p>
      ) : null}

      {saved ? (
        <>
          <div
            role="status"
            className={`flex flex-col gap-1 border-l p-4 text-body ${
              changed ? "border-role-production" : "border-ink-primary"
            }`}
          >
            <p
              className={`font-medium ${
                changed ? "text-role-production" : "text-ink-primary"
              }`}
            >
              {changed ? "Production changed" : "Production is as the agent saw it"}
            </p>
            <p className="text-ink-body">
              {changed
                ? "Now approve the pull request and see what Sikto does."
                : "The pull request can merge without a conflict."}
            </p>
          </div>
          {/* A phone that scanned the QR code has its own demo session. */}
          {demoSessionId === sessionId ? (
            <Link
              to="/review"
              search={changeSetId ? { changeSetId } : {}}
              className={`${linkButton("primary")} lg:self-start`}
            >
              Go to the pull request
            </Link>
          ) : (
            <p className="text-body text-ink-body">
              The pull request is open on the other screen.
            </p>
          )}
        </>
      ) : (
        <Button type="submit" disabled={saving} className="lg:self-start">
          {saving ? "Saving…" : "Save to production"}
        </Button>
      )}
    </form>
  );
}
