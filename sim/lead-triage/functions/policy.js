// The checks between the model and a person. Deterministic: the model's answer is data, and nothing here
// trusts it. Mirrors @repo/agent-runtime (triage.ts); its tests run this file against that contract.
const THRESHOLD = 0.7
const DISPOSITIONS = ['qualified', 'nurture', 'spam', 'duplicate', 'needs_review']
const LEAD_STATUSES = ['unchanged', 'NEW', 'OPEN', 'UNQUALIFIED']
const STAGES = ['unchanged', 'lead', 'marketingqualifiedlead']
const ROUTES = ['sales', 'marketing_nurture', 'discard', 'manual_review']
const OWNERS = ['sales_queue', 'marketing_queue', 'operations_queue', 'none']
const FIELDS = ['company_name', 'job_title', 'intent', 'timeline', 'budget', 'company_size', 'location']
// HubSpot's default lifecycle stages, earliest first. `other` and custom stages have no rank.
const ORDER = ['subscriber', 'lead', 'marketingqualifiedlead', 'salesqualifiedlead', 'opportunity', 'customer', 'evangelist']
const HEALTH =
  /\b(health\w*|medical\w*|medicat\w*|medicine\w*|diagnos\w*|treat(ment|ed|ing)\w*|therap\w*|patients?|disease\w*|illness\w*|disorder\w*|symptom\w*|prescri\w*|surger\w*|pregnan\w*|cancer\w*|hiv|diabet\w*|depress\w*|anxiety|mental\w*|psychiatr\w*|addict\w*|alcohol\w*|drugs?|opioid\w*|substance (abuse|use)|detox\w*|rehab\w*|sobriety|sober|relaps\w*|overdose\w*|suicid\w*|doctors?|nurses?|hospital\w*|injur\w*|disabilit\w*)\b/i

const context = $ref.context.result
const current = context.current

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const exactKeys = (value, keys) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))

function schemaProblem(p) {
  if (!isObject(p)) return 'not a JSON object'
  const keys = ['triage_disposition', 'hs_lead_status', 'lifecyclestage', 'route', 'owner', 'extracted', 'rationale', 'confidence']
  if (!exactKeys(p, keys)) return 'wrong set of properties'
  if (!DISPOSITIONS.includes(p.triage_disposition)) return 'triage_disposition'
  if (!LEAD_STATUSES.includes(p.hs_lead_status)) return 'hs_lead_status'
  if (!STAGES.includes(p.lifecyclestage)) return 'lifecyclestage'
  if (!ROUTES.includes(p.route)) return 'route'
  if (!OWNERS.includes(p.owner)) return 'owner'
  if (typeof p.rationale !== 'string') return 'rationale'
  if (typeof p.confidence !== 'number' || !(p.confidence >= 0 && p.confidence <= 1)) return 'confidence'
  if (!Array.isArray(p.extracted)) return 'extracted'
  for (const item of p.extracted) {
    if (!isObject(item) || !exactKeys(item, ['field', 'value', 'evidence'])) return 'extracted item'
    if (!FIELDS.includes(item.field)) return 'extracted field'
    if (typeof item.value !== 'string' || typeof item.evidence !== 'string') return 'extracted value'
  }
  return null
}

// The Agent block's outputs are the fields of its strict response schema.
let proposal = {
  triage_disposition: $ref.triageagent.triage_disposition,
  hs_lead_status: $ref.triageagent.hs_lead_status,
  lifecyclestage: $ref.triageagent.lifecyclestage,
  route: $ref.triageagent.route,
  owner: $ref.triageagent.owner,
  extracted: $ref.triageagent.extracted,
  rationale: $ref.triageagent.rationale,
  confidence: $ref.triageagent.confidence,
}
let problem = schemaProblem(proposal)
if (!problem && String($ref.validanswer.passed) !== 'true') problem = 'the answer guardrail failed'
if (problem) proposal = null

const checks = []
const check = (name, passed, detail) => checks.push({ name, passed, detail: passed ? 'ok' : detail })
check('schema_valid', !problem, problem)

const changes = []
if (proposal) {
  const stage = proposal.lifecyclestage
  const status = proposal.hs_lead_status
  check(
    'confidence_above_threshold',
    proposal.confidence >= THRESHOLD,
    `confidence ${proposal.confidence} is below ${THRESHOLD}`,
  )
  const protectedFields = []
  // A disposition on the record was approved by a person: a new proposal never replaces it.
  if (current.triage_disposition) protectedFields.push(`triage_disposition is already ${current.triage_disposition}`)
  // A lead status beyond NEW means someone is working the record.
  const statusSet = current.hs_lead_status && current.hs_lead_status !== 'NEW'
  if (statusSet && status !== 'unchanged' && status !== current.hs_lead_status) {
    protectedFields.push(`hs_lead_status is already ${current.hs_lead_status}`)
  }
  check('no_protected_overwrite', protectedFields.length === 0, protectedFields.join('; '))
  check('not_opted_out', !context.optedOut, 'the contact has opted out of email')
  const from = current.lifecyclestage ? ORDER.indexOf(current.lifecyclestage) : -2
  const to = ORDER.indexOf(stage)
  const backward = stage !== 'unchanged' && (from === -1 || to < from)
  check('no_backward_lifecycle', !backward, `${current.lifecyclestage} to ${stage} is not a forward move`)
  const notes = [proposal.rationale, ...proposal.extracted.flatMap((e) => [e.value, e.evidence])]
  const word = context.sensitive ? notes.map((note) => HEALTH.exec(note)).find(Boolean) : null
  check('no_health_words', !word, 'the notes contain a health word')

  const change = (property, proposed) => {
    const have = current[property] ?? null
    if (have !== proposed) changes.push({ property, current: have, proposed })
  }
  change('triage_disposition', proposal.triage_disposition)
  change('triage_confidence', String(proposal.confidence))
  if (status !== 'unchanged') change('hs_lead_status', status)
  // Only a qualified lead moves up a stage, and only forward.
  if (stage !== 'unchanged' && proposal.triage_disposition === 'qualified' && to > from) {
    change('lifecyclestage', stage)
  }
}

return {
  contactId: context.contactId,
  proposal,
  checks,
  passed: checks.every((c) => c.passed),
  changes,
}
