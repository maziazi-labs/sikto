import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useEffect, useState, type FormEvent } from "react";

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

const FIELD_OPTIONS: Record<string, readonly string[]> = {
  "subscription.plan": ["pro", "starter", "enterprise"],
  "invoice.state": ["open", "paid", "past_due"],
  "charge.status": ["succeeded", "refunded"],
};

function ProductionPage() {
  const { sessionId } = Route.useParams();
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Simulated production · Sandbox Mode
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          Production console
        </h1>
        <p className="max-w-3xl text-sm text-zinc-600">
          Session <code className="rounded bg-zinc-100 px-1.5 py-0.5">{sessionId}</code>.
          Edit a record here and the open Business PR in the other tab detects a
          3-way CAS conflict on merge without a refresh.
        </p>
      </header>

      {convexUrl ? (
        <ProductionForms sessionId={sessionId} />
      ) : (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          VITE_CONVEX_URL is not configured; real cross-tab drift requires the
          Convex backend.
        </div>
      )}
    </div>
  );
}

function ProductionForms({ sessionId }: { sessionId: string }) {
  const records = useQuery(getForSessionRef, { demoSessionId: sessionId });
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
          ? `Updated ${changed} field(s). Merge in the inbox tab will now conflict.`
          : "No fields changed.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {message ? (
        <p
          role="status"
          className="rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm text-indigo-900"
        >
          {message}
        </p>
      ) : null}
      {(records ?? []).map((record) => (
        <form
          key={record._id}
          onSubmit={(event) => void saveRecord(event, record)}
          className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm"
        >
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold text-zinc-900">
              {record.resourceType} · {record.resourceId}
            </h2>
            <span className="text-xs text-zinc-500">{record.connector}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(record.baseline).map(([field, baselineValue]) => {
              const options = FIELD_OPTIONS[field];
              return (
                <label key={field} className="block space-y-1">
                  <span className="block text-xs font-medium text-zinc-700">
                    {field}
                  </span>
                  {options ? (
                    <select
                      name={field}
                      defaultValue={String(record.fields[field] ?? baselineValue)}
                      disabled={saving}
                      className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900"
                    >
                      {options.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      name={field}
                      type={typeof baselineValue === "number" ? "number" : "text"}
                      step={typeof baselineValue === "number" ? "1" : undefined}
                      defaultValue={String(record.fields[field] ?? baselineValue)}
                      disabled={saving}
                      className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900"
                    />
                  )}
                </label>
              );
            })}
          </div>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            Save production record
          </button>
        </form>
      ))}
    </div>
  );
}
