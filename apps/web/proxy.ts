import { type NextRequest, NextResponse } from "next/server";
import { adminAccess } from "./lib/console/auth.ts";

/** Ask for the admin passcode before any console page: each one shows rows from the database. */
export function proxy(request: NextRequest): Response {
  const access = adminAccess(request.headers.get("authorization"), process.env.ADMIN_PASSCODE);
  if (access === "ok") return NextResponse.next();
  if (access === "not_configured") {
    return new Response("The console is not configured: ADMIN_PASSCODE is unset.", { status: 503 });
  }
  return new Response("Admin passcode required.", {
    status: 401,
    headers: { "www-authenticate": 'Basic realm="console", charset="UTF-8"' },
  });
}

export const config = {
  matcher: [
    "/console/approvals/:path*",
    "/console/dlq",
    "/console/deliveries/:path*",
    "/console/corrections/:path*",
  ],
};
