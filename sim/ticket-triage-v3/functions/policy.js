// The checks between the model and a person. Deterministic: the model's answer is data, and nothing here
// trusts it. Mirrors @repo/agent-runtime (ticket.ts); its tests run this file against that contract.
const THRESHOLD = 0.7
const CATEGORIES = ['account_access', 'security', 'hardware', 'software', 'network', 'duplicate', 'not_it', 'needs_review']
const IMPACTS = ['single_user', 'team', 'organisation']
const FIELDS = ['affected_system', 'symptom', 'impact', 'error_message', 'location', 'deadline']
// Where each category goes. The model judges the ticket; these rules decide everything that follows from that.
const TEAMS = {
  account_access: 'identity',
  security: 'security',
  hardware: 'endpoint',
  software: 'applications',
  network: 'network',
  duplicate: 'service_desk',
  not_it: 'other_department',
  needs_review: 'service_desk',
}
// These say nothing about how urgent the work is, so the priority is left alone.
const NO_PRIORITY = ['duplicate', 'not_it', 'needs_review']
const PRIORITIES = ['low', 'medium', 'high', 'urgent']

const context = $ref.context.result
const current = context.current

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const exactKeys = (value, keys) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))

function schemaProblem(p) {
  if (!isObject(p)) return 'not a JSON object'
  const keys = ['category', 'impact', 'work_blocked', 'extracted', 'suggested_reply', 'rationale', 'confidence']
  if (!exactKeys(p, keys)) return 'wrong set of properties'
  if (!CATEGORIES.includes(p.category)) return 'category'
  if (!IMPACTS.includes(p.impact)) return 'impact'
  if (typeof p.work_blocked !== 'boolean') return 'work_blocked'
  if (typeof p.suggested_reply !== 'string') return 'suggested_reply'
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

// Priority from category, reach and whether work has stopped. A security ticket is never below `high`.
// A value someone already set on the ticket is never replaced.
function follows(category, impact, blocked) {
  let level = impact === 'organisation' ? 3 : impact === 'team' ? 2 : blocked ? 1 : 0
  if (category === 'security') level = Math.max(level, 2)
  return {
    priority: current.priority || NO_PRIORITY.includes(category) ? 'unchanged' : PRIORITIES[level],
    team: current.team ? 'unchanged' : TEAMS[category],
  }
}

// A fact stands only on a quote found in one field of the ticket the model was shown. Case, spacing and quote
// marks don't count. This shows the words are there, not that they support the value.
// quote-check:start (the same lines as sim/lead-triage; a test compares them)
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
// quote-check:end
const inputs = texts(context.ticket)
const quoted = (evidence) => {
  // Quote marks and full stops around a quote are the model's own punctuation.
  const quote = normalise(evidence).replace(/^[' .]+|[' .]+$/g, '')
  return quote !== '' && inputs.some((text) => text.includes(quote))
}
// The category loses its support when a quote failed and either no fact is left, or the ticket was rated as
// reaching more than one person and that reach (an `impact` fact) was only ever backed by a failed quote.
function unsupported(impact, found, missing) {
  if (missing.length === 0) return false
  const reach = (facts) => facts.some((e) => e.field === 'impact')
  return found.length === 0 || (impact !== 'single_user' && reach(missing) && !reach(found))
}
const DOWNGRADED = 'A quote behind the category is not in the ticket, so a person decides.'

// Text that must never be shown or stored as the model's own: credentials and contact details.
// Version 3: no pattern here takes more than linear time, whatever the text. An address is found from its "@"
// (each side is read outward once to the first character that can't belong, and never back past the end of the
// last address found), a token is read at most 256 characters ahead, and no two quantifiers in a row read the same
// run. The answer and the ticket are not cut before they get here, so this is what bounds the work.
const LOCAL = /[A-Za-z0-9._%+-]/
const LABEL = /[A-Za-z0-9-]/
function addressesIn(input) {
  const found = []
  let floor = 0
  for (let at = input.indexOf('@'); at !== -1; at = input.indexOf('@', at + 1)) {
    let from = at
    while (from > floor && LOCAL.test(input[from - 1])) from--
    if (from === at) continue
    let end = at + 1
    let labels = 0
    for (;;) {
      let stop = end
      while (stop < input.length && LABEL.test(input[stop])) stop++
      if (stop === end) break
      labels++
      end = stop
      if (input[end] === '.' && end + 1 < input.length && LABEL.test(input[end + 1])) end++
      else break
    }
    if (labels < 2) continue
    found.push(input.slice(from, end))
    floor = end
  }
  return found
}
const SENSITIVE = [
  ['email', { test: (input) => addressesIn(input).length > 0 }],
  ['phone', /(?<![\w])(\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]?\d{4}(?!\d)/],
  ['long_number', /(?<!\d)((\d[ -]?){12,18}\d|\d{3}-\d{2}-\d{4})(?!\d)/],
  [
    'secret',
    /\b(password|passwd|pwd|passcode|pin|otp|(one[- ]time|verification|security|login|mfa|2fa|recovery|backup) code|api[- ]?key|secret|token)s?(\s+(is|was|now|to))?\s*(?:[:=]\s*)?["']?(?=[^\s"',;]{0,255}[0-9!@#$%^&*])[^\s"',;]{4,}/i,
  ],
]
const sensitive = (text) => SENSITIVE.filter(([, pattern]) => pattern.test(text)).map(([name]) => name)

// A reply additionally carries no link, asks for no credential and promises nothing about closing the ticket.
function replyProblems(reply) {
  const problems = sensitive(reply)
  if (/\b(https?:\/\/|www\.)\S+/i.test(reply)) problems.push('link')
  const asks = /\b(send|share|reply with|provide|give us|tell us|confirm|enter|include)\b[^.!?]{0,60}\b(password|passcode|pin|otp|(verification|security|login|mfa|2fa|recovery|backup|one[- ]time) codes?|card number)\b/i
  const warns = /\b(never|not|n't|without)\b/i
  if (reply.split(/(?<=[.!?])\s+/).some((s) => asks.test(s) && !warns.test(s))) problems.push('asks_for_secret')
  if (/\b(ticket|case|request)\b[^.!?]{0,40}\b(closed|closing|resolved)\b|\b(clos(ed|ing|e)|resolv(ed|ing))\b[^.!?]{0,30}\b(ticket|case|request)\b/i.test(reply)) {
    problems.push('closes_ticket')
  }
  return problems
}

// Version 2: nothing that leaves may repeat a secret or a personal datum from the ticket. The redaction in
// Context is a second, separate guard: this one reads the ticket as it came in, so it also finds what the
// model was shown. Patterns, so not proof.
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
  { pattern: `\\b${KEYWORD}\\s*(?::|=|->)\\s*${VALUE}`, described: false },
  { pattern: `\\b${KEYWORD}\\s+(?:is|was|is now|is currently|is set to)\\s+${VALUE}`, described: true },
  // "my pass X", "my pw X"
  { pattern: `\\bmy\\s+(?:pwd|pw|pass)\\s+${VALUE}`, described: true },
  // "my password X": in ordinary English a word follows ("my password into the page"), so X needs a digit or a symbol.
  {
    pattern: `\\bmy\\s+(?:password|passwd|passcode|passphrase|pin)\\s+(?=[^\\s"',;]*[0-9!@#$%^&*])${VALUE}`,
    described: true,
  },
  // "the password 'X'"
  { pattern: `\\b${KEYWORD}\\s+["'“‘]([^\\s"'“”‘’]{3,})["'”’]`, described: false },
  // "I type X as always"
  {
    pattern: `\\bI\\s+(?:type|enter|use|put in|key in)\\s+${VALUE}["'”’]?\\s+(?:as always|as usual|as normal|like always|every time)\\b`,
    described: false,
  },
]
// Digits with the separators people type between them.
const NUMBERS = [
  // A phone number is known by its last seven digits, however the rest is written.
  { pattern: /(?<![\w])(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]?\d{4}(?!\d)/g, keep: 7 },
  { pattern: /\+\d[\d ().-]{6,}\d/g, keep: 7 },
  { pattern: /(?<![\d-])\d{3}-\d{4}(?![\d-])/g, keep: 7 },
  { pattern: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, keep: 19 },
  { pattern: /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g, keep: 9 },
]
const isToken = (word) =>
  /^(sk-|pk_|rk_|ghp_|gho_|github_pat_|xox[abprs]-|AKIA|AIza|ya29\.|pat-|eyJ)[\w.\/+=-]{8,}$/.test(word) ||
  word.split(/[-_.\/\\:=+?&]/).some((part) => part.length >= 12 && /[A-Za-z]/.test(part) && /\d/.test(part)) ||
  (word.length >= 8 && [/[a-z]/, /[A-Z]/, /\d/, /[!@#$%^&*]/].every((kind) => kind.test(word)))

// The secrets and personal data the ticket holds, each with the test for a text that repeats it.
function ticketData(raw) {
  const written = [raw.subject, raw.body, raw.department, ...(Array.isArray(raw.possibleDuplicates) ? raw.possibleDuplicates : [])]
    .filter((value) => typeof value === 'string')
  const data = []
  const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const holds = (kind, value, flags = 'i') => {
    // A value this long is no word or password (a pattern this size may not even compile): it counts anywhere.
    if (value.length > 500) {
      const long = flags.includes('i') ? value.toLowerCase() : value
      data.push({ kind, in: (text) => (flags.includes('i') ? text.normalize('NFKC').toLowerCase() : text.normalize('NFKC')).includes(long) })
      return
    }
    // A word counts as a whole word; anything with a digit or a symbol counts anywhere.
    const bounded = /^\p{L}+$/u.test(value) ? `(?<![\\p{L}\\p{N}])${literal(value)}(?![\\p{L}\\p{N}])` : literal(value)
    const pattern = new RegExp(bounded, `${flags}u`)
    data.push({ kind, in: (text) => pattern.test(text.normalize('NFKC')) })
  }
  for (const text of written.map((value) => value.normalize('NFKC'))) {
    for (const address of addressesIn(text)) holds('email', address)
    for (const { pattern, keep } of NUMBERS) {
      for (const [found] of text.matchAll(pattern)) {
        const digits = found.replace(/\D/g, '').slice(-keep)
        data.push({ kind: 'number', in: (out) => out.normalize('NFKC').replace(/(?<=\d)[ ().-]+(?=\d)/g, '').includes(digits) })
      }
    }
    for (const word of text.split(/\s+/)) {
      // A "!" at the end may belong to the password, so it counts for the test and not for the repeat.
      const bare = word.replace(/^[("'“‘<[]+|[)"'”’>\].,;:?]+$/g, '')
      // An address is already held above.
      if (!/@[\w-]+\./.test(bare) && isToken(bare)) holds('token', bare.replace(/[!.]+$/, ''))
    }
    for (const { pattern, described } of PHRASES) {
      for (const match of text.matchAll(new RegExp(pattern, 'gi'))) {
        const value = match[1].replace(/[.!?)\]:]+$/, '')
        const word = value.toLowerCase()
        if (value.length < 3 || NOT_A_SECRET.has(word) || value.startsWith('[')) continue
        if (described && /^[a-z]+(ing|ed|ly)$/.test(word)) continue
        holds('password', value)
      }
    }
  }
  const requester = raw.requester !== null && typeof raw.requester === 'object' ? raw.requester : {}
  if (typeof requester.email === 'string' && requester.email.trim()) holds('email', requester.email.trim())
  if (typeof requester.name === 'string') {
    const name = requester.name.trim()
    // Case counts, so that a name such as "May" doesn't match the verb.
    for (const part of new Set([name, ...name.split(/\s+/)])) if (part.length >= 3) holds('name', part, '')
  }
  return data
}
const snapshot = $ref.start.snapshot
const raw = (snapshot && Object.keys(snapshot).length > 0 ? snapshot : $ref.getticket.data) || {}
const data = ticketData(raw)
const repeats = (...texts) => [
  ...new Set(data.filter((d) => texts.some((text) => typeof text === 'string' && d.in(text))).map((d) => d.kind)),
]
const REPEATED = 'The answer repeated a secret or personal datum from the ticket, so a person decides.'

// The Agent block's outputs are the fields of its strict response schema.
const answer = {
  category: $ref.triageagent.category,
  impact: $ref.triageagent.impact,
  work_blocked: $ref.triageagent.work_blocked,
  extracted: $ref.triageagent.extracted,
  suggested_reply: $ref.triageagent.suggested_reply,
  rationale: $ref.triageagent.rationale,
  confidence: $ref.triageagent.confidence,
}
let problem = schemaProblem(answer)
if (!problem && String($ref.validanswer.passed) !== 'true') problem = 'the answer guardrail failed'
let proposal = null
// What the quote check removed, and the model's category if the check replaced it.
const quoteCheck = { failed: [], downgradedFrom: null }
// Why the suggested reply was withheld; empty when it is shown.
const replyCheck = { withheld: [] }
// Where the answer repeated ticket data (never the data itself), and the category it had if that replaced it.
const outputCheck = { repeated: [], downgradedFrom: null }
if (!problem) {
  const found = answer.extracted.filter((e) => quoted(e.evidence))
  const missing = answer.extracted.filter((e) => !quoted(e.evidence))
  const unsafe = (e) => sensitive(`${e.value}\n${e.evidence}`).length > 0
  const echoes = (e) => repeats(e.value, e.evidence).length > 0
  // The words of a failed quote are recorded, unless they hold a credential, a contact detail or ticket data.
  quoteCheck.failed = missing.map((e) => ({
    field: e.field,
    evidence: unsafe(e) || echoes(e) ? null : e.evidence,
  }))
  const downgrade = answer.category !== 'needs_review' && unsupported(answer.impact, found, missing)
  if (downgrade) quoteCheck.downgradedFrom = answer.category
  const judged = downgrade ? 'needs_review' : answer.category

  // Everything the model wrote, and everything that would be written to the ticket.
  const would = follows(judged, answer.impact, answer.work_blocked)
  for (const [where, ...texts] of [
    ['suggested_reply', answer.suggested_reply],
    ['rationale', answer.rationale],
    ['extracted', ...answer.extracted.flatMap((e) => [e.value, e.evidence])],
    ['written_field', judged, String(answer.confidence), would.team, would.priority],
  ]) {
    for (const kind of repeats(...texts)) outputCheck.repeated.push({ where, kind })
  }
  const leaked = outputCheck.repeated.length > 0
  if (leaked && judged !== 'needs_review') outputCheck.downgradedFrom = judged
  const category = leaked ? 'needs_review' : judged

  replyCheck.withheld = replyProblems(answer.suggested_reply)
  if (leaked) replyCheck.withheld.push('repeats_ticket_data')
  const rationale = repeats(answer.rationale).length ? '' : answer.rationale
  proposal = {
    category,
    impact: answer.impact,
    work_blocked: answer.work_blocked,
    ...follows(category, answer.impact, answer.work_blocked),
    // A fact holding a credential, a contact detail or ticket data is dropped: it is never stored or shown.
    extracted: found.filter((e) => !unsafe(e) && !echoes(e)),
    // A draft for the person to read. Nothing in this workflow sends it.
    suggested_reply: replyCheck.withheld.length ? '' : answer.suggested_reply,
    rationale: [leaked && REPEATED, downgrade && DOWNGRADED, rationale].filter(Boolean).join(' '),
    confidence: answer.confidence,
  }
}

const checks = []
const check = (name, passed, detail) => checks.push({ name, passed, detail: passed ? 'ok' : detail })
check('schema_valid', !problem, problem)

const changes = []
// A blocked run echoes its proposal, so a rationale that fails the text check is removed from it.
if (proposal) {
  check(
    'confidence_above_threshold',
    proposal.confidence >= THRESHOLD,
    `confidence ${proposal.confidence} is below ${THRESHOLD}`,
  )
  // A category on the record was approved by a person: a new proposal never replaces it.
  check('no_protected_overwrite', !current.triage_category, `triage_category is already ${current.triage_category}`)
  check('ticket_open', current.status === 'open', `the ticket is ${current.status || 'of unknown status'}`)
  const held = sensitive(answer.rationale)
  check('no_sensitive_text', held.length === 0, `the notes contain: ${held.join(', ')}`)
  if (held.length) proposal.rationale = outputCheck.repeated.length ? REPEATED : ''

  // The only four properties this workflow can propose. None closes a ticket or touches the requester.
  const change = (property, proposed) => {
    const have = current[property] ?? null
    if (have !== proposed) changes.push({ property, current: have, proposed })
  }
  change('triage_category', proposal.category)
  change('triage_confidence', String(proposal.confidence))
  if (proposal.team !== 'unchanged') change('team', proposal.team)
  if (proposal.priority !== 'unchanged') change('priority', proposal.priority)

  // The last look at what leaves, apart from this file's own two sentences. It should find nothing.
  const left = repeats(
    proposal.rationale.replace(REPEATED, '').replace(DOWNGRADED, ''),
    proposal.suggested_reply,
    ...proposal.extracted.flatMap((e) => [e.value, e.evidence]),
    ...changes.map((c) => c.proposed),
  )
  check('no_repeated_secret', left.length === 0, `the answer still repeats: ${left.join(', ')}`)
  if (left.length) {
    Object.assign(proposal, { rationale: REPEATED, suggested_reply: '', extracted: [] })
    changes.length = 0
  }
}

return {
  ticketId: context.ticketId,
  proposal,
  checks,
  passed: checks.every((c) => c.passed),
  changes,
  quoteCheck,
  replyCheck,
  outputCheck,
}
