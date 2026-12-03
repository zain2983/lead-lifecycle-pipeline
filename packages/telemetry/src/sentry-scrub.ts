import { redactText } from "@repo/core";

/** What the server and the worker run every Sentry event and log through (not the browser: see ADR 0023). */
interface Scrubbable {
  message?: string;
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: { message?: string }[];
}

/**
 * `beforeSend` for every init: passes the texts that can carry a person's data (the error message, the
 * breadcrumbs) through `redactText`, the same filter the logs and spans use. `sendDefaultPii` is off as well.
 */
export function scrubEvent<T extends Scrubbable>(event: T): T {
  if (event.message) event.message = redactText(event.message);
  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = redactText(value.value);
  }
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = redactText(crumb.message);
  }
  return event;
}

/** `beforeSendLog` for every init. */
export function scrubLog<T extends { message?: unknown }>(log: T): T {
  if (typeof log.message === "string") log.message = redactText(log.message);
  return log;
}
