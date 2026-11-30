/** Small browser helpers: cookies, IDs and the document's original URL. */

export function readCookie(cookies: string, name: string): string | null {
  for (const part of cookies.split(";")) {
    const at = part.indexOf("=");
    if (at < 0 || part.slice(0, at).trim() !== name) continue;
    const raw = part.slice(at + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/** A first-party cookie on this host only. `maxAgeSeconds` 0 deletes it. */
export function cookieString(
  name: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** A lower-case UUID v4. `randomUUID` exists only in secure contexts, so plain `http` has a fallback. */
export function newEventId(source: Crypto = globalThis.crypto): string {
  if (typeof source.randomUUID === "function") return source.randomUUID();
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The URL the document was loaded with, from the Navigation Timing entry. A single-page app that rewrites
 * its address before tracking starts doesn't change it.
 */
export function navigationUrl(win: Window): string | null {
  const [entry] = win.performance?.getEntriesByType?.("navigation") ?? [];
  return entry?.name ?? null;
}

export function gpcOn(win: Window): boolean {
  return (
    (win.navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true
  );
}
