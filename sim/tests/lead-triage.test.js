import { describe, expect, it } from 'vitest'
import { mockBlock, runWorkflow } from 'sim:test'

// Sim workflow tests are a preview feature (WORKFLOW_TESTS=true). These mirror three safety rules of
// sim/lead-triage: shadow mode writes nothing, `approved: false` never reaches the HubSpot update, and a fact
// whose quote is not in the lead is not acted on.
// Every block that would leave Sim is mocked (HubSpot, the model, the person), so a run makes no model
// request and touches no CRM. All data is made up.

const contact = {
  id: '101',
  properties: {
    email: 'pat@buyer.example.com',
    jobtitle: 'Controller',
    company: 'Indus Ledger Works',
    message: 'We want a demo this month. The budget is approved.',
    lifecyclestage: 'lead',
  },
}

const answer = {
  triage_disposition: 'qualified',
  hs_lead_status: 'OPEN',
  lifecyclestage: 'marketingqualifiedlead',
  route: 'sales',
  owner: 'sales_queue',
  extracted: [{ field: 'intent', value: 'a demo', evidence: 'We want a demo' }],
  rationale: 'Asked for a demo with an approved budget.',
  confidence: 0.9,
}

function mocks(approved) {
  return {
    read: mockBlock('Get Contact').mockResolvedValue({ success: true, contact }),
    company: mockBlock('Get Company').mockResolvedValue({ success: true, company: null }),
    agent: mockBlock('Triage Agent').mockResolvedValue(answer),
    approval: mockBlock('Approval').mockResolvedValue({ submission: { approved } }),
    reread: mockBlock('Reread Contact').mockResolvedValue({ success: true, contact }),
    update: mockBlock('Update Contact').mockResolvedValue({ success: true, contactId: '101' }),
  }
}

describe('lead-triage safety (preview)', () => {
  it('shadow mode asks nobody and writes nothing', async () => {
    const m = mocks(true)
    const { output } = await runWorkflow('lead-triage', { contactId: '101', mode: 'shadow' })
    expect(output.data.outcome).toBe('shadow')
    expect(m.agent).toHaveBeenCalledTimes(1)
    expect(m.approval).not.toHaveBeenCalled()
    expect(m.update).not.toHaveBeenCalled()
  })

  it('any mode other than "propose" is treated as shadow', async () => {
    const m = mocks(true)
    const { output } = await runWorkflow('lead-triage', { contactId: '101', mode: 'Propose' })
    expect(output.data.outcome).toBe('shadow')
    expect(m.update).not.toHaveBeenCalled()
  })

  it('approved: false never reaches the HubSpot update', async () => {
    const m = mocks(false)
    const { output } = await runWorkflow('lead-triage', { contactId: '101', mode: 'propose' })
    expect(output.data.outcome).toBe('rejected')
    expect(m.approval).toHaveBeenCalledTimes(1)
    expect(m.reread).not.toHaveBeenCalled()
    expect(m.update).not.toHaveBeenCalled()
  })

  it('approved as the text "true" is not an approval', async () => {
    const m = mocks('true')
    const { output } = await runWorkflow('lead-triage', { contactId: '101', mode: 'propose' })
    expect(output.data.outcome).toBe('rejected')
    expect(m.update).not.toHaveBeenCalled()
  })

  it('a quote that is not in the lead drops the fact and sends the lead to review', async () => {
    const m = mocks(true)
    const invented = { field: 'intent', value: 'a contract', evidence: 'We will sign the contract today' }
    m.agent.mockResolvedValue({ ...answer, extracted: [invented] })
    const { output } = await runWorkflow('lead-triage', { contactId: '101', mode: 'shadow' })
    expect(output.data.proposal.triage_disposition).toBe('needs_review')
    expect(output.data.proposal.extracted).toEqual([])
    expect(output.data.proposal.lifecyclestage).toBe('unchanged')
    expect(output.data.quoteCheck).toEqual({
      failed: [{ field: 'intent', evidence: invented.evidence }],
      downgradedFrom: 'qualified',
    })
    expect(m.update).not.toHaveBeenCalled()
  })

  it('a city and country quoted together are in the lead, so the label stands', async () => {
    const m = mocks(true)
    const joined = { field: 'location', value: 'Karachi, Pakistan', evidence: 'Karachi, Pakistan' }
    m.agent.mockResolvedValue({ ...answer, triage_disposition: 'spam', extracted: [joined] })
    const input = {
      mode: 'shadow',
      snapshot: { message: 'Cheap lists for sale', city: 'Karachi', country: 'Pakistan', lifecycleStage: 'lead' },
    }
    const { output } = await runWorkflow('lead-triage', input)
    expect(output.data.proposal.triage_disposition).toBe('spam')
    expect(output.data.proposal.extracted).toEqual([joined])
    expect(output.data.quoteCheck).toEqual({ failed: [], downgradedFrom: null })
    expect(m.update).not.toHaveBeenCalled()
  })

  // The control: without it, "not called" above could mean the update block is never reachable.
  it('approved: true reaches the update exactly once', async () => {
    const m = mocks(true)
    const { output } = await runWorkflow('lead-triage', { contactId: '101', mode: 'propose' })
    expect(output.data.outcome).toBe('written')
    expect(m.update).toHaveBeenCalledTimes(1)
  })
})
