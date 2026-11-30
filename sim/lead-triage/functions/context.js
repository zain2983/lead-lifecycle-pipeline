// One shape for both sources: a snapshot (evals, tests) or the HubSpot read. Only the fields listed here go
// further, so nothing else on the record reaches the model: no name, no email address, no phone number.
const text = (value) =>
  value === undefined || value === null || String(value).trim() === ''
    ? null
    : String(value).trim().slice(0, 4000)
const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

const snapshot = object($ref.start.snapshot)
const fromSnapshot = Object.keys(snapshot).length > 0
const contact = fromSnapshot ? {} : object($ref.getcontact.contact)
const p = object(contact.properties)
const company = fromSnapshot ? object(snapshot.company) : object(object($ref.getcompany.company).properties)
if (!fromSnapshot && !contact.id) throw new Error('no snapshot and no contact was read')

const email = text(p.email)
const lead = {
  emailDomain: fromSnapshot
    ? text(snapshot.emailDomain)
    : email && email.includes('@')
      ? email.split('@').pop().toLowerCase()
      : null,
  jobTitle: text(fromSnapshot ? snapshot.jobTitle : p.jobtitle),
  companyName: text(fromSnapshot ? snapshot.companyName : p.company),
  message: text(fromSnapshot ? snapshot.message : p.message),
  city: text(fromSnapshot ? snapshot.city : p.city),
  country: text(fromSnapshot ? snapshot.country : p.country),
  company: Object.keys(company).length
    ? {
        name: text(company.name),
        domain: text(company.domain),
        industry: text(company.industry),
        employees: text(fromSnapshot ? company.employees : company.numberofemployees),
        city: text(company.city),
        country: text(company.country),
      }
    : null,
  serviceArea: fromSnapshot && Array.isArray(snapshot.serviceArea) ? snapshot.serviceArea : [],
  possibleDuplicates:
    fromSnapshot && Array.isArray(snapshot.possibleDuplicates) ? snapshot.possibleDuplicates : [],
}
// What the record holds now: compared with the proposal, never overwritten without a check.
const current = {
  lifecyclestage: text(fromSnapshot ? snapshot.lifecycleStage : p.lifecyclestage),
  hs_lead_status: text(fromSnapshot ? snapshot.leadStatus : p.hs_lead_status),
  triage_disposition: text(fromSnapshot ? snapshot.triageDisposition : p.triage_disposition),
  triage_confidence: text(fromSnapshot ? null : p.triage_confidence),
}
return {
  // A snapshot never has a record to write to.
  contactId: fromSnapshot ? null : String(contact.id),
  source: fromSnapshot ? 'snapshot' : 'hubspot',
  lead,
  current,
  optedOut: fromSnapshot ? snapshot.optedOut === true : String(p.hs_email_optout) === 'true',
  // Unknown counts as sensitive: only an explicit `false` turns the health-word check off.
  sensitive: !(fromSnapshot && snapshot.sensitive === false),
}
