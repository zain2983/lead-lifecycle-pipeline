# GoHighLevel (HighLevel): setup, and what is unproven

The adapter ([ADR 0018](adr/0018-gohighlevel.md)) was built and tested **offline**. No HighLevel account exists:
**nothing here has been run against HighLevel**. The menu names below come from HighLevel's documentation (read
2026-12-01) and haven't been clicked through.

## What exists

| Part                                                   | Where                                                       | State                                                                 |
| ------------------------------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------- |
| Signature check, webhook parser, `ghl-stage-1` mapping | `packages/crm-gohighlevel`                                  | tested on fixtures modelled on the documentation, with test key pairs |
| `POST /api/webhooks/gohighlevel`                       | `apps/web`                                                  | tested through the route, local Postgres                              |
| Storage, contact links, own-write register             | `packages/crm-gohighlevel`, tables `gohighlevel_*`          | tested on local Postgres                                              |
| Recording, delivery, reconciliation, trace             | `packages/destinations/delivery`, `packages/reconciliation` | tested with fake Meta and Google                                      |
| Record reads and token refresh                         | `packages/crm-gohighlevel`                                  | tested against fake endpoints only                                    |
| Install command                                        | `pnpm --filter @repo/crm-gohighlevel run install-app`       | run once against a local fake                                         |
| Install callback route, agency installs                | none                                                        | **not built**                                                         |

## Setup

Use synthetic records only: addresses on `example.com`, `example.org` or `example.net`, phones
`+1 201-555-01xx`. HighLevel's [sandbox rules](https://marketplace.gohighlevel.com/docs/MarketplacePolicies/SandBoxFUP)
forbid real personal data there too. **Add no billing.** If a step asks for a card, stop
(**unconfirmed** that none does).

### 1. A developer account and a test sub-account

1. Sign up at [marketplace.gohighlevel.com](https://marketplace.gohighlevel.com/)
   ([steps](https://marketplace.gohighlevel.com/docs/oauth/CreateDeveloperAccount): email and phone verification).
2. In the developer portal: **Testing** → **+ Create App Test Account**
   ([sandbox](https://marketplace.gohighlevel.com/docs/oauth/SandboxAccount)). It lasts up to six months and may
   hold at most two sub-accounts. Note the sub-account's **location ID**.

### 2. A private app

**My Apps** → **Create App** ([OAuth guide](https://marketplace.gohighlevel.com/docs/Authorization/OAuth2.0)):

- type **Private**, target user **Sub-account** (an agency install is refused by this code);
- scopes `contacts.readonly` and `opportunities.readonly`, nothing that writes;
- a redirect URL. No page here answers it: you only copy the code from the address bar, so
  `http://localhost:3100/gohighlevel/callback` is enough (**unconfirmed** that a localhost URL is accepted);
- a client key pair. The secret is shown once. Put both in `.env` only.

### 3. The webhook

The route must be reachable over HTTPS: the deployed web app, or a tunnel to `localhost:3100`. The deployed
database needs the `20261205000000_gohighlevel` migration first.

1. In the app's **Webhooks** settings, enter `https://<host>/api/webhooks/gohighlevel`.
2. Turn on exactly: `ContactCreate`, `ContactUpdate`, `OpportunityCreate`, `OpportunityStageUpdate`,
   `OpportunityStatusUpdate`. Others are acknowledged and dropped.
3. Copy the **Ed25519** public key for `X-GHL-Signature` from the
   [Webhook Integration Guide](https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide) into
   `GHL_WEBHOOK_PUBLIC_KEY`, on one line with `\n` for the line breaks. Not the RSA key.

### 4. Settings

Where each goes is the matrix at the top of [`.env.example`](../.env.example).

| Variable                                                                              | Where                   | Value                                                    |
| ------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------- |
| `GHL_WEBHOOK_PUBLIC_KEY`                                                              | web                     | from step 3                                              |
| `GHL_LOCATION_IDS`                                                                    | web, worker, Actions    | the test sub-account's ID                                |
| `GHL_APP_ID`                                                                          | web (optional)          | drops bodies naming another app                          |
| `GHL_SALES_PIPELINE_IDS`                                                              | worker, Actions         | pipelines **only people** change. Read the warning below |
| `GHL_SIM_PIPELINE_IDS`                                                                | worker, Actions         | pipelines only a sales simulator changes                 |
| `GHL_MQL_STAGE_IDS`, `GHL_SQL_STAGE_IDS`, `GHL_SHOWED_STAGE_IDS`, `GHL_WON_STAGE_IDS` | worker, Actions         | stage IDs. Status `won` always counts                    |
| `GHL_CLIENT_ID`, `GHL_CLIENT_SECRET`                                                  | worker, Actions         | the app's keys, for record reads                         |
| `TOKEN_ENCRYPTION_KEY`                                                                | install command, worker | the one HubSpot already uses                             |

Pipeline and stage IDs are in every opportunity webhook (the app's
[webhook logs](https://marketplace.gohighlevel.com/docs/webhook/WebhookLogsDashboard) show the bodies), and in
[`GET /opportunities/pipelines`](https://marketplace.gohighlevel.com/docs/ghl/opportunities/get-pipelines).

> **Declaring a pipeline is a promise.** HighLevel's webhooks don't say who made a change. Listing a pipeline
> says that every stage and status change in it is a salesperson's. Before listing one, check that no workflow,
> import or integration moves its opportunities. If one does, those moves are counted as sales outcomes.

In Actions, the IDs are repository **variables** and the client ID and secret are `production` secrets
(`sweeper.yml`, `reconcile.yml`).

### 5. Install and store the first token

1. In the developer portal: the app → **Manage** → **Versions** → **Test Link**, with the location ID
   ([steps](https://marketplace.gohighlevel.com/docs/oauth/TestingApp)). Install.
2. The browser lands on the redirect URL with `?code=…`. The code lasts **five minutes** and works once.
3. With `.env` pointing at the database the worker uses:

   ```
   pnpm --filter @repo/crm-gohighlevel run install-app --redirect-uri http://localhost:3100/gohighlevel/callback
   ```

   Paste the code, then Ctrl-D. It prints the location ID and scopes, never a token. A hosted database takes the
   same TLS rules as everywhere else ([ADR 0007](adr/0007-tls-to-supabase.md)).

Without this step, webhooks are still stored and recorded, but nothing is read back: a stage of a contact whose
events never carried a matching address stays `not_linked`.

### 6. First checks, in this order

1. Create a contact with the address of a synthetic lead. In the webhook logs: `200`. In `gohighlevel_event`: one
   row; in `gohighlevel_contact_link`: one link. **Read the logged body** and check it has `timestamp` and
   `webhookId`.
2. Create an opportunity for it and move it by hand in a listed pipeline to a listed stage. Compare the body's
   `timestamp` with the time of your click.
3. Start the worker (`pnpm --filter @repo/worker start:conversions`): the row's `outcome` becomes `converted`.
4. Move another opportunity with a workflow. Read what the body holds: if anything marks it as automated, the
   mapping should use it (a new mapping version).
5. `pnpm ops reconcile --days 2` and `pnpm ops trace --sample 5 --days 2`.
6. Resend one delivery from the logs: `stored: false`.

## What remains unproven

- Everything against a live account: delivery, signatures with HighLevel's real key, the install, both reads,
  token rotation and the rate-limit headers.
- That every delivery carries `timestamp` and `webhookId`; without them it is refused (`400`).
- That `webhookId` is unique per event and kept across retries.
- What `timestamp` means (the change, or the sending). It is used as the event's time.
- How long the 12 retries span. A retry older than 24 hours is refused, and that event is lost here.
- Whether anything in a live body says who or what made a change.
- That a status or stage change made together sends both events, and what a creation already `won` sends.
- The currency of `monetaryValue`: it is taken as the site's one currency (USD), as HubSpot's amount is.
- The path for agency-to-location tokens (two documentation pages differ); not built.
- The route behind Vercel: its body handling and the time a cold start takes.

## Not built

- An install callback route, and agency (bulk) installs.
- Click IDs from the contact's `attributionSource`.
- Purging on `ContactDelete`; privacy deletion stays HubSpot's webhook.
- `ops backfill` for HighLevel changes whose jobs were lost: the reconciliation reports them as unexplained.
- Any write to HighLevel (the own-write register has no caller yet).
