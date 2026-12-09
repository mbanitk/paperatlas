/**
 * Plain-language helpers for queued jobs and service health (System page, JobStatus): one word and tone per
 * job status, a human name per job kind, a one-line result, and the System answer line. Unit-tested in
 * overviewJobs.test.ts.
 */

import type { Job } from '../api/types'
import { formatNumber, humanize, pluralize } from './format'
import { plainFailure } from './overview'
import { statusSemantics, type SemanticInfo } from './semantics'

/** Job statuses. A finished job isn't a result, so "Done" is neutral; only failures are red. */
export const JOB_STATUS: Record<string, SemanticInfo> = {
  queued: { label: 'Queued', tone: 'neutral', icon: 'clock', description: 'Waiting for a worker to pick it up.' },
  running: { label: 'Running', tone: 'info', icon: 'pulse', description: 'A worker is running it now.' },
  done: { label: 'Done', tone: 'neutral', icon: 'check', description: 'Finished without errors.' },
  failed: { label: 'Failed', tone: 'negative', icon: 'x', description: 'Stopped with an error; see the error output.' },
  cancelled: { label: 'Cancelled', tone: 'neutral', icon: 'minus', description: 'Stopped before it finished.' },
}

export function jobStatusSemantics(status: string | null | undefined): SemanticInfo {
  return JOB_STATUS[status ?? ''] ?? { label: humanize(status ?? 'unknown'), tone: 'neutral', icon: 'question', description: '' }
}

const num = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * One plain line for what a finished job produced: "Next: Needs your decision", "Refreshed 10 topics",
 * "Summarised 5 papers into 23 claims (18 testable)". `null` when there is nothing worth saying.
 */
export function jobResultSummary(job: Pick<Job, 'kind' | 'result'>): string | null {
  const result = job.result
  if (!result) return null
  switch (job.kind) {
    case 'experiment.run':
    case 'experiment.resume':
      return typeof result.status === 'string' ? `Now: ${statusSemantics(result.status).label}` : null
    case 'triage.run':
      return typeof result.status === 'string' ? `Now: ${humanize(result.status)}` : null
    case 'topics.refresh':
      return Array.isArray(result.topics) ? `Refreshed ${pluralize(result.topics.length, 'topic')}` : null
    case 'discover':
      return num(result.selected)
        ? `Found ${pluralize(result.selected, 'new paper')}${num(result.text_fetched) ? ` · ${pluralize(result.text_fetched, 'full text')} fetched` : ''}`
        : null
    case 'distill':
      return num(result.papers)
        ? `Summarised ${pluralize(result.papers, 'paper')}${num(result.claims) ? ` into ${pluralize(result.claims, 'claim')}` : ''}${num(result.testable) ? ` (${result.testable} testable)` : ''}`
        : null
    case 'match':
      return num(result.matched) ? `Ranked ${pluralize(result.matched, 'claim')}` : null
    case 'project.roofline': {
      const decode = result.decode as { tokens_per_s?: unknown; bandwidth_utilization?: unknown } | null | undefined
      const parts = [
        num(decode?.tokens_per_s) && `Decodes at ${formatNumber(decode.tokens_per_s, 1)} tok/s`,
        num(decode?.bandwidth_utilization) && `${formatNumber(decode.bandwidth_utilization * 100, 0)}% of the bandwidth limit`,
      ].filter(Boolean)
      return parts.length ? parts.join(' · ') : null
    }
    default: {
      const scalars = Object.entries(result).filter(([, value]) => num(value) || typeof value === 'boolean' || typeof value === 'string')
      if (!scalars.length) return null
      return scalars
        .slice(0, 4)
        .map(([key, value]) => (num(value) ? `${formatNumber(value)} ${humanize(key)}` : `${humanize(key)}: ${typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}`))
        .join(' · ')
    }
  }
}

export interface JobHeadline {
  text: string
  tone: 'negative' | 'neutral' | 'info'
}

/** The first thing to read about a job: its failure, its result, or what it's doing. */
export function jobHeadline(job: Pick<Job, 'kind' | 'status' | 'result' | 'error'>): JobHeadline {
  if (job.status === 'failed' || job.error) {
    const failure = plainFailure(job.error)
    return { text: failure.reason ? `${failure.headline}: ${failure.reason}` : failure.headline, tone: 'negative' }
  }
  if (job.status === 'queued') return { text: 'Waiting for a worker', tone: 'neutral' }
  if (job.status === 'running') return { text: 'Running now', tone: 'info' }
  if (job.status === 'cancelled') return { text: 'Cancelled before it finished', tone: 'neutral' }
  return { text: jobResultSummary(job) ?? 'Finished', tone: 'neutral' }
}

// ---- service health + System answer line ----------------------------------------------------------------
