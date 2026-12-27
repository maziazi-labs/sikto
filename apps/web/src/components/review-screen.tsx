import { useMemo } from "react";
import { GuideStrip, PrInboxList, type SiktoTransport } from "@sikto/ui";
import { HEDRA_FIXTURE_PRICE_SOURCE } from "@sikto/registry";

import {
  createHedraEstimateInvoker,
  HEDRA_VALIDATION_INPUT,
  HEDRA_VALIDATION_MODEL,
  useHedraKey,
} from "../lib/hedra-key";
import { useDemoSessionId } from "../lib/use-sandbox";
import { DemoControls } from "./demo-controls";
import { HomeScreen, type HomeActions, type HomeData } from "./home-screen";

export interface ReviewScreenProps {
  transport: SiktoTransport;
  data: HomeData;
  actions: HomeActions;
  /** Sandbox reset (Convex session or local). Omitted in pure sandbox mode. */
  onResetSandbox?: () => void;
}

export function ReviewScreen({
  transport,
  data,
  actions,
  onResetSandbox,
}: ReviewScreenProps) {
  const { demoSessionId, resetDemoSessionId } = useDemoSessionId();
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  const invokeHedraEstimate = useMemo(
    () => (convexUrl ? createHedraEstimateInvoker(convexUrl) : undefined),
    [convexUrl],
  );
  const hedra = useHedraKey(invokeHedraEstimate);
  const simulatedHedraEstimate = useMemo(() => {
    const quote = HEDRA_FIXTURE_PRICE_SOURCE.estimate({
      action: "hedra.models.estimate",
      media: "image",
      model: HEDRA_VALIDATION_MODEL,
      quality: HEDRA_VALIDATION_INPUT.quality,
      count: 1,
    });
    return {
      model: HEDRA_VALIDATION_MODEL,
      cost: quote.totalCostUsd,
      currency: "USD",
    };
  }, []);

  const productionUrl = demoSessionId
    ? `/production/${encodeURIComponent(demoSessionId)}`
    : null;
  const step3 = data.bundle?.steps.find((s) => s.stepKey === "step_3");
  const failureStepLabel = step3
    ? `${step3.connector}.${step3.action}`
    : "the refund dispatch";

  const handleReset = onResetSandbox ?? resetDemoSessionId;

  const demoControls = (
    <DemoControls
      hedra={hedra}
      simulatedHedraEstimate={simulatedHedraEstimate}
      productionUrl={productionUrl}
      demoSessionId={demoSessionId}
      simulatedFailureStepKey={data.simulatedFailureStepKey}
      failureStepLabel={failureStepLabel}
      driftEnabled={data.simulatedDrift}
      busy={false}
      onToggleFailure={actions.onToggleFailure}
      onToggleDrift={actions.onToggleDrift}
      onResetSandbox={() => {
        handleReset();
      }}
    />
  );

  return (
    <div className="space-y-6 pb-28">
      {data.bundle ? (
        <GuideStrip
          changeSetId={data.bundle.changeSet.changeSetId}
          transport={transport}
          scenario={step3?.connector === "hedra" ? "hedra" : "double-billing"}
          kind={data.bundle.changeSet.kind}
          status={data.bundle.changeSet.status}
          revision={data.bundle.changeSet.revision}
          productionChanged={data.simulatedDrift}
          productionUrl={convexUrl ? productionUrl : null}
        />
      ) : null}

      <header className="space-y-1">
        <h1 className="text-[26px] font-semibold text-ink-primary">Review</h1>
        <p className="text-sm text-ink-muted">
          Pull request inbox and selected PR detail.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <aside className="space-y-3 max-lg:[&>section>ul]:flex max-lg:[&>section>ul]:overflow-x-auto max-lg:[&>section>ul]:divide-y-0 max-lg:[&>section>ul>li]:min-w-[16rem] max-lg:[&>section>ul>li]:shrink-0">
          <h2 className="text-sm font-semibold text-ink-primary">
            Business PR inbox
          </h2>
          <PrInboxList
            items={data.items}
            loading={data.loading}
            selectedChangeSetId={data.bundle?.changeSet.changeSetId}
            onSelect={(item) => actions.onSelect(item.changeSetId)}
          />
        </aside>

        <div className="min-w-0">
          <HomeScreen
            transport={transport}
            data={data}
            actions={actions}
            hedra={hedra}
            simulatedHedraEstimate={simulatedHedraEstimate}
            demoControls={demoControls}
          />
        </div>
      </div>
    </div>
  );
}
