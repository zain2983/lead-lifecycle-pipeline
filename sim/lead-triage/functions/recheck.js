// Time passed while the proposal waited for a person. Read the record again and write only if it still holds
// what the person saw: otherwise a stale approval could overwrite a newer value or move a stage backwards.
const policy = $ref.policy.result
const contact = $ref.rereadcontact.contact
const p = (contact && contact.properties) || {}
const now = (name) => {
  const value = p[name]
  return value === undefined || value === null || String(value).trim() === '' ? null : String(value).trim()
}
const problems = []
if (!contact || String(contact.id) !== String(policy.contactId)) problems.push('the record is not the one proposed for')
if (String(p.hs_email_optout) === 'true') problems.push('the contact has opted out of email')
// Numbers come back as text, possibly written differently (0.9 and 0.90).
const same = (name, a, b) =>
  a === b || (name === 'triage_confidence' && a !== null && b !== null && Number(a) === Number(b))
for (const change of policy.changes) {
  if (!same(change.property, now(change.property), change.current)) {
    problems.push(`${change.property} changed while the proposal waited`)
  }
}
// The disposition is checked even when it isn't among the changes.
const disposition = policy.changes.find((c) => c.property === 'triage_disposition')
if (!disposition && now('triage_disposition') !== policy.proposal.triage_disposition) {
  problems.push('triage_disposition changed while the proposal waited')
}
const properties = {}
for (const change of policy.changes) properties[change.property] = change.proposed
const nothing = Object.keys(properties).length === 0
return {
  safe: problems.length === 0 && !nothing,
  detail: nothing ? 'nothing to write' : problems.join('; '),
  properties,
  propertiesJson: JSON.stringify(properties),
}
