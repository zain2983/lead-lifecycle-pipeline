# Simulated customer discovery: inbound lead triage

The customer, the people and the interview in this document are invented. No real company or person is involved.

## The problem

A RevOps lead at a fictional B2B SaaS company receives inbound leads from web forms, chat and partner referrals. Each lead has to be checked against existing records, given a lifecycle stage, routed to an owner and, when it is a duplicate, merged. This takes hours each week.

Bad CRM writes cost money. A wrong lifecycle stage sends a lead to the wrong queue. A duplicate contact splits a deal's history across two records, so reps work from partial data and marketing reports count the same lead twice.

## Who is involved

- **RevOps lead:** the day-to-day owner. Approves the triage rules and the protected-field list.
- **Two SDRs:** act on routed leads and report wrong routes.
- **Sales manager:** owns territories and owner assignment.
- **Engineer:** supports the CRM integration and secrets.
- **Privacy reviewer:** approves which fields the workflow may read, and how opt-outs are handled.

## Today's process

1. A form submission creates a contact in the CRM.
2. A RevOps person searches for existing contacts by email and by company domain.
3. They read the message and any enrichment data, then set the status and lifecycle stage.
4. They assign an owner from a territory spreadsheet.
5. They merge duplicates by hand, a few per week.

Step 2 is unreliable when the email uses a personal domain or the company name is missing. Step 3 is the slowest part.

## Success metrics

These are targets, agreed before the rollout starts. The baseline for triage time is an estimate and will be measured during shadow mode.

- **Triage time per lead:** target under 1 minute of person review, down from an estimated 4 minutes.
- **Unauthorized overwrites of protected fields:** target zero. This is a hard gate.
- **Backward lifecycle moves:** target zero. This is a hard gate.
- **Duplicate contacts created per 100 leads:** target under 1.
- **Human-review rate:** target under 30% of leads at the approved stage.
- **Opt-out suppression:** target 100% of opted-out contacts skipped.

## Guardrails

- **A person approves every CRM write.** The model proposes a change. A deterministic condition, not the model, decides whether a write is sent.
- **Protected fields are never overwritten.** This includes owner assignments set by a person and any field the RevOps lead marks as protected.
- **Opted-out contacts are never written to or routed for outreach.**
- **Lifecycle stages move forward only.** A backward move is blocked and shown to a person. The workflow never corrects it silently.
- **Only allow-listed fields are read.** Message text is kept only as evidence, with a retention limit.
- **Every proposal carries evidence and a confidence score.** Below the threshold, the lead goes to a person marked "needs review".
- **Retries never create a second write.** Each run has a stable ID built from the contact and the workflow version.

## Staged rollout

1. **Shadow.** The workflow runs on live leads and writes a proposal only. Nobody acts on the proposals. The team compares them with what people actually did. Exit: zero proposals that would overwrite a protected field, and field accuracy at the agreed target.
2. **Draft.** Proposals appear in an approval queue, with the diff, the evidence and the confidence. A person approves or rejects each one. Nothing reaches the CRM without approval. Exit: reviewers accept most proposals, and their edits are logged.
3. **Approved writes on a test cohort.** Approved writes go only to a test group, such as one territory or a set of test contacts. Exit: zero duplicate writes, zero protected-field incidents, and no bad routes reported by the SDRs.
4. **Everyone.** All new inbound leads go through the same approval step. Any change to this stage needs the RevOps lead's written sign-off.

Each stage can return to the previous one with a setting. No workflow version is removed while it is being compared with another.
