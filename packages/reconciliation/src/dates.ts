/** Calendar dates in the report's time zone. Dates are `YYYY-MM-DD` text, which compares in order. */
const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function dateInZone(instant: Date, timeZone: string): string {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    // en-CA writes YYYY-MM-DD.
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter.format(instant);
}

export function addDays(date: string, days: number): string {
  if (!ISO_DATE.test(date)) throw new RangeError(`not a date: ${date}`);
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function isDate(value: string): boolean {
  return ISO_DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    ? addDays(value, 0) === value
    : false;
}

/** A day is immature while its lag hasn't fully passed: counts may still rise. */
export function isImmature(clickDate: string, lagDays: number, asOf: Date, timeZone: string) {
  return addDays(clickDate, lagDays) >= dateInZone(asOf, timeZone);
}
