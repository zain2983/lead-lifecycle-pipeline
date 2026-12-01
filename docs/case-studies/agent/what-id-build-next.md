# What I'd build next

Both items below are ideas for Sim. The first exists nowhere in this project. A version of the second runs outside Sim, in this repo ([the write-up](eval-write-up.md)); neither exists in Sim as far as I found.

## 1. A webhook trigger for HubSpot

Sim's HubSpot trigger polls. A new contact waits until the next poll before a workflow starts, so a lead can sit for the full polling interval. Self-hosted deployments poll every minute: the public repository sets `*/1 * * * *` for the HubSpot poll in [`docker/crontab`](https://github.com/simstudioai/sim/blob/1f1651b8/docker/crontab) and in the Helm values, [`helm/sim/values.yaml`](https://github.com/simstudioai/sim/blob/1f1651b8/helm/sim/values.yaml) (`hubspotWebhookPoll`), at commit `1f1651b8`. I did not check the hosted service's cadence.

A webhook trigger would let HubSpot push the event as it happens. Two problems need a design first:

- HubSpot subscribes webhooks at the developer-app level, with one target URL per app. Per-user OAuth on a hosted, multi-tenant app does not fit that model without extra routing.
- The payload schema must come from HubSpot's documentation and from a real test account, not from a guess.

Until then, the workaround is to have our own queue send contact IDs into the workflow through the API.

## 2. An eval-dataset runner on `run.version`, inside Sim

I found no public runner that compares two deployed versions on a dataset. The idea is one in the product that:

- reads a labelled dataset of snapshots, each with expected fields and a category;
- runs a chosen deployed version through the API with `run.version`;
- scores each case with deterministic scorers, such as field accuracy, unauthorized overwrite rate and duplicate-processing rate;
- applies a gate file with zero-tolerance metrics, and fails if any write call is made;
- writes a report that compares two versions, per metric and per category.

With this, a team could score a new workflow version against labelled cases before deploying it, and keep the old version running while it compares.

Open questions: the cost of a full run, how the API rate limits affect concurrency, and how to save outputs so that CI can re-score them without calling a model.
