// Corrections (PLAN Phase 12): from a confirmed disposition to an approved batch. `./review` is the part
// the web console imports: it needs the database only.
export {
  type ConfirmationKind,
  type CorrectionAction,
  DISPOSITION_MAP,
  DISPOSITION_RULE_VERSION,
  DISPOSITIONS,
  type Disposition,
  type DispositionDecision,
  decideDisposition,
} from "@repo/core";
export {
  ADJUSTMENT_COLUMNS,
  ADJUSTMENT_TEMPLATE_VERSION,
  ADJUSTMENT_WINDOW_MS,
  adjustmentFileName,
  fileSha256,
  formatAdjustmentTime,
  MIN_ADJUSTMENT_AGE_MS,
  parseUtcOffset,
  type RetractionRow,
  renderRetractionFile,
} from "./adjustment-file.ts";
export { type MicrosoftAdjustDeps, submitMicrosoftAdjustments } from "./microsoft.ts";
export {
  type Confirmation,
  type ManualDisposition,
  type PreparedBatch,
  type PrepareOptions,
  type PrepareResult,
  prepareCorrections,
} from "./prepare.ts";
export * from "./review.ts";
export {
  checkRestatements,
  exportBatch,
  type RestateDeps,
  type RestateItem,
  recordUpload,
  submitRestatements,
} from "./submit.ts";
export {
  parseUploadResults,
  type ResultRow,
  recordUploadResults,
  recordUploadStatus,
  UPLOAD_RESULTS_VERSION,
  type UploadOutcome,
  type UploadResults,
} from "./upload-results.ts";
