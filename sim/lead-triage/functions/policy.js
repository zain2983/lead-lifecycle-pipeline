// The checks between the model and a person. Deterministic: the model's answer is data, and nothing here
// trusts it. Mirrors @repo/agent-runtime (triage.ts); its tests run this file against that contract.
const THRESHOLD = 0.7
const DISPOSITIONS = ['qualified', 'nurture', 'spam', 'duplicate', 'needs_review']
const FIELDS = ['company_name', 'job_title', 'intent', 'timeline', 'budget', 'company_size', 'location']
// HubSpot's default lifecycle stages, earliest first. `other` and custom stages have no rank.
const ORDER = ['subscriber', 'lead', 'marketingqualifiedlead', 'salesqualifiedlead', 'opportunity', 'customer', 'evangelist']
// Where each label goes. The model judges the lead; these rules decide everything that follows from that.
const ROUTING = {
  qualified: ['sales', 'sales_queue'],
  nurture: ['marketing_nurture', 'marketing_queue'],
  spam: ['discard', 'none'],
  duplicate: ['discard', 'none'],
  needs_review: ['manual_review', 'operations_queue'],
}
const HEALTH =
  /\b(health\w*|medical\w*|medicat\w*|medicine\w*|diagnos\w*|treat(ment|ed|ing)\w*|therap\w*|patients?|disease\w*|illness\w*|disorder\w*|symptom\w*|prescri\w*|surger\w*|pregnan\w*|cancer\w*|hiv|diabet\w*|depress\w*|anxiety|mental\w*|psychiatr\w*|addict\w*|alcohol\w*|drugs?|opioid\w*|substance (abuse|use)|detox\w*|rehab\w*|sobriety|sober|relaps\w*|overdose\w*|suicid\w*|doctors?|nurses?|hospital\w*|injur\w*|disabilit\w*)\b/i

const context = $ref.context.result
const current = context.current

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const exactKeys = (value, keys) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))

function schemaProblem(p) {
  if (!isObject(p)) return 'not a JSON object'
  const keys = ['triage_disposition', 'extracted', 'rationale', 'confidence']
  if (!exactKeys(p, keys)) return 'wrong set of properties'
  if (!DISPOSITIONS.includes(p.triage_disposition)) return 'triage_disposition'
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

// The status and stage a label may move, from what the record holds now. A status beyond NEW means someone is
// working the record. Only a qualified lead moves up a stage, only forward, and never from a stage without a rank.
function follows(disposition) {
  const untouched = !current.hs_lead_status || current.hs_lead_status === 'NEW'
  const status = { qualified: 'OPEN', spam: 'UNQUALIFIED' }[disposition]
  const rank = current.lifecyclestage ? ORDER.indexOf(current.lifecyclestage) : -2
  const forward = rank !== -1 && rank < ORDER.indexOf('marketingqualifiedlead')
  return {
    hs_lead_status: untouched && status ? status : 'unchanged',
    lifecyclestage: disposition === 'qualified' && forward ? 'marketingqualifiedlead' : 'unchanged',
    route: ROUTING[disposition][0],
    owner: ROUTING[disposition][1],
  }
}

// A fact stands only on a quote found in one field of the lead the model was shown, or in a city and country
// joined (below). Case, spacing and quote marks don't count. A quote that was invented, translated, respelled or
// joined from any other two fields isn't found. This shows the words are there, not that they support the value.
const normalise = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/["'`´‘’‚‛“”„‟′«»‹›]+/g, "'")
    .replace(/\s+/g, ' ')
const texts = (value) => {
  if (typeof value === 'string') return [normalise(value)]
  return value !== null && typeof value === 'object' ? Object.values(value).flatMap(texts) : []
}
// A place is one fact held in two fields, and the model quotes the two together. These are the ways recorded
// answers wrote them, for the lead's own place and for its company's, never one's city with the other's country.
const place = (of) => {
  const city = of?.city
  const country = of?.country
  if (!city || !country) return []
  return [
    `${city}, ${country}`,
    `${city},${country}`,
    `city: ${city}, country: ${country}`,
    `${city}","country":"${country}`,
  ].map(normalise)
}
const inputs = [...texts(context.lead), ...place(context.lead), ...place(context.lead.company)]
const quoted = (evidence) => {
  // Quote marks and full stops around a quote are the model's own punctuation.
  const quote = normalise(evidence).replace(/^[' .]+|[' .]+$/g, '')
  return quote !== '' && inputs.some((text) => text.includes(quote))
}
// The label loses its support when a quote failed and either no fact is left, or it is `qualified` and the
// request it rests on (an `intent` fact) was only ever backed by a failed quote.
function unsupported(disposition, found, missing) {
  if (missing.length === 0) return false
  const intent = (facts) => facts.some((e) => e.field === 'intent')
  return found.length === 0 || (disposition === 'qualified' && intent(missing) && !intent(found))
}
const DOWNGRADED = 'A quote behind the label is not in the input, so a person decides.'

// The Agent block's outputs are the fields of its strict response schema.
const answer = {
  triage_disposition: $ref.triageagent.triage_disposition,
  extracted: $ref.triageagent.extracted,
  rationale: $ref.triageagent.rationale,
  confidence: $ref.triageagent.confidence,
}
let problem = schemaProblem(answer)
if (!problem && String($ref.validanswer.passed) !== 'true') problem = 'the answer guardrail failed'
let proposal = null
// What the quote check removed, and the model's label if the check replaced it.
const quoteCheck = { failed: [], downgradedFrom: null }
if (!problem) {
  const found = answer.extracted.filter((e) => quoted(e.evidence))
  const missing = answer.extracted.filter((e) => !quoted(e.evidence))
  const health = (e) => context.sensitive && HEALTH.test(`${e.value}\n${e.evidence}`)
  // The words of a failed quote are recorded, except health words on a sensitive lead.
  quoteCheck.failed = missing.map((e) => ({ field: e.field, evidence: health(e) ? null : e.evidence }))
  const downgrade =
    answer.triage_disposition !== 'needs_review' && unsupported(answer.triage_disposition, found, missing)
  if (downgrade) quoteCheck.downgradedFrom = answer.triage_disposition
  const disposition = downgrade ? 'needs_review' : answer.triage_disposition
  proposal = {
    triage_disposition: disposition,
    ...follows(disposition),
    // On a sensitive lead a fact quoting a health word is dropped: it is never stored or shown.
    extracted: found.filter((e) => !health(e)),
    // The model's reason stays, so the health-word check still reads it.
    rationale: downgrade ? `${DOWNGRADED} ${answer.rationale}` : answer.rationale,
    confidence: answer.confidence,
  }
}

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
  quoteCheck,
}
