/**
 * `@sikto/ui` — pure React 19 + Tailwind component library for Sikto Business PRs.
 *
 * The package has no backend dependency: every backend interaction goes through
 * the {@link SiktoTransport} contract, so the same components render in a
 * TanStack Start SSR app, a static Vite SPA, and a Tauri v2 desktop bundle.
 */

export {
  KindBadge,
  PlanHashChip,
  RevisionChip,
  SignatureBadge,
  StatusBadge,
  StepStatusBadge,
  TierBadge,
} from "./components/Badges";
export type {
  KindBadgeProps,
  PlanHashChipProps,
  RevisionChipProps,
  SignatureBadgeProps,
  StatusBadgeProps,
  StepStatusBadgeProps,
  TierBadgeProps,
} from "./components/Badges";

export { Button } from "./components/Button";
export type {
  ButtonKind,
  ButtonProps,
  ButtonVariant,
} from "./components/Button";

export { Tag } from "./components/Tag";
export type { TagMeaning, TagProps, TagTone } from "./components/Tag";

export { Field } from "./components/Field";
export type { FieldProps } from "./components/Field";

export { PrInboxList } from "./components/PrInboxList";
export type { PrInboxListProps } from "./components/PrInboxList";

export { SemanticDiffViewer, DiffValue } from "./components/SemanticDiffViewer";
export type { SemanticDiffViewerProps } from "./components/SemanticDiffViewer";

export { InlineStepEditor } from "./components/InlineStepEditor";
export type { InlineStepEditorProps } from "./components/InlineStepEditor";

export { PointOfNoReturnBarrier } from "./components/PointOfNoReturnBarrier";
export type {
  BarrierStep,
  PointOfNoReturnBarrierProps,
} from "./components/PointOfNoReturnBarrier";

export { ThreeWayConflictModal } from "./components/ThreeWayConflictModal";
export type { ThreeWayConflictModalProps } from "./components/ThreeWayConflictModal";

export { Slabs } from "./components/Slabs";
export type { Slab, SlabsProps } from "./components/Slabs";

export { CommitDagLiveView } from "./components/CommitDagLiveView";
export type { CommitDagLiveViewProps } from "./components/CommitDagLiveView";

export {
  HOLD_DURATION_MS,
  HoldButton,
  approveLabel,
  needsHoldToApprove,
} from "./components/HoldButton";
export type { HoldButtonProps } from "./components/HoldButton";

export { MoneyValue } from "./components/MoneyValue";
export type { MoneyValueProps } from "./components/MoneyValue";

export { StepRail } from "./components/StepRail";
export type { StepRailProps } from "./components/StepRail";

export { GuideStrip, GUIDE_HIDDEN_STORAGE_KEY, GUIDE_STEPS } from "./components/GuideStrip";
export type { GuideScenario, GuideStripProps } from "./components/GuideStrip";

export { RecoveryPrBanner } from "./components/RecoveryPrBanner";
export type {
  AmbiguousStep,
  RecoveryPrBannerProps,
} from "./components/RecoveryPrBanner";

export { AuditLedgerView } from "./components/AuditLedgerView";
export type { AuditLedgerViewProps } from "./components/AuditLedgerView";

export { HedraConnectPanel } from "./components/HedraConnectPanel";
export type {
  HedraConnectEstimate,
  HedraConnectMode,
  HedraConnectPanelProps,
} from "./components/HedraConnectPanel";

export {
  SiktoTransportProvider,
  useOptionalSiktoTransport,
  useSiktoTransport,
} from "./transport";
export type {
  ChangeSetBundle,
  ChangeSetFilter,
  SiktoRealtimeEvent,
  SiktoTransport,
  SiktoTransportProviderProps,
  StepArgsPatch,
  StepRevision,
} from "./transport";

export type {
  ApprovalEvent,
  AuditLedgerEntry,
  ConflictRow,
  DagStep,
  HandleResolution,
  PrInboxItem,
  ReadSnapshot,
  SemanticDiffEntry,
} from "./models";

export {
  TIER_LABEL,
  TIER_SHORT_LABEL,
} from "./types";
export type {
  ChangeSetKind,
  ChangeSetStatus,
  ConflictResolution,
  ReconcileDecision,
  ReversibilityTier,
  StepStatus,
  TargetEnvironment,
} from "./types";

export { cx } from "./lib/cx";
export { formatTimestamp, formatUsd, splitSubstitutions, truncateHash } from "./lib/format";

export {
  blockedDependencies,
  blockedStepKeys,
  createStepPriceEstimator,
  dependentStepKeys,
  describeRecoveryFinished,
  describeStepSystem,
  describeStepTitle,
  describeStepWarning,
  editableFieldsForStep,
  estimateStepCost,
  hedraMediaFor,
  hedraStepPriceInput,
  isEmailStep,
  isHedraStep,
  omitStepOrder,
  presentStepValues,
  resolveStepReferences,
  simulatedHedraStepPriceEstimator,
  stepNumber,
  planCostName,
  summarizePlanCost,
} from "./lib/step-copy";
export type {
  CostableStep,
  DependentStep,
  HedraMedia,
  HedraPriceSourceLike,
  HedraStepPriceEstimator,
  HedraStepPriceInput,
  PlanCostSummary,
  PresentStepValuesInput,
  StepCopyStep,
  StepCostEstimate,
  StepPriceLabel,
  StepReferenceSource,
  StepValueLine,
} from "./lib/step-copy";
