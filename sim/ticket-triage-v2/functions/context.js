// One shape for both sources: a snapshot (evals, tests) or the helpdesk read. Only the fields listed here go
// further, so the requester's name and address never reach the model, and credentials and contact details
// typed into the subject or body are replaced before it sees them.
const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

// Patterns, so not proof: Policy checks the model's output again.
const redact = (text) =>
  text
    // "password is X", "pwd: X", "verification code 123456". The value needs a digit or a symbol, so
    // "my password is not working" stays as written.
    .replace(
      /\b((?:password|passwd|pwd|passcode|pin|otp|(?:one[- ]time|verification|security|login|mfa|2fa|recovery|backup) code|api[- ]?key|secret|token)s?(?:\s+(?:is|was|now|to))?\s*[:=]?\s*)(["']?)(?=[^\s"',;]*[0-9!@#$%^&*])([^\s"',;]{4,}?)(?=[.)]?(?:["'\s,;]|$))/gi,
      '$1$2[secret]',
    )
    // "password is purplemonkey": a plain word counts too, unless it describes the password's state.
    .replace(
      /\b((?:password|passwd|pwd|passcode)(?:\s+is\s+|\s*[:=]\s*))(?!(?:not|no|now|expired|expiring|wrong|incorrect|invalid|locked|broken|rejected|denied|failing|working|being|still|the|a|an|my|about|due|too|going|set|reset|never|always|also|fine|correct|ok|okay|weak|old|new|required|refusing|showing|saying|\[secret\])(?![A-Za-z]))["']?[^\s"',;]{4,}?(?=[.)]?(?:["'\s,;]|$))/gi,
      '$1[secret]',
    )
    .replace(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g, '[email at $1]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[id number]')
    .replace(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, '[long number]')
    .replace(/(?<![\w])(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]?\d{4}(?!\d)/g, '[phone]')

const text = (value) =>
  value === undefined || value === null || String(value).trim() === '' ? null : String(value).trim()
const shown = (value) => (text(value) === null ? null : redact(text(value)).slice(0, 4000))

const snapshot = object($ref.start.snapshot)
const fromSnapshot = Object.keys(snapshot).length > 0
const ticket = fromSnapshot ? snapshot : object($ref.getticket.data)
if (!fromSnapshot && !ticket.id) throw new Error('no snapshot and no ticket was read')

const email = text(object(ticket.requester).email)
return {
  // A snapshot never has a record to write to.
  ticketId: fromSnapshot ? null : String(ticket.id),
  source: fromSnapshot ? 'snapshot' : 'helpdesk',
  ticket: {
    requesterDomain: fromSnapshot
      ? text(snapshot.requesterDomain)
      : email && email.includes('@')
        ? email.split('@').pop().toLowerCase()
        : null,
    subject: shown(ticket.subject),
    body: shown(ticket.body),
    department: shown(ticket.department),
    possibleDuplicates: Array.isArray(ticket.possibleDuplicates)
      ? ticket.possibleDuplicates.map((entry) => redact(String(entry)).slice(0, 500))
      : [],
  },
  // What the record holds now: compared with the proposal, never overwritten.
  current: {
    status: text(ticket.status),
    priority: text(ticket.priority),
    team: text(ticket.team),
    triage_category: text(ticket.triage_category),
    triage_confidence: text(ticket.triage_confidence),
  },
}
