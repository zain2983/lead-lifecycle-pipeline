import type { ErrorClass } from "@repo/core";

/**
 * The counting rules of the reconciliation (PLAN Phase 13.1): the hops, the conversion lag behind the
 * "immature" flag, and every gap reason in plain English with what to do about it. A change to a counting
 * rule is a new version.
 */
export const RECONCILIATION_RULE_VERSION = "recon-4";

export const HOPS = [
  "sessions",
  "leads",
  "hubspot_contacts",
  "stage_events",
  "conversion_events",
  "sent",
  "platform_status",
] as const;
export type Hop = (typeof HOPS)[number];

/** Correction item statuses (the `correction_item_status_known` CHECK), in plain words. */
export const CORRECTION_STATUS_PLAIN: Record<string, string> = {
  prepared: "waiting for a person to approve or send",
  submitted: "sent or uploaded, no final answer yet",
  applied: "the platform processed it",
  rejected: "the platform refused it",
  unknown: "sent, no answer: it may or may not have been applied",
  not_correctable: "this platform can't correct it",
  cannot_adjust_original_not_recorded: "nothing to adjust: the original was never recorded",
  quarantined_outside_window: "too old to correct",
};

export type Bucket = "passed" | "excluded_by_policy" | "lost_or_pending";

/** One row's question: of the records that reach this hop, which go on to the next one? */
export const HOP_QUESTIONS: Record<Hop, { unit: string; passed: string }> = {
  sessions: { unit: "visit", passed: "sent the form" },
  leads: { unit: "lead", passed: "has a HubSpot contact" },
  hubspot_contacts: { unit: "lead with a contact", passed: "has a sales stage change" },
  stage_events: { unit: "CRM change", passed: "recorded as a conversion" },
  conversion_events: { unit: "conversion × destination", passed: "released for sending" },
  sent: { unit: "conversion × destination", passed: "the platform took the request" },
  platform_status: {
    unit: "conversion × destination",
    passed: "the platform's own status says it was processed",
  },
};

/**
 * Days after the click before a day's count is called complete. Assumptions taken from the synthetic sales
 * delays (SQL 1–3 days, showed up to 10, won up to 30), not measurements.
 */
export const CONVERSION_LAG_DAYS: Record<string, number> = {
  all: 1,
  lead: 1,
  call: 1,
  mql: 3,
  qualified_call: 3,
  sql_accepted: 7,
  verified: 7,
  showed: 14,
  closed_won: 30,
  admit: 30,
};

/** Hops before an action exists wait longer than a form does: a contact's first stage takes days. */
export const HOP_LAG_DAYS: Partial<Record<Hop, number>> = { hubspot_contacts: 7 };

/** A record younger than this with no outcome yet is "too recent", not missing. */
export const SETTLE_MINUTES = 15;

export interface ReasonInfo {
  plain: string;
  todo: string;
}

const info = (plain: string, todo: string): ReasonInfo => ({ plain, todo });
const NOTHING = "Nothing: this is the policy working.";

/** Every reason code a row can carry. A code that isn't here still counts, and is shown as it is. */
export const REASONS: Record<string, ReasonInfo> = {
  // Excluded by policy: counting rules.
  no_form_submission: info("The visit ended without a form.", NOTHING),
  repeat_submission: info(
    "The same person sent the form again. HubSpot keeps one contact (the first lead's), and one lead conversion per person per site is sent.",
    NOTHING,
  ),
  no_hubspot_portal_configured: info(
    "The form isn't set up to write to HubSpot.",
    "Set HUBSPOT_FORM_PORTAL_ID if these leads should reach HubSpot.",
  ),
  privacy_deleted: info("The person's data was deleted on request.", NOTHING),
  not_qualified: info("The lead was triaged as not qualified, so no stage follows.", NOTHING),
  // Excluded by policy: signal design (what counts as a conversion).
  no_rule_for_change: info("This CRM change isn't a conversion in the signal design.", NOTHING),
  not_a_sales_outcome: info(
    "The stage was set by software, not by a person or the sales simulator.",
    "If a person's stage changes show here, check the sales simulator's sourceId list.",
  ),
  unapproved_disposition: info(
    "'Qualified' was written through the API without a recorded approval.",
    "Check who writes triage_disposition.",
  ),
  own_change: info("This project's own write to the CRM: it never counts.", NOTHING),
  not_a_sales_pipeline: info(
    "The GoHighLevel pipeline isn't one declared as changed only by sales people (or the simulator).",
    "If salespeople work this pipeline, and nothing else moves its opportunities, list it.",
  ),
  gohighlevel_contact_not_linked: info(
    "The GoHighLevel contact is linked to no lead of ours, so the stage can't be attributed.",
    "Check that the contact's email matches the lead's; the change is queued again when a link appears.",
  ),
  gohighlevel_field_missing: info(
    "The GoHighLevel webhook didn't say what changed, or whose opportunity it was.",
    "Compare the opportunity in GoHighLevel with what was recorded.",
  ),
  not_a_sales_user: info(
    "The Salesforce stage was changed by someone who isn't a listed sales user, or by software.",
    "If a salesperson's changes show here, check the sales user list and their change origin.",
  ),
  salesforce_record_not_linked: info(
    "The Salesforce record is linked to no lead of ours, so the stage can't be attributed.",
    "Check that the lead's email matches; the change is queued again when a link appears.",
  ),
  salesforce_gap: info(
    "Salesforce said something changed without saying what: a stage change may be missing.",
    "Compare the record in Salesforce with what was recorded.",
  ),
  disposition_not_a_conversion: info("This triage label is not a conversion.", NOTHING),
  correction_candidate: info(
    "Marked spam or duplicate: it feeds corrections, not a new conversion.",
    "Review it in the corrections queue.",
  ),
  already_counted: info("The same stage was already counted once for this lead.", NOTHING),
  deal_contact_unclear: info(
    "The deal has no contact, or several: we don't guess who converted.",
    "Give the deal exactly one contact in HubSpot.",
  ),
  contact_not_eligible: info(
    "The contact has no usable synthetic email, or was merged into another record.",
    "Check the contact in HubSpot.",
  ),
  // Excluded by policy: routing (docs/adr/0005-routing-policy.md).
  destination_not_configured: info(
    "This site or account isn't set up to receive this event.",
    "Add the conversion action, or leave it off on purpose.",
  ),
  click_ids_not_kept: info(
    "The visitor refused advertising or sent Global Privacy Control, so no click ID was kept.",
    NOTHING,
  ),
  no_click_id: info(
    "No ad click ID was captured, so no platform can be told.",
    "A sudden rise means capture broke: run the install checks (docs/qa/verify-install.md).",
  ),
  no_own_click_id: info(
    "The click came from another platform; we never claim another channel's conversion.",
    NOTHING,
  ),
  sensitive_website_event: info(
    "A sensitive site sends no website event to this platform.",
    NOTHING,
  ),
  sensitive_google_offline_off: info(
    "A sensitive site sends Google nothing unless its click-ID-only offline imports are switched on.",
    "Leave it off until Google's customer data policy is confirmed to cover them (docs/qa/launch-readiness.md).",
  ),
  sensitive_microsoft_offline_off: info(
    "A sensitive site sends Microsoft nothing unless its click-ID-only offline conversions are switched on.",
    "Leave it off until Microsoft's policy is confirmed to cover them (ADR 0016).",
  ),
  crm_stage_unsupported: info(
    "TikTok has no documented way to take a website lead's CRM stage with its click ID.",
    NOTHING,
  ),
  measurement_not_sent: info(
    "The measurement plan says this destination is never sent this action (ADR 0021).",
    NOTHING,
  ),
  recorded_before_destination: info(
    "The conversion was recorded before this destination existed here, and was never queued for it.",
    NOTHING,
  ),
  consent_denied: info("The visitor refused ad data sharing.", NOTHING),
  consent_unspecified: info(
    "No consent answer is on record.",
    "A sudden rise means the consent banner isn't wired to the tags.",
  ),
  gpc_no_location: info(
    "The browser sent Global Privacy Control and we store no location, so nothing is sent.",
    NOTHING,
  ),
  gpc_opt_out: info(
    "The browser sent Global Privacy Control and this platform has no way to be told, so nothing is sent.",
    NOTHING,
  ),
  too_old: info(
    "The event is older than the platform accepts.",
    "Find out why it was processed late.",
  ),
  click_expired: info("The click is older than the 90-day window.", NOTHING),
  event_before_click: info(
    "The event is dated before the click.",
    "Check the clocks of the CRM and the site.",
  ),
  // Excluded by policy: corrections (Phase 12).
  lead_retracted: info(
    "The lead is being retracted as spam or a test, so nothing more is sent for it.",
    NOTHING,
  ),
  // Lost or pending.
  reopened: info("Reopened after a fix and waiting to be sent again.", "Watch the next run."),
  unknown_retry_refused: info(
    "A send got no answer, and a later retry was refused: the platform may or may not have the first one.",
    "Fix the cause, then: pnpm ops redeliver --states unknown.",
  ),
  unknown_retry_withheld: info(
    "A send got no answer, and a rule now forbids sending it again.",
    "Check the event in the platform before doing anything.",
  ),
  too_recent: info("Too new to have an outcome yet.", "Wait; the next run counts it again."),
  contact_upsert_pending: info(
    "The contact is still waiting to be written to HubSpot.",
    "Check that the sweeper or local worker is running.",
  ),
  contact_upsert_dead_lettered: info(
    "Writing the contact to HubSpot failed every retry.",
    "Fix the cause, then: pnpm ops replay --queue hubspot-upsert.",
  ),
  no_stage_change_yet: info(
    "No sales stage change has arrived for this contact yet.",
    "Wait, or ask sales whether the pipeline is being updated.",
  ),
  recording_pending: info(
    "The CRM change is waiting in the queue.",
    "Check that the sweeper or local worker is running.",
  ),
  recording_dead_lettered: info(
    "Processing the CRM change failed every retry.",
    "Fix the cause, then replay the dead-letter queue.",
  ),
  recording_failed: info(
    "The worker could not turn this change into a conversion.",
    "Read the recorded reason on the job and fix the record.",
  ),
  no_site: info(
    "The contact belongs to no known site, so we can't tell whether it is sensitive.",
    "Link the contact to a site.",
  ),
  no_hubspot_install: info(
    "The HubSpot app isn't installed in that account.",
    "Reinstall the app.",
  ),
  source_record_missing: info(
    "HubSpot no longer has the contact or deal.",
    "Check whether it was deleted or merged.",
  ),
  not_yet_processed: info(
    "The conversion is waiting for its first send.",
    "Check that the sweeper or local worker is running.",
  ),
  waiting_for_credentials: info(
    "The ad account isn't connected, so the event waits.",
    "Add the destination's credentials.",
  ),
  waiting_click_too_recent: info(
    "The platform needs the click to be some hours old (Google 6, Microsoft 5).",
    "Wait.",
  ),
  waiting_event_in_future: info("The event time is in the future.", "Check the CRM's clock."),
  local_validation: info(
    "Our own check refused the event before sending: a required field is missing or malformed.",
    "Read the reason in the ledger and fix the data.",
  ),
  send_in_flight: info("A send is running right now.", "Wait."),
  dead_lettered: info(
    "Sending failed every retry and the job is parked.",
    "Fix the cause, then replay the dead-letter queue.",
  ),
  retrying: info("The platform said to try again; a retry is scheduled.", "Watch the next run."),
  timeout_unknown: info(
    "We sent it and got no answer: the platform may or may not have it.",
    "Wait for the retry; it reuses the same event ID, so it can't count twice.",
  ),
  rejected: info(
    "The platform refused the event.",
    "Read the platform's answer in the ledger and fix the cause.",
  ),
  rejected_in_processing: info(
    "The platform accepted the request, then refused the event while processing it.",
    "Read the status answer in the ledger.",
  ),
  partial: info(
    "The platform processed only part of the request.",
    "Read the status answer in the ledger.",
  ),
  processing: info("The platform is still processing it.", "Wait up to 24 hours."),
  waiting_too_recent_click: info(
    "Google said the click was too recent; it will be sent again.",
    "Wait.",
  ),
  no_final_status: info(
    "No final answer after 24 hours.",
    "Check the request in the platform; don't resend by hand.",
  ),
};

/** What each error class (core/errors.ts) asks a person to do. */
export const ERROR_CLASS_INFO: Record<ErrorClass, ReasonInfo> = {
  bad_data: info("The data itself was refused.", "Fix the record, then redeliver."),
  config: info("The account or setup is wrong.", "Fix the setting, then redeliver."),
  auth: info("The credential was refused.", "Renew the credential, then redeliver."),
  rate_limited: info("Too many requests.", "Wait: the queue retries."),
  transient: info("A passing fault.", "Wait: the queue retries."),
  retry_later: info("The platform asked to come back much later.", "Wait."),
  duplicate: info("The platform already has it.", "Nothing."),
  unclassified: info("No rule matches the answer.", "A person reads the platform's answer."),
};

/** `rejected:config` → the text for `rejected`, then what the class means and asks for. */
export function reasonInfo(code: string): ReasonInfo {
  const [base = code, detail = ""] = code.split(":");
  const found =
    REASONS[code] ??
    REASONS[base] ??
    info(
      "A reason recorded by the pipeline that this report has no description for.",
      "Add it to the reason list.",
    );
  const errorClass = ERROR_CLASS_INFO[detail as ErrorClass];
  return errorClass ? info(`${found.plain} ${errorClass.plain}`, errorClass.todo) : found;
}
