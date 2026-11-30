import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { adminAccess } from "./auth.ts";

/** The page's own check, so a route the proxy's matcher misses shows nothing. */
export async function requireAdmin(): Promise<void> {
  const authorization = (await headers()).get("authorization");
  if (adminAccess(authorization, process.env.ADMIN_PASSCODE) !== "ok") notFound();
}
