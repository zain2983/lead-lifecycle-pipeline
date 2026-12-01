// Time passed while the proposal waited for a person. Read the ticket again and write only if it still holds
// what the person saw. The write names the version read here, so the helpdesk refuses it if the ticket moves
// again before it arrives.
const policy = $ref.policy.result
const ticket = $ref.rereadticket.data
const now = (name) => {
  const value = ticket ? ticket[name] : null
  return value === undefined || value === null || String(value).trim() === '' ? null : String(value).trim()
}
const problems = []
if (!ticket || String(ticket.id) !== String(policy.ticketId)) problems.push('the record is not the one proposed for')
if (now('status') !== 'open') problems.push('the ticket is no longer open')
for (const change of policy.changes) {
  if (now(change.property) !== change.current) problems.push(`${change.property} changed while the proposal waited`)
}
// The category is checked even when it isn't among the changes.
const category = policy.changes.find((c) => c.property === 'triage_category')
if (!category && now('triage_category') !== policy.proposal.category) {
  problems.push('triage_category changed while the proposal waited')
}
const properties = {}
for (const change of policy.changes) properties[change.property] = change.proposed
const nothing = Object.keys(properties).length === 0
return {
  safe: problems.length === 0 && !nothing,
  detail: nothing ? 'nothing to write' : problems.join('; '),
  properties,
  body: { expectedVersion: ticket ? ticket.version : null, set: properties },
}
