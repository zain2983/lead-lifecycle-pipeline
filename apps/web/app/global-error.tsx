"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

/** The last-resort boundary: a render error in the root layout. Reports it, then shows a plain message. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <main>
          <h1>Something went wrong</h1>
          <p>The page failed to load. Try again in a moment.</p>
        </main>
      </body>
    </html>
  );
}
