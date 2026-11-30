"use client";

import { useEffect, useRef } from "react";

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error("no turnstile"));
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error("the Turnstile script did not load"));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Cloudflare Turnstile, rendered explicitly so it also works in forms added after load. Change `round` to
 * get a new token: each one is single use.
 */
export function Turnstile({
  siteKey,
  round,
  onToken,
}: {
  siteKey: string;
  round: number;
  onToken: (token: string | null, problem?: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const report = useRef(onToken);
  report.current = onToken;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new round renders a new widget.
  useEffect(() => {
    let widget: string | undefined;
    let gone = false;
    report.current(null);
    loadTurnstile().then(
      (api) => {
        if (gone || !container.current) return;
        widget = api.render(container.current, {
          sitekey: siteKey,
          callback: (token) => report.current(token),
          "expired-callback": () => report.current(null),
          "error-callback": () => report.current(null, "The bot check failed. Reload the page."),
        });
      },
      (error: Error) => report.current(null, error.message),
    );
    return () => {
      gone = true;
      if (widget) window.turnstile?.remove(widget);
    };
  }, [siteKey, round]);

  return <div ref={container} className="turnstile" />;
}
