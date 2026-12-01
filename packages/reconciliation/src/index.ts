// Reconciliation by click date × conversion action × destination (PLAN Phase 13).

export {
  type Alert,
  BLOCKED_ALERT_SECONDS,
  type CheckInStatus,
  type Delivery,
  GAP_THRESHOLDS,
  type GapThreshold,
  heartbeatPing,
  type QueueState,
  queueAlerts,
  reconciliationAlerts,
  sendSlack,
  sentryCheckIn,
  slackText,
} from "./alerts.ts";
export {
  type Classified,
  type ClassifyOptions,
  classify,
  type Placement,
  skipReason,
  stageOfChange,
  type Unexplained,
} from "./classify.ts";
export { addDays, dateInZone, isDate, isImmature } from "./dates.ts";
export { type Facts, type GoHighLevelChangeFact, loadFacts, type Scope } from "./facts.ts";
export {
  formatMeasurement,
  lookbackDays,
  MEASUREMENT_FLAGS,
  type MeasurementEvent,
  type MeasurementFlag,
  type MeasurementFlagCode,
  type MeasurementReport,
  type MeasurementRow,
  type MeasureOptions,
  measure,
  measurementReport,
  type SentValue,
  VALUE_PROBLEMS,
  type ValueProblem,
  valueProblem,
  valueSent,
} from "./measurement.ts";
export { identifiersSent, type MatchCoverage, type StageLag, spread } from "./quality.ts";
export { formatReport, type GapTotal, gapTotals, type HopTotal, hopTotals } from "./report.ts";
export {
  type Bucket,
  CONVERSION_LAG_DAYS,
  CORRECTION_STATUS_PLAIN,
  ERROR_CLASS_INFO,
  HOP_QUESTIONS,
  HOPS,
  type Hop,
  REASONS,
  RECONCILIATION_RULE_VERSION,
  reasonInfo,
  SETTLE_MINUTES,
} from "./rules.ts";
export {
  aggregate,
  type ReconcileOptions,
  type Report,
  type ReportRow,
  reconcile,
  unaccountedRecords,
} from "./run.ts";
export {
  CHECK_LABELS,
  CHECKS,
  type CheckName,
  type CrmReader,
  formatTrace,
  STRATA,
  type Stratum,
  stratified,
  type Trace,
  type TracedRecord,
  type TraceOptions,
  trace,
  type Verdict,
} from "./trace.ts";
