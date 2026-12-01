import { expect, test } from "./support.ts";

const PASSCODE = "e2e-passcode-000000000000";

test("every response carries the security headers", async ({ request }) => {
  const page = await request.get("/sites/saas");
  const asset = /\/_next\/static\/[^"\\]+\.js/.exec(await page.text())?.[0];
  expect(asset).toBeTruthy();
  const responses = [
    page,
    await request.get(asset as string),
    await request.get("/api/health"),
    await request.get("/no-such-page"),
    await request.get("/console/dlq"),
  ];
  expect(responses.map((r) => r.status())).toEqual([200, 200, 200, 404, 401]);
  for (const response of responses) {
    const headers = response.headers();
    expect(headers["content-security-policy"], response.url()).toContain("frame-ancestors 'none'");
    expect(headers["content-security-policy"]).not.toContain("unsafe-eval");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["permissions-policy"]).toContain("camera=()");
    // HSTS is for the production deployment only.
    expect(headers["strict-transport-security"]).toBeUndefined();
  }
});

test("the banner's choices, the public pages and the console load under the policy", async ({
  browser,
  page,
}) => {
  await page.goto("/sites/saas");
  await page.getByRole("button", { name: "Choose" }).click();
  await page.getByRole("button", { name: "Save choices" }).click();
  for (const path of ["/", "/scenarios", "/case-studies/agent", "/case-studies/conversions"]) {
    expect((await page.goto(path))?.status()).toBe(200);
  }
  const admin = await browser.newContext({
    httpCredentials: { username: "admin", password: PASSCODE },
  });
  const console_ = await admin.newPage();
  const violations: string[] = [];
  console_.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });
  for (const path of ["/console/approvals", "/console/dlq", "/console/corrections"]) {
    expect((await console_.goto(path))?.status(), path).toBe(200);
  }
  expect(violations).toEqual([]);
  await admin.close();
});
