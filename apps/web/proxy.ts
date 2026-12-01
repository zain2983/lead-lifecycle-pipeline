import { type NextRequest, NextResponse } from "next/server";
import { consoleGate } from "./lib/console/gate.ts";
import { webDb } from "./lib/db.ts";

/** Ask for the admin passcode before any console page: each one shows rows from the database. */
export async function proxy(request: NextRequest): Promise<Response> {
  const refused = await consoleGate(
    request,
    process.env.ADMIN_PASSCODE,
    () => webDb(process.env.DATABASE_URL ?? "").prisma,
  );
  return refused ?? NextResponse.next();
}

export const config = {
  matcher: ["/console/:path*"],
};
