import { describe, expect, it } from 'vitest'
import type { Job } from '../api/types'
import { jobHeadline, jobResultSummary, jobStatusSemantics } from './overviewJobs'

const job = (overrides: Partial<Job>): Job => ({
  id: 1,
  kind: 'experiment.run',
  status: 'done',
  payload: {},
  attempts: 1,
  error: null,
  result: null,
  experiment_id: null,
  triage_id: null,
  created_at: null,
  started_at: null,
  finished_at: null,
  ...overrides,
})

describe('job words', () => {
  it('keeps green for results: a finished job is neutral, a failed one negative', () => {
    expect(jobStatusSemantics('done')).toMatchObject({ label: 'Done', tone: 'neutral' })
    expect(jobStatusSemantics('failed')).toMatchObject({ label: 'Failed', tone: 'negative' })
    expect(jobStatusSemantics('running')).toMatchObject({ tone: 'info', icon: 'pulse' })
  })

})

describe('jobResultSummary', () => {
  it.each([
    [{ kind: 'experiment.resume', result: { status: 'awaiting_decision' } }, 'Now: Needs your decision'],
    [{ kind: 'topics.refresh', result: { topics: ['a', 'b'] } }, 'Refreshed 2 topics'],
    [{ kind: 'discover', result: { selected: 12, text_fetched: 8 } }, 'Found 12 new papers · 8 full texts fetched'],
    [{ kind: 'distill', result: { papers: 5, claims: 23, testable: 18 } }, 'Summarised 5 papers into 23 claims (18 testable)'],
    [{ kind: 'match', result: { matched: 652 } }, 'Ranked 652 claims'],
    [{ kind: 'project.roofline', result: { decode: { tokens_per_s: 107.31, bandwidth_utilization: 0.58 } } }, 'Decodes at 107.3 tok/s · 58% of the bandwidth limit'],
    [{ kind: 'explain', result: { claims: 25, papers: 3, nested: { a: 1 } } }, '25 claims · 3 papers'],
    [{ kind: 'explain', result: null }, null],
  ])('%j', (input, expected) => {
    expect(jobResultSummary(input as Pick<Job, 'kind' | 'result'>)).toBe(expected)
  })

  it('reads a failure before anything else', () => {
    const failed = job({ status: 'failed', error: 'smoke benchmark failed (exit 124):\n[timeout after 1800s]' })
    expect(jobHeadline(failed)).toEqual({ text: 'Smoke test failed: Timed out after 30 min', tone: 'negative' })
    expect(jobHeadline(job({ status: 'queued' }))).toEqual({ text: 'Waiting for a worker', tone: 'neutral' })
  })
})
