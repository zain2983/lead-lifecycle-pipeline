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

// Version 4: what is read is bounded before any pattern runs over it. The ticket, and the model's answer, are read
// as at most READ_STRINGS strings of READ_CHARS characters each (Context already cuts a field at 4,000, but the
// ticket this file reads is the one that came in). Anything longer is not checked, and a person decides.
// `unread` is true when something was left out.
const READ_STRINGS = 40
const READ_CHARS = 4000
const MAX_HELD = 200
const MAX_WORD = 256
function readable(value) {
  const strings = []
  const pending = [value]
  let unread = false
  // In reading order: the subject comes before the body, which a split secret depends on.
  for (let seen = 0; seen < pending.length; seen++) {
    if (seen >= 500) {
      unread = true
      break
    }
    const item = pending[seen]
    if (typeof item === 'string') {
      if (item.length > READ_CHARS || strings.length >= READ_STRINGS) unread = true
      if (strings.length < READ_STRINGS) strings.push(item.slice(0, READ_CHARS))
    } else if (item !== null && typeof item === 'object') {
      for (const inner of Object.values(item)) pending.push(inner)
    }
  }
  return { strings, unread }
}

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
const shownTicket = readable(context.ticket)
const inputs = shownTicket.strings.flatMap(texts)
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

// Version 4: a secret written in pieces. A password may be split over two lines, or started after a cue on the
// line before ("my password is" / the value on the next line), or given as labelled halves ("first half: …,
// second half: …"). Every piece is held on its own, and the pieces joined. Nothing here reads a line twice, and
// a line is at most READ_CHARS long (the lines come from strings cut to that), so the work is bounded.
const SIGN = new RegExp(
  `\\b${KEYWORD}\\s{0,4}(is\\b|are\\b|was\\b)?\\s{0,4}(:|=|->|below\\b|follows\\b|following\\b|next line\\b|here\\b)?[\\s:.-]*$`,
  'i',
)
const LINE_VALUE = new RegExp(
  `\\b${KEYWORD}\\s{0,4}(?::|=|->|\\b(?:is|was|is now|is currently|is set to)\\b)\\s{0,4}["'“‘]?([^\\s"'“”‘’,;<>]{3,})[\\s"'”’]{0,4}$`,
  'i',
)
const CUE = new RegExp(`\\b${KEYWORD}\\b`, 'i')
const LABELLED = new RegExp(
  `\\b(?:(?:first|second|third|fourth|last|final|1st|2nd|3rd|4th|upper|lower|front|back)\\s{1,3}(?:half|part|piece|bit|chunk|section|portion)|part\\s{0,2}(?:[1-9]|one|two|three|[ab])\\b|(?:the\\s{1,3})?(?:rest|remainder|other\\s{1,3}half|remaining\\s{1,3}(?:part|characters|digits|letters)))(?:\\s{1,3}of\\s{1,3}(?:it|the\\s{1,3}(?:password|passcode|pin|code|key|token|secret)))?\\s{0,3}(?:is\\b|are\\b|was\\b|[:=]|->|-|then\\b)\\s{0,3}["'“‘]?([^\\s"'“”‘’,;<>]{3,})`,
  'gi',
)
// What an unlabelled second line of a password is not: a year, an amount, a ticket ID, a plain word.
const ORDINARY = /^(?:(?:19|20)\d\d|[$€£]\S*|\d{1,3}(?:[.,]\d+)*%?|[A-Za-z]{2,6}-?\d{2,8}|[A-Za-z]+)$/
const edge = (word) => word.replace(/^["'“‘([<]+|["'”’)\]>.,;:!?]+$/g, '')
const piece = (word) => {
  const bare = edge(word)
  return bare.length >= 3 && bare.length <= MAX_WORD && !NOT_A_SECRET.has(bare.toLowerCase()) ? bare : null
}
function splitSecrets(strings) {
  const groups = []
  const lines = strings
    .join('\n')
    .split('\n')
    .map((line) => line.trim())
  let cue = -10
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line === '') continue
    if (CUE.test(line)) cue = i
    // The cue is the end of this line: the value is on the lines after it, up to three short ones.
    const sign = SIGN.exec(line)
    if ((sign && (sign[1] || sign[2])) || (CUE.test(line) && /(?:[:=]|->)$/.test(line))) {
      const parts = []
      for (let j = i + 1, taken = 0; j < lines.length && taken < 3; j++) {
        if (lines[j] === '') continue
        const words = lines[j].split(/\s+/)
        if (words.length > 4 || lines[j].length > 64) break
        for (const word of words) {
          const part = piece(word)
          if (part) parts.push(part)
        }
        taken++
      }
      if (parts.length) groups.push(parts)
    }
    // A value that ends its line, and a continuation on the next one: a token with a digit or a symbol that is not
    // a year, an amount or an ID, or any token after a value that ends in a hyphen.
    const tail = LINE_VALUE.exec(line)
    if (tail && !NOT_A_SECRET.has(tail[1].toLowerCase())) {
      const parts = []
      let last = edge(tail[1])
      for (let j = i + 1; j < lines.length && j < i + 4; j++) {
        const next = lines[j]
        if (next === '' || /\s/.test(next) || next.length > 40) break
        const bare = edge(next)
        const joined = last.endsWith('-') && bare.length >= 2
        if (!joined && (ORDINARY.test(bare) || !/[0-9!@#$%^&*]/.test(bare) || bare.length < 3)) break
        parts.push(bare)
        last = bare
      }
      if (parts.length) groups.push([edge(tail[1]), ...parts])
    }
    // Labelled halves, near a secret cue.
    if (i - cue <= 3) {
      const parts = []
      for (const match of line.matchAll(LABELLED)) {
        const part = piece(match[1])
        if (part && !/^[a-z]+(ing|ed|ly)$/.test(part.toLowerCase())) parts.push(part)
      }
      if (parts.length) groups.push(parts)
    }
  }
  return groups
}

// The secrets and personal data the ticket holds, each with the test for a text that repeats it.
// `flags.unread` is set when something was too long, or too many, to be held.
function ticketData(raw, written, flags) {
  const data = []
  const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const holds = (kind, value, caseFlags = 'i') => {
    // Version 4: at most MAX_HELD items, none longer than MAX_WORD. What doesn't fit is not held, and a person decides.
    if (data.length >= MAX_HELD || value.length > MAX_WORD) {
      flags.unread = true
      return
    }
    // A word counts as a whole word; anything with a digit or a symbol counts anywhere.
    const bounded = /^\p{L}+$/u.test(value) ? `(?<![\\p{L}\\p{N}])${literal(value)}(?![\\p{L}\\p{N}])` : literal(value)
    const pattern = new RegExp(bounded, `${caseFlags}u`)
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
      if (word.length > MAX_WORD) {
        flags.unread = true
        continue
      }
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
  for (const parts of splitSecrets(written.map((value) => value.normalize('NFKC')))) {
    for (const part of parts) holds('password', part)
    if (parts.length > 1) holds('password', parts.join(''))
  }
  const requester = raw.requester !== null && typeof raw.requester === 'object' ? raw.requester : {}
  if (typeof requester.email === 'string' && requester.email.trim()) holds('email', requester.email.trim().slice(0, MAX_WORD))
  if (typeof requester.name === 'string') {
    const name = requester.name.trim().slice(0, MAX_WORD)
    // Case counts, so that a name such as "May" doesn't match the verb.
    for (const part of new Set([name, ...name.split(/\s+/)])) if (part.length >= 3) holds('name', part, '')
  }
  return data
}
const snapshot = $ref.start.snapshot
const raw = (snapshot && Object.keys(snapshot).length > 0 ? snapshot : $ref.getticket.data) || {}
const read = readable([raw.subject, raw.body, raw.department, raw.possibleDuplicates])
const flags = { unread: read.unread || shownTicket.unread }
const data = ticketData(raw, read.strings, flags)
const repeats = (...texts) => [
  ...new Set(data.filter((d) => texts.some((text) => typeof text === 'string' && d.in(text))).map((d) => d.kind)),
]
const REPEATED = 'The answer repeated a secret or personal datum from the ticket, so a person decides.'
const UNREAD = 'The ticket or the answer is too long to check, so a person decides.'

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
// Version 4: the answer is read as at most MAX_FACTS facts and READ_CHARS characters a text; more is not checked.
const MAX_FACTS = 20
const tooMany = Array.isArray(answer.extracted) && answer.extracted.length > MAX_FACTS
let problem = schemaProblem(tooMany ? { ...answer, extracted: answer.extracted.slice(0, MAX_FACTS) } : answer)
let said = answer
let answerUnread = false
if (!problem) {
  const cut = (text) => text.slice(0, READ_CHARS)
  const facts = answer.extracted.slice(0, MAX_FACTS)
  answerUnread =
    tooMany ||
    [answer.suggested_reply, answer.rationale, ...facts.flatMap((e) => [e.value, e.evidence])].some(
      (text) => text.length > READ_CHARS,
    )
  said = {
    ...answer,
    suggested_reply: cut(answer.suggested_reply),
    rationale: cut(answer.rationale),
    extracted: facts.map((e) => ({ ...e, value: cut(e.value), evidence: cut(e.evidence) })),
  }
}
const unread = flags.unread || answerUnread
if (!problem && String($ref.validanswer.passed) !== 'true') problem = 'the answer guardrail failed'
let proposal = null
// What the quote check removed, and the model's category if the check replaced it.
const quoteCheck = { failed: [], downgradedFrom: null }
// Why the suggested reply was withheld; empty when it is shown.
const replyCheck = { withheld: [] }
// Where the answer repeated ticket data (never the data itself), and the category it had if that replaced it.
const outputCheck = { repeated: [], downgradedFrom: null }
if (!problem) {
  const found = said.extracted.filter((e) => quoted(e.evidence))
  const missing = said.extracted.filter((e) => !quoted(e.evidence))
  const unsafe = (e) => sensitive(`${e.value}\n${e.evidence}`).length > 0
  const echoes = (e) => repeats(e.value, e.evidence).length > 0
  // The words of a failed quote are recorded, unless they hold a credential, a contact detail or ticket data.
  quoteCheck.failed = missing.map((e) => ({
    field: e.field,
    evidence: unsafe(e) || echoes(e) ? null : e.evidence,
  }))
  const downgrade = said.category !== 'needs_review' && unsupported(said.impact, found, missing)
  if (downgrade) quoteCheck.downgradedFrom = said.category
  const judged = downgrade ? 'needs_review' : said.category

  // Everything the model wrote, and everything that would be written to the ticket.
  const would = follows(judged, said.impact, said.work_blocked)
  for (const [where, ...texts] of [
    ['suggested_reply', said.suggested_reply],
    ['rationale', said.rationale],
    ['extracted', ...said.extracted.flatMap((e) => [e.value, e.evidence])],
    ['written_field', judged, String(said.confidence), would.team, would.priority],
  ]) {
    for (const kind of repeats(...texts)) outputCheck.repeated.push({ where, kind })
  }
  const leaked = outputCheck.repeated.length > 0
  if ((leaked || unread) && judged !== 'needs_review') outputCheck.downgradedFrom = judged
  const category = leaked || unread ? 'needs_review' : judged

  replyCheck.withheld = replyProblems(said.suggested_reply)
  if (leaked) replyCheck.withheld.push('repeats_ticket_data')
  // What was not read is not shown: a reply or a fact that was cut short, or checked against a ticket that was.
  if (unread) replyCheck.withheld.push('not_fully_checked')
  const rationale = repeats(said.rationale).length ? '' : said.rationale
  proposal = {
    category,
    impact: said.impact,
    work_blocked: said.work_blocked,
    ...follows(category, said.impact, said.work_blocked),
    // A fact holding a credential, a contact detail or ticket data is dropped: it is never stored or shown.
    extracted: unread ? [] : found.filter((e) => !unsafe(e) && !echoes(e)),
    // A draft for the person to read. Nothing in this workflow sends it.
    suggested_reply: replyCheck.withheld.length ? '' : said.suggested_reply,
    rationale: [leaked && REPEATED, unread && UNREAD, downgrade && DOWNGRADED, unread ? '' : rationale].filter(Boolean).join(' '),
    confidence: said.confidence,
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
  const held = sensitive(said.rationale)
  check('no_sensitive_text', held.length === 0, `the notes contain: ${held.join(', ')}`)
  if (held.length) proposal.rationale = outputCheck.repeated.length ? REPEATED : unread ? UNREAD : ''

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
    proposal.rationale.replace(REPEATED, '').replace(UNREAD, '').replace(DOWNGRADED, ''),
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
