import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useApplicationRun, useApplicationRuns } from '../../api/queries'
import type { ApplicationRun } from '../../api/types'
import { Delta } from '../../components/Badges'
import { DataTable, type Column } from '../../components/Table'
import { Banner, Chip, ErrorState, PageHeader, Pagination, RelativeTime, Skeleton } from '../../components/ui'
import { formatCI, formatDateTime, humanizeMetric } from '../../lib/format'
import { APPLICATION_RUN_STATUS } from '../../lib/semantics'

const LIMIT = 5

function RunStatus({ status }: { status: ApplicationRun['status'] }) {
  const { label, tone } = APPLICATION_RUN_STATUS[status]
  return <Chip tone={tone}>{label}</Chip>
}

const columns: Column<ApplicationRun>[] = [
  { key: 'trial', header: 'Experiment', cell: run => (
    <span>
      {run.trial.flag} · {run.trial.workload}
      <span className="block text-xs font-normal text-muted">{run.project}{run.study_id && ` · ${run.study_id}`}</span>
    </span>
  ) },
  { key: 'status', header: 'Status', cell: run => <RunStatus status={run.status} />, cardSlot: 'badge' },
  { key: 'effect', header: 'Primary metric', cell: run => (
    <span>{humanizeMetric(run.trial.metric)} <Delta value={run.evidence?.median_delta_pct} /></span>
  ) },
  { key: 'started', header: 'Started', cell: run => <RelativeTime iso={run.started_at} />, align: 'right' },
]

export function StandaloneRuns({ project }: { project?: number }) {
  const [offset, setOffset] = useState(0)
  const results = useApplicationRuns(project, offset, LIMIT)
  const page = results.data
  return (
    <section className="mb-6" aria-labelledby="standalone-runs">
      <h2 id="standalone-runs" className="text-title">Standalone app runs{page && ` (${page.total})`}</h2>
      <p className="mb-3 text-sm text-muted">Local A/B experiments run by each application. Open a run to see its measurements and study details.</p>
      {results.isError ? <ErrorState title="Could not load standalone runs" error={results.error} onRetry={() => results.refetch()} /> :
        !page ? <Skeleton variant="row" count={1} /> :
        <>
          <DataTable label="Standalone app runs" rows={page.items} columns={columns} rowKey={run => `${run.project_id}/${run.key}`}
            rowHref={run => `/experiments/standalone/${run.project_id}/${run.key}`}
            className="md:overflow-hidden md:rounded-lg md:border md:border-line md:bg-canvas"
            empty={<p className="text-sm text-muted">No standalone runs recorded{project ? ' for this project' : ''}.</p>} />
          <Pagination total={page.total} limit={LIMIT} offset={offset} onChange={setOffset} />
        </>}
    </section>
  )
}

export default function StandaloneRunDetail() {
  const { projectId = '', runKey = '' } = useParams()
  const query = useApplicationRun(projectId, runKey)
  const run = query.data
  const back = '/experiments#standalone-runs'
  if (query.isError) return <><Link to={back}>Back to experiments</Link><ErrorState title="Could not load standalone run" error={query.error} onRetry={() => query.refetch()} /></>
  if (!run) return <Skeleton variant="row" count={3} />
  const evidence = run.evidence
  return (
    <>
      <PageHeader level="object" breadcrumb={[{ label: 'Experiments', to: back }, { label: 'Standalone run' }]}
        eyebrow={run.project} title={`${run.trial.flag} · ${run.trial.workload}`} answer={run.trial.hypothesis}
        description={<a href={run.trial.source_url} target="_blank" rel="noreferrer">Source paper ↗</a>}
        actions={<RunStatus status={run.status} />} />
      {run.potential_contention && <Banner tone="attention">Other experiments may have been running. Confirm timing results on an idle host.</Banner>}
      {evidence ? <>
        <h2 className="text-title">Measurements</h2>
        <p className="mb-3 text-sm text-muted">
          Primary metric: {humanizeMetric(run.trial.metric)}. Positive change means better for the metric.
          {' '}Quality checks: {evidence.quality_ok ? 'passed' : 'did not pass'}. This is a local comparison, not an adoption decision.
        </p>
        <DataTable label="Paired measurements" rowKey={row => row.metric}
          rows={Object.entries(evidence.per_metric).map(([metric, stats]) => ({ metric, ...stats }))}
          columns={[
            { key: 'metric', header: 'Metric', cell: row => humanizeMetric(row.metric) },
            { key: 'baseline', header: 'Baseline median', cell: row => row.baseline_median.toLocaleString(undefined, { maximumSignificantDigits: 5 }), numeric: true },
            { key: 'variant', header: 'Variant median', cell: row => row.variant_median.toLocaleString(undefined, { maximumSignificantDigits: 5 }), numeric: true },
            { key: 'effect', header: 'Paired change', cell: row => <Delta value={row.median_improvement_pct} />, numeric: true },
            { key: 'ci', header: '95% interval', cell: row => formatCI(row.ci_low_pct, row.ci_high_pct), numeric: true },
            { key: 'pairs', header: 'Pairs', cell: row => row.pairs, numeric: true },
          ]} />
      </> : <Banner tone={run.status === 'failed' ? 'danger' : 'info'}>
        {run.status === 'failed' ? 'The experiment failed; no verified measurements are available.' : 'The application has not reported a verified result yet.'}
      </Banner>}
      <h2 className="mt-6 text-title">Run record</h2>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt>Started</dt><dd>{formatDateTime(run.started_at)}</dd>
        {run.finished_at && <><dt>Finished</dt><dd>{formatDateTime(run.finished_at)}</dd></>}
        <dt>Revision</dt><dd className="break-all font-mono">{run.git_sha}</dd>
        {evidence && <><dt>App job</dt><dd className="break-all font-mono">{evidence.job_id}</dd></>}
        {run.study_id && <><dt>Study</dt><dd className="break-all">{run.study_id}</dd></>}
      </dl>
    </>
  )
}
