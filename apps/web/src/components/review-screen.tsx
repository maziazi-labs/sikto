import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  GuideStrip,
  PrInboxList,
  type GuideStripProps,
  type SiktoTransport,
} from "@sikto/ui";
import { HEDRA_FIXTURE_PRICE_SOURCE } from "@sikto/registry";

import {
  createHedraEstimateInvoker,
  HEDRA_VALIDATION_INPUT,
  HEDRA_VALIDATION_MODEL,
  useHedraKey,
} from "../lib/hedra-key";
import {
  demoCaseOf,
  productionChanged,
  teammateState,
  teammateUpdates,
  type ProductionRecordState,
  type ProductionUpdate,
} from "../lib/teammate-change";
import { useDemoSessionId } from "../lib/use-sandbox";
import { DemoControls } from "./demo-controls";
import { HomeScreen, type HomeActions, type HomeData } from "./home-screen";
import { TeammateCard } from "./teammate-card";

const productionForSessionRef = makeFunctionReference<
  "query",
  { demoSessionId: string },
  ProductionRecordState[]
>("sandboxProduction:getForSession");
const updateFieldRef = makeFunctionReference<
  "mutation",
  { demoSessionId: string } & Pick<ProductionUpdate, keyof ProductionUpdate>,
  unknown
>("sandboxProduction:updateField");

/** How this page reads and changes simulated production. */
interface Teammate {
  state: ReturnType<typeof teammateState>;
  /** Production differs from its first value, whatever the plan needs. */
  changed: boolean;
  setChanged: (changed: boolean) => Promise<void> | void;
}

export interface ReviewScreenProps {
  transport: SiktoTransport;
  data: HomeData;
  actions: HomeActions;
  /** Sandbox reset (Convex session or local). Omitted in pure sandbox mode. */
  onResetSandbox?: () => void;
}

export function ReviewScreen(props: ReviewScreenProps) {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  if (convexUrl) return <ConvexReviewScreen {...props} />;
  const { data, actions } = props;
  const state = teammateState(data.bundle, undefined);
  return (
    <ReviewScreenContent
      {...props}
      teammate={{
        state: state === "ready" && data.simulatedDrift ? "changed" : state,
        changed: data.simulatedDrift,
        setChanged: actions.onToggleDrift,
      }}
    />
  );
}

function ConvexReviewScreen(props: ReviewScreenProps) {
  const { bundle } = props.data;
  const { demoSessionId } = useDemoSessionId();
  const records = useQuery(
    productionForSessionRef,
    demoSessionId ? { demoSessionId } : "skip",
  );
  const updateField = useMutation(updateFieldRef);
  const demoCase = demoCaseOf(bundle?.steps ?? []);
  return (
    <ReviewScreenContent
      {...props}
      teammate={{
        state: records === undefined ? "none" : teammateState(bundle, records),
        changed: productionChanged(records, demoCase),
        setChanged: async (changed) => {
          await Promise.all(
            teammateUpdates(demoCase, changed).map((update) =>
              updateField({ demoSessionId, ...update }),
            ),
          );
        },
      }}
    />
  );
}

function ReviewScreenContent({
  transport,
  data,
  actions,
  onResetSandbox,
  teammate,
}: ReviewScreenProps & { teammate: Teammate }) {
  const { demoSessionId, resetDemoSessionId } = useDemoSessionId();
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState<string | null>(null);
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
  const demoCase = demoCaseOf(data.bundle?.steps ?? []);

  async function setProductionChanged(changed: boolean) {
    setChanging(true);
    setChangeError(null);
    try {
      await teammate.setChanged(changed);
    } catch {
      setChangeError("Production did not change. Try again.");
    } finally {
      setChanging(false);
    }
  }

  const demoControls = (
    <DemoControls
      hedra={hedra}
      simulatedHedraEstimate={simulatedHedraEstimate}
      productionUrl={productionUrl}
      demoSessionId={demoSessionId}
      simulatedFailureStepKey={data.simulatedFailureStepKey}
      failureStepLabel={failureStepLabel}
      driftEnabled={teammate.changed}
      busy={changing}
      onToggleFailure={actions.onToggleFailure}
      onToggleDrift={setProductionChanged}
      onResetSandbox={() => {
        handleReset();
      }}
    />
  );

  // A plan made after the change has no teammate step to guide through.
  const leftOutSteps = data.bundle?.steps.some((step) => step.omitted);
  const guided =
    teammate.state !== "none" ||
    data.bundle?.changeSet.status === "CONFLICT" ||
    leftOutSteps;
  const guideProps: GuideStripProps | null =
    data.bundle && guided
      ? {
          changeSetId: data.bundle.changeSet.changeSetId,
          transport,
          scenario: demoCase,
          kind: data.bundle.changeSet.kind,
          status: data.bundle.changeSet.status,
          revision: data.bundle.changeSet.revision,
          productionChanged: teammate.state === "changed",
          productionUrl: convexUrl ? productionUrl : null,
        }
      : null;

  return (
    <div className="space-y-6 pb-28">
      <h1 className="sr-only">Review</h1>
      {guideProps ? <GuideStrip {...guideProps} /> : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <aside className="max-lg:order-last">
          <PrInboxList
            plain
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
            alreadyRefunded={demoCase === "double-billing" && teammate.changed}
            teammate={
              teammate.state === "none" ? null : (
                <>
                  <TeammateCard
                    demoCase={demoCase}
                    state={teammate.state}
                    busy={changing}
                    onChange={() => void setProductionChanged(true)}
                  />
                  {changeError ? (
                    <p role="alert" className="text-review text-role-permanent">
                      {changeError}
                    </p>
                  ) : null}
                </>
              )
            }
          />
        </div>
      </div>
    </div>
  );
}
