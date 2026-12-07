import { describe, expect, it } from 'vitest'
import { experimentOutcome } from './experimentOutcome'
import { recommendForSummary } from './protocol'

const row = {
  status: 'awaiting_decision', verdict: 'partial', claimed_gain_pct: 260, median_delta_pct: 167,
  adoption_verdict: 'regression', adoption_median_delta_pct: -3.2,
  outcome_context: {
    paper_metric: 'throughput', paper_direction: 'increase', paper_value: 260, paper_unit: '%',
    metric: 'throughput_tokens_per_s', direction: 'higher_is_better', quality_ok: true,
    adoption_quality_ok: true, quality_problems: [], adoption_quality_problems: [],
    tested_on_default: false, worth_adopting: false, success_threshold_pct: 5,
  },
} satisfies Parameters<typeof experimentOutcome>[0]

describe('plain-language experiment outcome', () => {
  it('distinguishes percent of the reported improvement from the project change', () => {
    expect(experimentOutcome(row)).toMatchObject({
      paper: '260% higher throughput', test: '167% higher throughput (64.2% of claim)', project: '3.2% lower throughput',
    })
    expect(recommendForSummary(row)?.action).toBe('drop')
  })

  it('compares memory savings without reversing their sign, rounding a sub-percent claim to 1%, or capping attainment', () => {
    const r = { ...row, claimed_gain_pct: 0.93, median_delta_pct: 3.72, adoption_median_delta_pct: -7.6,
      outcome_context: { ...row.outcome_context, paper_metric: 'peak process memory', paper_direction: 'decrease',
        metric: 'peak_memory_gb', direction: 'lower_is_better' } }
    expect(experimentOutcome(r)).toMatchObject({
      paper: '0.93% less peak process memory', test: '3.7% less peak memory (400% of claim)', project: '7.6% more peak memory',
    })
  })

  it('does not equate unspecified performance gains or a task accuracy claim with decode speed', () => {
    for (const paper_metric of ['reported performance gain', 'task accuracy']) {
      const r = { ...row, claimed_gain_pct: 395, median_delta_pct: 2.8, adoption_verdict: 'small_gain',
        adoption_median_delta_pct: 0.1, outcome_context: { ...row.outcome_context, metric: 'decode_tokens_per_s', paper_metric } }
      const out = experimentOutcome(r)
      expect(out.paper).toContain('395%')
      expect(out.test).toBe('2.8% faster decoding')
      expect(out.project).toBe('0.1% faster decoding (goal: 5%)')
    }
  })

  it('distinguishes a reported percentage-point change from relative improvement', () => {
    const out = experimentOutcome({ ...row, claimed_gain_pct: 41.1,
      outcome_context: { ...row.outcome_context, paper_metric: 'task success', paper_unit: 'pp', paper_value: 23.9 } })
    expect(out.paper).toBe('task success up 23.9 points (41.1% relative)')
    expect(out.test).not.toContain('of claim')
  })

  it('does not promote noisy estimates or a gain that broke a memory limit', () => {
    const r: Parameters<typeof experimentOutcome>[0] = { ...row, verdict: 'not_reproduced',
      median_delta_pct: 0.05, adoption_median_delta_pct: 52.5,
      outcome_context: { ...row.outcome_context, adoption_quality_ok: false, adoption_quality_problems: ['peak memory increased'] } }
    expect(experimentOutcome(r)).toMatchObject({ test: 'No clear change (0.05% higher throughput)',
      project: '52.5% higher throughput, but memory limit failed' })
    expect(recommendForSummary(r)?.action).toBe('drop')
  })

  it('keeps a failed claim guardrail decisive, even when the project test alone looks mergeable', () => {
    expect(recommendForSummary({ ...row, verdict: 'regression', adoption_verdict: 'worth_adopting',
      outcome_context: { ...row.outcome_context, quality_ok: false } })?.action).toBe('drop')
  })

  it('distinguishes a shared workload test from missing data or a paper-only test', () => {
    const r = { ...row, adoption_verdict: null, adoption_median_delta_pct: null, claimed_gain_pct: 0 }
    expect(experimentOutcome(r)).toMatchObject({ project: 'Not tested on your workload', sameTest: false })
    expect(experimentOutcome(r).test).not.toContain('of claim')
    const same = { ...r, outcome_context: { ...r.outcome_context, tested_on_default: true, worth_adopting: true } }
    expect(experimentOutcome(same)).toMatchObject({ project: null, sameTest: true })
    expect(recommendForSummary(same)?.action).toBe('merge')
    expect(experimentOutcome({ ...r, outcome_context: undefined }).project).toBe('No separate result recorded')
    expect(experimentOutcome({ ...r, verdict: null, status: 'failed' }).test).toBe('Failed before a result')
  })
})
