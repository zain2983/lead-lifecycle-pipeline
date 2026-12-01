/**
 * One answer per server instance for `ttlMs`, so a public page can't be used to load the database. Visitors
 * who arrive together share one query. A failure is not kept.
 */
export function cached<T>(ttlMs: number, load: () => Promise<T>, now: () => number = Date.now) {
  let held: { at: number; value: Promise<T> } | undefined;
  return (): Promise<T> => {
    if (held && now() - held.at < ttlMs) return held.value;
    const value = load();
    const entry = { at: now(), value };
    held = entry;
    value.catch(() => {
      if (held === entry) held = undefined;
    });
    return value;
  };
}
