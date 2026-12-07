import type { ExperimentSummary } from '../api/types'
import { expectedMetricLabel } from './claims'
import { formatNumber } from './format'

type Summary = Pick<ExperimentSummary, 'outcome_context' | 'claimed_gain_pct' | 'verdict' | 'median_delta_pct' |
  'adoption_verdict' | 'adoption_median_delta_pct' | 'status'>

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const percent = (n: number) => {
  const magnitude = Math.abs(n)
  return magnitude > 0 && magnitude < 0.01 ? '<0.01%' : `${formatNumber(magnitude, magnitude < 1 ? 2 : 1)}%`
}

// Exact metric names only: a component's memory usage is not total peak memory, and goodput
// is not throughput. Don't turn a proxy metric into a percentage of the published claim.
const aliases: Record<string, string[]> = {
  peak_memory_gb: ['peak process memory', 'peak memory usage'],
  throughput_tokens_per_s: ['token throughput', 'aggregate token throughput', 'aggregate generated-token throughput'],
  decode_tokens_per_s: ['decode throughput', 'decoding speed'],
  ttft_ms: ['ttft'],
  e2e_latency_ms: ['end-to-end latency'],
}

function comparable(row: Summary) {
  const c = row.outcome_context
  if (!c?.paper_metric || !c.metric) return false
  const directionMatches = c.paper_direction === 'increase' && c.direction === 'higher_is_better' ||
    c.paper_direction === 'decrease' && c.direction === 'lower_is_better'
  const paper = c.paper_metric.trim().toLowerCase()
  return directionMatches && [c.metric, expectedMetricLabel(c.metric), ...(aliases[c.metric] ?? [])].includes(paper)
}

function change(value: number, metric: string, direction?: string | null) {
  if (value === 0) return `0% change${metric && ` in ${metric}`}`
  if (!metric || !direction || !['increase', 'decrease', 'higher_is_better', 'lower_is_better'].includes(direction)) {
    return `${percent(value)} ${value > 0 ? 'better' : 'worse'}${metric && ` on ${metric}`}`
  }
  const higher = (value > 0) === (direction === 'increase' || direction === 'higher_is_better')
  if (metric === 'decode speed') return `${percent(value)} ${higher ? 'faster' : 'slower'} decoding`
  if (metric === 'end-to-end latency') return `${percent(value)} ${higher ? 'longer' : 'shorter'} response time`
  if (metric === 'peak memory' || metric === 'peak process memory') return `${percent(value)} ${higher ? 'more' : 'less'} ${metric}`
  return `${percent(value)} ${higher ? 'higher' : 'lower'} ${metric}`
}

function observation(row: Summary, project: boolean) {
  const c = row.outcome_context
  const verdict = project ? row.adoption_verdict : row.verdict
  const delta = project ? row.adoption_median_delta_pct : row.median_delta_pct
  const quality = project ? c?.adoption_quality_ok : c?.quality_ok
  const problems = project ? c?.adoption_quality_problems : c?.quality_problems
  const metric = expectedMetricLabel(c?.metric)
  const estimate = finite(delta) ? change(delta, metric, c?.direction) : null
  if (verdict === 'inconclusive') return 'Not enough evidence'
  if (verdict === 'not_reproduced') return estimate ? `No clear change (${estimate})` : 'No clear change'
  if (verdict === 'regression' && (quality === false || (finite(delta) && delta >= 0))) {
    const warning = problems?.some(p => /memory/i.test(p)) ? 'memory limit failed' : 'checks failed'
    return estimate ? `${estimate}, but ${warning}` : warning
  }
  if (!estimate) return 'No measurement'
  if (verdict === 'small_gain' && finite(c?.success_threshold_pct)) return `${estimate} (goal: ${percent(c.success_threshold_pct)})`
  return estimate
}

export function experimentOutcome(row: Summary) {
  const c = row.outcome_context
  const reported = row.claimed_gain_pct
  const paperMetric = expectedMetricLabel(c?.paper_metric)
  const points = ['pp', 'p.p.', 'pts', 'points', 'percentage point', 'percentage points'].includes(c?.paper_unit?.toLowerCase().trim() ?? '')
  let paper: string
  if (points && finite(c?.paper_value) && finite(reported) && (c.paper_direction === 'increase' || c.paper_direction === 'decrease')) {
    paper = `${paperMetric || 'metric'} ${c.paper_direction === 'increase' ? 'up' : 'down'} ${formatNumber(Math.abs(c.paper_value))} points (${percent(reported)} relative)`
  } else if (finite(reported)) {
    if (!paperMetric || paperMetric === 'reported performance gain') paper = `${percent(reported)} ${reported >= 0 ? 'gain' : 'loss'} (metric unspecified)`
    else paper = change(reported, paperMetric, c?.paper_direction === 'none' ? null : c?.paper_direction)
  } else if (finite(c?.paper_value)) {
    const unit = points ? 'percentage points' : c.paper_unit
    paper = `${formatNumber(c.paper_value)}${unit ? ` ${unit}` : ''}${paperMetric && ` · ${paperMetric}`}`
  } else {
    paper = paperMetric ? `${paperMetric} (no percentage reported)` : 'No percentage reported'
  }
  if (!row.verdict) return { paper, test: row.status === 'failed' ? 'Failed before a result' : 'Not measured yet', project: null, sameTest: false }
  let test = observation(row, false)
  if ((row.verdict === 'partial' || row.verdict === 'reproduced') && comparable(row) &&
      finite(reported) && reported > 0 && finite(row.median_delta_pct) && row.median_delta_pct >= 0) {
    const ratio = 100 * row.median_delta_pct / reported
    if (finite(ratio)) test += ` (${percent(ratio)} of claim)`
  }
  const sameTest = !row.adoption_verdict && c?.tested_on_default === true
  const project = row.adoption_verdict ? observation(row, true) : sameTest ? null :
    c?.tested_on_default === false ? 'Not tested on your workload' : 'No separate result recorded'
  return { paper, test, project, sameTest }
}
