"use client";

import { type Capture, createCapture } from "@repo/capture";
import { BANNER_VERSION, removeConsentBanner, showConsentBanner } from "@repo/capture/banner";
import "@repo/capture/banner.css";
import { usePathname } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

export interface InstallOptions {
  siteKey: string;
  linkedHosts?: string[];
  /** Turned off only by the broken-install scenarios. */
  readNavigationEntry?: boolean;
  applyConsentUpdates?: boolean;
  honourGpc?: boolean;
}

const CaptureContext = createContext<Capture | null>(null);

/** The page's capture, or null until it has started. */
export const useCapture = () => useContext(CaptureContext);

/** One install of `@repo/capture` with its consent banner, for the pages inside it. */
export function CaptureProvider({
  options,
  children,
}: {
  options: InstallOptions;
  children: ReactNode;
}) {
  const [capture, setCapture] = useState<Capture | null>(null);
  const pathname = usePathname();
  // The options come from the server as a new object on each render; install once per distinct set.
  const key = JSON.stringify(options);

  useEffect(() => {
    const instance = createCapture({
      ...(JSON.parse(key) as InstallOptions),
      collectUrl: "/api/collect",
      bannerVersion: BANNER_VERSION,
    });
    instance.start();
    setCapture(instance);
    void showConsentBanner({
      siteKey: (JSON.parse(key) as InstallOptions).siteKey,
      onChoice: (choice) => instance.setConsent(choice),
    });
    return () => {
      instance.stop();
      removeConsentBanner();
    };
  }, [key]);

  // Client-side route changes that leave the DOM's shape alone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname is the trigger.
  useEffect(() => capture?.pageView(), [capture, pathname]);

  return (
    <CaptureContext.Provider value={capture}>
      {children}
      {/* The banner library opens its preferences from this attribute: the way to change an answer. */}
      <p>
        <button type="button" data-cc="show-preferencesModal">
          Cookie choices
        </button>
      </p>
    </CaptureContext.Provider>
  );
}
