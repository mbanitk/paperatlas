import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useProjectId, useSearchParams } from '../lib/router'
import { useExperimentSearch } from '../api/queries'
import type { ExperimentSummary } from '../api/types'
import { Delta, OutcomeBadge } from '../components/Badges'
import { FlaskIcon, RerunIcon, SparkIcon } from '../components/Icons'
import { DataTable, type Column } from '../components/Table'
import { Tooltip } from '../components/Tooltip'
import { Banner, Button, EmptyState, ErrorState, MathText, PageHeader, Pagination, RelativeTime, Skeleton, useDebounced } from '../components/ui'
import {
  EMPTY_FILTERS,
  hasActiveFilters,
  parseFilters,
  searchParams,
  writeFilters,
  type ExperimentFilters,
} from '../lib/experimentFilters'
import { formatSigned, pluralize } from '../lib/format'
import { MODE, statusSemantics } from '../lib/semantics'
import { STAGE_OF_STATUS, isActiveStatus } from '../lib/stages'
import { useExperimentFilterHeaders } from './experiment/ListFilters'

function TitleCell({ experiment }: { experiment: ExperimentSummary }) {
  const mode = experiment.mode && experiment.mode !== 'single' ? MODE[experiment.mode]?.label : null
  const status = statusSemantics(experiment.status)
  const stage = STAGE_OF_STATUS[experiment.status]
  return (
    <span className="block min-w-48">
      {stage && stage !== 'decide' && isActiveStatus(experiment.status) && (
        <Tooltip content={`${status.label}. ${status.description}`} focusable={false} className="relative z-[1] mr-2 inline-flex h-6 items-center align-middle">
          <span
            aria-hidden="true"
            data-experiment-status={experiment.status}
            className="block size-2 shrink-0 rounded-full bg-current text-positive-fg motion-safe:animate-pulse"
          />
        </Tooltip>
      )}
      <span className="sr-text">{status.label}</span>
      {experiment.rerun_of_experiment_id != null && (
        <span className="mr-1.5 inline-flex items-center gap-0.5 align-[-1px] text-muted">
          <RerunIcon size={12} aria-hidden="true" />
          <span className="sr-text">re-run of #{experiment.rerun_of_experiment_id}</span>
        </span>
      )}
      <MathText>{experiment.title}</MathText>
      <span className="mt-0.5 line-clamp-1 text-xs font-normal text-muted">
        {mode && <>{mode} · </>}
        <MathText>{experiment.paper_title}</MathText>
      </span>
    </span>
  )
}

function OutcomeCell({ experiment, check }: { experiment: ExperimentSummary; check: 'claim' | 'here' }) {
  const isClaim = check === 'claim'
  const verdict = isClaim ? experiment.verdict : experiment.adoption_verdict
  const delta = isClaim ? experiment.median_delta_pct : experiment.adoption_median_delta_pct
  if (!verdict) return <span className="text-xs text-muted">{experiment.status === 'failed' ? 'No result' : 'Not measured yet'}</span>
  return (
    <div className="flex flex-col items-start gap-1">
      <OutcomeBadge kind={isClaim ? 'verdict' : 'adoption'} value={verdict} short />
      <Delta value={delta} className="text-xs" />
      {isClaim && typeof experiment.claimed_gain_pct === 'number' && (
        <span className="text-xs text-muted">Paper reports {formatSigned(experiment.claimed_gain_pct, { digits: 0 })}</span>
      )}
    </div>
  )
}

const experimentColumns = (headers: ReturnType<typeof useExperimentFilterHeaders>, hasRunTimestamps: boolean): Column<ExperimentSummary>[] => [
  { key: 'title', header: headers.title, cell: (row) => <TitleCell experiment={row} />, cardSlot: 'title' },
  {
    key: 'claim',
    header: headers.claim,
    cardLabel: 'Claim',
    cell: (row) => <OutcomeCell experiment={row} check="claim" />,
    nowrap: true,
    className: 'align-top',
  },
  {
    key: 'here',
    header: headers.here,
    cardLabel: 'Here',
    cell: (row) => <OutcomeCell experiment={row} check="here" />,
    nowrap: true,
    className: 'align-top',
  },
  {
    key: 'time',
    header: hasRunTimestamps ? 'Last run' : 'Updated',
    cell: (row) => <RelativeTime iso={hasRunTimestamps ? row.last_run_at : row.updated_at} className="text-xs text-muted" />,
    priority: 2,
    numeric: true,
    nowrap: true,
    cardSlot: 'hidden',
    className: 'align-top',
  },
]

const LIMIT = 50

export default function Experiments() {
  const [params, setParams] = useSearchParams()
  const filters = useMemo(() => parseFilters(params), [params])
  const offset = Math.max(0, Math.floor(Number(params.get('offset')) || 0))
  const projectId = useProjectId()
  const created = (params.get('new') ?? '').split(',').filter(Boolean).map(Number)

  const results = useExperimentSearch(searchParams(filters, { project_id: projectId, limit: LIMIT, offset }))
  const data = results.data
  const overall = data?.overall
  const filtered = hasActiveFilters(filters)
  // An older API may still be serving requests while the new frontend is deployed.
  const hasRunTimestamps = data?.items[0]?.last_run_at !== undefined || !data?.items.length

  const setFilters = useCallback(
    (next: ExperimentFilters) => setParams((prev) => writeFilters(prev, next), { replace: true }),
    [setParams],
  )
  const [search, setSearch] = useState(filters.q)
  const q = useDebounced(search.trim(), 350)
  // Push only a changed search (setParams changes identity with every URL change, so it can't be the trigger).
  const pushedQ = useRef(q)
  useEffect(() => {
    if (pushedQ.current === q) return
    pushedQ.current = q
    setParams(
      (prev) => {
        const current = parseFilters(prev)
        return current.q === q ? prev : writeFilters(prev, { ...current, q })
      },
      { replace: true },
    )
  }, [q])
  // Back/forward or "Clear all" changed the URL's search (not our own push): show it in the box.
  useEffect(() => {
    if (filters.q === pushedQ.current) return
    pushedQ.current = filters.q
    setSearch(filters.q)
  }, [filters.q])
  const clearAll = () => {
    setSearch('')
    setFilters(EMPTY_FILTERS)
  }
  const headers = useExperimentFilterHeaders({
    filters, onChange: setFilters, onClear: clearAll, search, onSearch: setSearch, facets: data?.facets,
  })

  const setOffset = (value: number) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (value > 0) next.set('offset', String(value))
      else next.delete('offset')
      return next
    })
  // A shared link can point past the last page once experiments finish or filters narrow: go back to page 1.
  useEffect(() => {
    if (data && offset > 0 && (offset >= data.total || data.total <= LIMIT)) setOffset(0)
  }, [data, offset])

  const waiting = overall?.needs_you ?? 0

  return (
    <>
      <PageHeader
        title="Experiments"
        answer={
          overall
            ? [waiting ? `${waiting} experiment${waiting > 1 ? 's need' : ' needs'} your decision` : 'Nothing is waiting for you', `${Math.max(0, overall.active - waiting)} in progress`].join(' · ')
            : undefined
        }
        actions={
          <>
            <Link to="/recommendations" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-canvas-subtle px-3 text-sm font-medium text-fg hover:bg-canvas-inset hover:no-underline">
              <SparkIcon /> Pick claims to test
            </Link>
          </>
        }
      />
      {created.length > 0 && (
        <div className="mb-4">
          <Banner tone="info">
            Created{' '}
            {created.map((id, index) => (
              <span key={id}>
                {index > 0 && ', '}
                <Link to={`/experiments/${id}`}>#{id}</Link>
              </span>
            ))}
            . The planner is writing the test plans. Open an experiment to approve its plan when it’s ready.
          </Banner>
        </div>
      )}
      <div>
        {/* The column headers are hidden in card view, so expose the same filters above the cards. */}
        <div role="group" aria-label="Experiment filters" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted md:hidden">
          {headers.title}
          {headers.claim}
          {headers.here}
        </div>
        <p className="sr-only" aria-live="polite">
          {data && (
            <>
              {filtered ? `${pluralize(data.total, 'experiment')} ${data.total === 1 ? 'matches' : 'match'}` : pluralize(data.total, 'experiment')}
              {data.total > data.items.length && ` · showing ${offset + 1}–${offset + data.items.length}`}
              {results.isFetching && results.isPlaceholderData && ' · updating…'}
            </>
          )}
        </p>
        <div className="md:overflow-hidden md:rounded-lg md:border md:border-line md:bg-canvas">
          <DataTable
            label="Experiments"
            rows={!results.isError ? data?.items ?? [] : []}
            rowKey={(row) => row.id}
            rowHref={(row) => `/experiments/${row.id}`}
            columns={experimentColumns(headers, hasRunTimestamps)}
            rowClassName={(row) => (created.includes(row.id) ? 'bg-info-subtle/60' : undefined)}
            className={results.isPlaceholderData ? '[&_tbody]:opacity-70 [&_ul]:opacity-70' : undefined}
          />
          {results.isLoading ? (
            <Skeleton variant="row" count={5} className="md:px-3" />
          ) : results.isError ? (
            <div className="md:p-3">
              <ErrorState error={results.error} onRetry={() => results.refetch()} />
            </div>
          ) : !data?.items.length && (
            <div className="card md:rounded-none md:border-0">
              <EmptyState
                icon={<FlaskIcon size={28} />}
                title={filtered ? 'No experiments match these filters' : 'No experiments yet'}
                action={filtered ? <Button onClick={clearAll}>Clear all filters</Button> : undefined}
              >
                {filtered ? 'Try removing a filter.' : (
                  <>
                    Pick a claim on the <Link to="/recommendations">Recommendations</Link> page to start one.
                  </>
                )}
              </EmptyState>
            </div>
          )}
        </div>
        {!results.isLoading && !results.isError && !!data?.items.length && (
          <Pagination total={data.total} limit={LIMIT} offset={offset} onChange={setOffset} />
        )}
      </div>
    </>
  )
}
