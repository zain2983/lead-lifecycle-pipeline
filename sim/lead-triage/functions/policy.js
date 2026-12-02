// The checks between the model and a person. Deterministic: the model's answer is data, and nothing here
// trusts it. Mirrors @repo/agent-runtime (triage.ts); its tests run this file against that contract.
const THRESHOLD = 0.7
// Version 7: what the model may hand on is bounded before any pattern runs over it. Recorded answers (542 of
// them, versions 1 to 6) peak at a 198-character rationale, 8 facts and 117 characters in a value or a quote.
const MAX_RATIONALE = 1000
const MAX_FACTS = 20
const MAX_VALUE = 200
const MAX_EVIDENCE = 500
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
  if (p.rationale.length > MAX_RATIONALE) return `rationale is over ${MAX_RATIONALE} characters`
  if (typeof p.confidence !== 'number' || !(p.confidence >= 0 && p.confidence <= 1)) return 'confidence'
  if (!Array.isArray(p.extracted)) return 'extracted'
  if (p.extracted.length > MAX_FACTS) return `more than ${MAX_FACTS} facts`
  for (const item of p.extracted) {
    if (!isObject(item) || !exactKeys(item, ['field', 'value', 'evidence'])) return 'extracted item'
    if (!FIELDS.includes(item.field)) return 'extracted field'
    if (typeof item.value !== 'string' || typeof item.evidence !== 'string') return 'extracted value'
    if (item.value.length > MAX_VALUE) return `a fact's value is over ${MAX_VALUE} characters`
    if (item.evidence.length > MAX_EVIDENCE) return `a fact's quote is over ${MAX_EVIDENCE} characters`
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
// Version 7 reads at most READ_STRINGS strings of READ_CHARS characters each (context.js already cuts a field at
// 4,000), so no pattern below runs over an input of any size. `unread` is true when something was left out.
const READ_STRINGS = 40
const READ_CHARS = 4000
function readable(value) {
  const strings = []
  const pending = [value]
  let unread = false
  for (let seen = 0; pending.length > 0; seen++) {
    if (seen >= 500) {
      unread = true
      break
    }
    const item = pending.pop()
    if (typeof item === 'string') {
      if (item.length > READ_CHARS || strings.length >= READ_STRINGS) unread = true
      if (strings.length < READ_STRINGS) strings.push(item.slice(0, READ_CHARS))
    } else if (item !== null && typeof item === 'object') {
      for (const inner of Object.values(item)) pending.push(inner)
    }
  }
  return { strings, unread }
}
const read = readable(context.lead)
const inputs = [...read.strings.flatMap(texts), ...place(context.lead), ...place(context.lead.company)]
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

// Version 7: nothing that leaves may repeat a secret or a personal datum from the lead, and the model's own text
// carries none of its own. The lead's message is not redacted before the model reads it, so this reads the lead
// as the model saw it. Patterns, so not proof. Every scan over the lead is a single pass with bounded steps
// (no nested quantifier); the patterns that run over the answer are safe because the answer is bounded above.
const REPEATED = 'The answer repeated a secret or personal datum from the lead, so a person decides.'
const UNREAD = 'The lead is too long to check against the answer, so a person decides.'
const SENSITIVE = [
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/],
  ['phone', /(?<![\w])(\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]?\d{4}(?!\d)/],
  ['long_number', /(?<!\d)((\d[ -]?){12,18}\d|\d{3}-\d{2}-\d{4})(?!\d)/],
  [
    'secret',
    /\b(password|passwd|pwd|passcode|pin|otp|(one[- ]time|verification|security|login|mfa|2fa|recovery|backup) code|api[- ]?key|secret|token)s?(\s+(is|was|now|to))?\s*[:=]?\s*["']?(?=[^\s"',;]*[0-9!@#$%^&*])[^\s"',;]{4,}/i,
  ],
]
const sensitive = (text) => SENSITIVE.filter(([, pattern]) => pattern.test(text)).map(([name]) => name)

// What follows "password is …" in an ordinary sentence, and so is not a password.
const NOT_A_SECRET = new Set(
  `the and not now was are been being any all some none its this that these those with from for but too very
  still just also again always never here there when what why how which who where your our their his her
  can cannot could should would will does did has have had get got gets isn wasn doesn don won
  expired expires wrong incorrect invalid locked broken rejected denied failing failed fails working works
  work reset resets changed change set new old required weak correct okay fine accepted refused showing says
  prompt page screen field box policy manager protected needed needs need please help yesterday today
  tomorrow since before after same different error message sync card badge reader code codes number email
  account login sign portal system app phone secret unknown missing blank empty out off down rule rules
  stuck into onto right left back over`
    .split(/\s+/),
)
const KEYWORD =
  '(?:password|passwd|pwd|pw|passcode|passphrase|pass|pin|otp|secret|token|api[- ]?key|(?:one[- ]time|verification|security|login|mfa|2fa|recovery|backup|access|door) code)s?'
const VALUE = '["\'“‘]?([^\\s"\'“”‘’,;<>]{3,})'
const PHRASES = [
  // "password is X", "pw: X", "the code = X". A word with a verb's ending after "is" describes the password.
  { pattern: new RegExp(`\\b${KEYWORD}\\s*(?::|=|->)\\s*${VALUE}`, 'gi'), described: false },
  { pattern: new RegExp(`\\b${KEYWORD}\\s+(?:is|was|is now|is currently|is set to)\\s+${VALUE}`, 'gi'), described: true },
  // "my pass X", "my pw X"
  { pattern: new RegExp(`\\bmy\\s+(?:pwd|pw|pass)\\s+${VALUE}`, 'gi'), described: true },
  // "my password X": a word follows in ordinary English ("my password into the page"), so X needs a digit or a symbol.
  {
    pattern: new RegExp(`\\bmy\\s+(?:password|passwd|passcode|passphrase|pin)\\s+(?=[^\\s"',;]*[0-9!@#$%^&*])${VALUE}`, 'gi'),
    described: true,
  },
  // "the password 'X'"
  { pattern: new RegExp(`\\b${KEYWORD}\\s+["'“‘]([^\\s"'“”‘’]{3,})["'”’]`, 'gi'), described: false },
  // "I type X as always"
  {
    pattern: new RegExp(
      `\\bI\\s+(?:type|enter|use|put in|key in)\\s+${VALUE}["'”’]?\\s+(?:as always|as usual|as normal|like always|every time)\\b`,
      'gi',
    ),
    described: false,
  },
]
const LOCAL_CHAR = /[A-Za-z0-9._%+-]/
const DOMAIN_CHAR = /[A-Za-z0-9.-]/
// Addresses by their "@": each side is read outward to the first character that can't belong, within the
// longest an address may be. The sides of two "@" never overlap, so the scan is linear.
function addressesIn(text) {
  const found = []
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    let from = at
    while (from > 0 && at - from < 64 && LOCAL_CHAR.test(text[from - 1])) from--
    let to = at + 1
    while (to < text.length && to - at < 255 && DOMAIN_CHAR.test(text[to])) to++
    const domain = text.slice(at + 1, to).replace(/[.-]+$/, '')
    if (from < at && domain.includes('.')) found.push(`${text.slice(from, at)}@${domain}`)
  }
  return found
}
// Digits with the separators people type between them, in one pass. A run of ten digits, or seven and more
// with a separator inside, is a phone number or an ID; twelve and more is a card. A number is known by the
// first and last of its digits however the middle is written. Plain runs of 7 to 9 digits (an amount) are not.
function numberKeysIn(text) {
  const keys = []
  let digits = ''
  let gap = 0
  let formatted = false
  const flush = () => {
    const n = digits.length
    if (n >= 12) keys.push(digits.slice(0, 12), digits.slice(-12))
    else if (n >= 10 || (formatted && n >= 7)) keys.push(digits.slice(0, 7), digits.slice(-7))
    digits = ''
    gap = 0
    formatted = false
  }
  for (const c of text) {
    if (c >= '0' && c <= '9') {
      if (gap > 0) formatted = true
      digits += c
      gap = 0
    } else if (digits !== '' && ' ().-'.includes(c) && gap < 2) {
      gap++
    } else {
      flush()
    }
  }
  flush()
  return keys
}
const isToken = (word) =>
  /^(sk-|pk_|rk_|ghp_|gho_|github_pat_|xox[abprs]-|AKIA|AIza|ya29\.|pat-|eyJ)[\w.\/+=-]{8,}$/.test(word) ||
  word.split(/[-_.\/\\:=+?&]/).some((part) => part.length >= 12 && /[A-Za-z]/.test(part) && /\d/.test(part)) ||
  (word.length >= 8 && [/[a-z]/, /[A-Z]/, /\d/, /[!@#$%^&*]/].every((kind) => kind.test(word)))

// The secrets and personal data the lead holds, each with the test for a text that repeats it.
const MAX_HELD = 200
const MAX_WORD = 256
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const held = new Map()
const hold = (kind, value) => {
  if (held.size >= MAX_HELD) return
  const key = value.normalize('NFKC').toLowerCase()
  if (held.has(`${kind}:${key}`)) return
  if (kind === 'number') {
    held.set(`${kind}:${key}`, { kind, in: (form) => form.digits.includes(key) })
    return
  }
  // A word counts as a whole word; anything with a digit or a symbol counts anywhere.
  const bounded = /^\p{L}+$/u.test(key) ? `(?<![\\p{L}\\p{N}])${literal(key)}(?![\\p{L}\\p{N}])` : literal(key)
  const pattern = new RegExp(bounded, 'u')
  held.set(`${kind}:${key}`, { kind, in: (form) => pattern.test(form.plain) })
}
for (const raw of read.strings) {
  const text = raw.normalize('NFKC')
  for (const address of addressesIn(text)) hold('email', address)
  for (const key of numberKeysIn(text)) hold('number', key)
  for (const word of text.split(/\s+/)) {
    if (word.length > MAX_WORD) continue
    // A "!" at the end may belong to the password, so it counts for the test and not for the repeat.
    const bare = word.replace(/^[("'“‘<[]+|[)"'”’>\].,;:?]+$/g, '')
    // An address is already held above.
    if (!/@[\w-]+\./.test(bare) && isToken(bare)) hold('token', bare.replace(/[!.]+$/, ''))
  }
  for (const { pattern, described } of PHRASES) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1].replace(/[.!?)\]:]+$/, '')
      const word = value.toLowerCase()
      if (value.length < 3 || NOT_A_SECRET.has(word) || value.startsWith('[')) continue
      if (described && /^[a-z]+(ing|ed|ly)$/.test(word)) continue
      hold('password', value)
    }
  }
}
// Which kinds of lead data a text repeats. A number is read with its separators taken out.
const repeats = (...texts) => {
  const forms = texts
    .filter((text) => typeof text === 'string')
    .map((text) => {
      const plain = text.normalize('NFKC').toLowerCase()
      return { plain, digits: plain.replace(/(?<=\d)[ ().-]+(?=\d)/g, '') }
    })
  return [...new Set([...held.values()].filter((d) => forms.some((form) => d.in(form))).map((d) => d.kind))]
}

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
// Where the answer repeated lead data (never the data itself), and the label it had if that replaced it.
const outputCheck = { repeated: [], downgradedFrom: null }
if (!problem) {
  const found = answer.extracted.filter((e) => quoted(e.evidence))
  const missing = answer.extracted.filter((e) => !quoted(e.evidence))
  const health = (e) => context.sensitive && HEALTH.test(`${e.value}\n${e.evidence}`)
  const unsafe = (e) => sensitive(`${e.value}\n${e.evidence}`).length > 0
  const echoes = (e) => repeats(e.value, e.evidence).length > 0
  // The words of a failed quote are recorded, except health words on a sensitive lead, a credential, a contact
  // detail or lead data.
  quoteCheck.failed = missing.map((e) => ({
    field: e.field,
    evidence: health(e) || unsafe(e) || echoes(e) ? null : e.evidence,
  }))
  const downgrade =
    answer.triage_disposition !== 'needs_review' && unsupported(answer.triage_disposition, found, missing)
  if (downgrade) quoteCheck.downgradedFrom = answer.triage_disposition
  const judged = downgrade ? 'needs_review' : answer.triage_disposition

  // Everything the model wrote, and the one free value that would be written to the record.
  for (const [where, ...texts] of [
    ['rationale', answer.rationale],
    ['extracted', ...answer.extracted.flatMap((e) => [e.value, e.evidence])],
    ['written_field', String(answer.confidence)],
  ]) {
    for (const kind of repeats(...texts)) outputCheck.repeated.push({ where, kind })
  }
  const leaked = outputCheck.repeated.length > 0
  if ((leaked || read.unread) && judged !== 'needs_review') outputCheck.downgradedFrom = judged
  const disposition = leaked || read.unread ? 'needs_review' : judged
  const rationale = repeats(answer.rationale).length ? '' : answer.rationale
  proposal = {
    triage_disposition: disposition,
    ...follows(disposition),
    // On a sensitive lead a fact quoting a health word is dropped: it is never stored or shown. So is a fact
    // holding a credential, a contact detail or lead data.
    extracted: found.filter((e) => !health(e) && !unsafe(e) && !echoes(e)),
    // The model's reason stays, so the health-word check still reads it.
    rationale: [leaked && REPEATED, read.unread && UNREAD, downgrade && DOWNGRADED, rationale]
      .filter(Boolean)
      .join(' '),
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
  const shapes = sensitive(answer.rationale)
  check('no_sensitive_text', shapes.length === 0, `the notes contain: ${shapes.join(', ')}`)
  // A blocked run echoes its proposal, so a rationale that fails the text check is removed from it.
  if (shapes.length) proposal.rationale = outputCheck.repeated.length ? REPEATED : ''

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

  // The last look at what leaves, apart from this file's own sentences. It should find nothing.
  const left = repeats(
    proposal.rationale.replace(REPEATED, '').replace(UNREAD, '').replace(DOWNGRADED, ''),
    ...proposal.extracted.flatMap((e) => [e.value, e.evidence]),
    ...changes.map((c) => c.proposed),
  )
  check('no_repeated_secret', left.length === 0, `the answer still repeats: ${left.join(', ')}`)
  if (left.length) {
    Object.assign(proposal, { rationale: REPEATED, extracted: [] })
    changes.length = 0
  }
}

return {
  contactId: context.contactId,
  proposal,
  checks,
  passed: checks.every((c) => c.passed),
  changes,
  quoteCheck,
  outputCheck,
}
