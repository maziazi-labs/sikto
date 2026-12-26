import { useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { HedraConnectPanel } from "@sikto/ui";

import { qrSvg } from "../lib/qr";
import type { UseHedraKeyResult } from "../lib/hedra-key";
import type { HedraEstimateSummary } from "../lib/hedra-key";

export interface DemoControlsProps {
  hedra: UseHedraKeyResult;
  simulatedHedraEstimate: HedraEstimateSummary;
  productionUrl: string | null;
  demoSessionId: string;
  simulatedFailureStepKey: string | null;
  /** Label suffix naming the open PR's step_3, e.g. "stripe.createRefund". */
  failureStepLabel: string;
  driftEnabled: boolean;
  busy: boolean;
  onToggleFailure: (enabled: boolean) => Promise<void> | void;
  onToggleDrift: (enabled: boolean) => Promise<void> | void;
  onResetSandbox: () => void;
}

const productionForSessionRef = makeFunctionReference<
  "query",
  { demoSessionId: string },
  Array<{ fields: Record<string, unknown>; baseline: Record<string, unknown> }>
>("sandboxProduction:getForSession");

export function ProductionDriftBanner({ demoSessionId }: { demoSessionId: string }) {
  const records = useQuery(productionForSessionRef, { demoSessionId });
  const driftedFields = (records ?? []).flatMap((record) =>
    Object.entries(record.baseline)
      .filter(
        ([field, value]) =>
          JSON.stringify(value) !== JSON.stringify(record.fields[field]),
      )
      .map(([field]) => field),
  );
  if (driftedFields.length === 0) return null;
  return (
    <p
      role="alert"
      className="rounded-lg border border-role-permanent/40 bg-surface-raised px-4 py-2 text-xs text-role-permanent"
    >
      Production drift detected ({driftedFields.join(", ")}) — merge will block
      with a 3-way CAS conflict.
    </p>
  );
}

export function ProductionQr({ url }: { url: string }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const absoluteUrl = origin ? `${origin}${url}` : url;
  const qr = useMemo(() => qrSvg(absoluteUrl), [absoluteUrl]);
  if (!qr) return null;
  return (
    <div
      className="h-24 w-24 shrink-0 rounded-lg border border-line-hairline bg-white p-1"
      title={`Open ${absoluteUrl} on a phone to test real cross-tab drift`}
      // The SVG is generated locally from a plain URL, never from external HTML.
      dangerouslySetInnerHTML={{ __html: qr.svg }}
    />
  );
}

export function DemoControls(props: DemoControlsProps) {
  const { hedra, simulatedHedraEstimate } = props;
  const showDriftBanner =
    Boolean(props.productionUrl) && Boolean(import.meta.env.VITE_CONVEX_URL);

  return (
    <details className="group rounded-panel border border-line-hairline bg-surface-raised text-ink-body">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-ink-primary marker:hidden [&::-webkit-details-marker]:hidden">
        <span>Demo controls</span>
        <span className="font-mono text-[11px] text-ink-muted group-open:rotate-180 transition-transform" aria-hidden="true">
          ▾
        </span>
      </summary>
      <div className="space-y-4 border-t border-line-hairline px-4 py-4">
        <div className="space-y-2">
          <HedraConnectPanel
            mode={hedra.mode}
            estimate={hedra.estimate}
            simulatedEstimate={simulatedHedraEstimate}
            busy={hedra.busy}
            error={hedra.error}
            onConnect={hedra.connect}
            onDisconnect={hedra.disconnect}
          />
          <p className="text-xs text-ink-muted">
            The key stays in this browser session, is never stored in Convex,
            and is removed from Sentry events.
          </p>
        </div>

        <div className="flex flex-wrap items-start gap-3">
          {props.productionUrl ? <ProductionQr url={props.productionUrl} /> : null}
          <div className="min-w-0 space-y-1">
            <span className="block text-sm font-medium text-ink-primary">
              Real cross-tab production drift
            </span>
            <span className="block text-xs text-ink-muted">
              Edit live SaaS records in a second tab; the merge then blocks with
              a 3-way CAS conflict without refreshing this inbox.
            </span>
            {props.productionUrl ? (
              <a
                href={props.productionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-role-agent hover:underline"
              >
                Open production in a new tab ↗
              </a>
            ) : null}
          </div>
        </div>

        {showDriftBanner && props.demoSessionId ? (
          <ProductionDriftBanner demoSessionId={props.demoSessionId} />
        ) : null}

        <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-body">
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={props.driftEnabled}
            disabled={props.busy}
            onChange={(e) => void props.onToggleDrift(e.currentTarget.checked)}
          />
          <span>Simulate production drift</span>
        </label>

        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4"
            checked={props.simulatedFailureStepKey === "step_3"}
            disabled={props.busy}
            onChange={(e) => void props.onToggleFailure(e.currentTarget.checked)}
          />
          <span>
            <span className="block text-sm font-medium text-ink-primary">
              Make step_3 fail — {props.failureStepLabel}
            </span>
            <span className="block text-xs text-ink-muted">
              Fail the refund dispatch, capture it in Sentry, skip the email.
            </span>
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={props.onResetSandbox}
            className="rounded-control border border-line-control bg-surface-raised px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover"
          >
            Reset sandbox
          </button>
          <span className="font-mono text-[11px] text-ink-muted">
            Sandbox session: {props.demoSessionId || "…"}
          </span>
        </div>
      </div>
    </details>
  );
}
