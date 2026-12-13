import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { ExperimentSummary } from '../api/types'
import Experiments from './Experiments'

const state = vi.hoisted((): { items: ExperimentSummary[] } => ({ items: [] }))

vi.mock('../api/queries', () => ({
  useExperimentSearch: () => ({
    data: {
      items: state.items,
      total: state.items.length,
      overall: { needs_you: 1, active: 1, all: 1 },
      facets: {
        scope: { needs_you: 1, active: 1, all: 1 },
        status: [],
        verdict: [],
        adoption: [],
        category: [],
      },
    },
  }),
}))

const experiment: ExperimentSummary = {
  id: 303,
  project_id: 1,
  claim_id: 1,
  triage_id: null,
  status: 'awaiting_decision',
  gate: null,
  stage: null,
  flag_name: null,
  branch: null,
  error: null,
  title: 'Test experiment',
  technique: 'Test technique',
  category: null,
  claimed_gain_pct: 20,
  paper_id: 'paper-1',
  paper_title: 'Test paper',
  verdict: 'reproduced',
  median_delta_pct: 12.3,
  adoption_verdict: 'regression',
  adoption_median_delta_pct: -4.5,
  created_at: null,
  updated_at: null,
}

function renderList(items: ExperimentSummary[], path = '/p/1/experiments') {
  state.items = items
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/p/:projectId/experiments" element={<Experiments />} />
      </Routes>
    </MemoryRouter>,
  )
}

function renderCells(overrides: Partial<ExperimentSummary> = {}) {
  const html = renderList([{ ...experiment, ...overrides }])
  const cells = [...html.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)].map((match) => match[0])
  expect(cells).toHaveLength(4)
  return cells
}

it('keeps the search and filter controls available when the list has no matches', () => {
  const html = renderList([], '/p/1/experiments?q=unmatched')
  const header = html.match(/<thead>[\s\S]+?<\/thead>/)?.[0]
  expect(header).toContain('aria-label="Filter Experiment (active)"')
  expect(header).toContain('aria-label="Filter Claim"')
  expect(header).toContain('aria-label="Filter Here"')
  expect(html).not.toContain('aria-label="Search and filters"')
  expect(html).toContain('aria-live="polite">0 experiments match</p>')
  expect(html).toContain('Clear all filters')
})

it('shows a single list even on old tab links', () => {
  const html = renderList([experiment], '/p/1/experiments?tab=active')
  expect(html).not.toContain('role="tablist"')
  expect(html).toContain('<table')
})

it('shows the latest run start rather than the last edit in the time column', () => {
  const lastRun = '2026-01-02T03:04:05Z'
  const [, , , time] = renderCells({ last_run_at: lastRun, updated_at: '2026-01-03T03:04:05Z' })
  expect(time).toContain(`dateTime="${lastRun}"`)
  expect(time).not.toContain('2026-01-03')
})

it('links the experiment title without displaying its ID', () => {
  const [title] = renderCells()
  expect(title).toContain('href="/p/1/experiments/303"')
  expect(title).toContain('Test experiment')
  expect(title).not.toContain('#303')
})

describe('experiment result columns', () => {
  it('keeps claim results and paper gains separate from the here result', () => {
    const [, claim, here] = renderCells()
    expect(claim).toContain('data-outcome="verdict:reproduced"')
    expect(claim).toContain('+12.3%')
    expect(claim).toContain('Paper reports')
    expect(claim).not.toContain('adoption:regression')
    expect(here).toContain('data-outcome="adoption:regression"')
    expect(here).toContain('4.5%')
    expect(here).not.toContain('verdict:reproduced')
    expect(here).not.toContain('Paper reports')
  })

  it.each([null, undefined])('does not substitute claim results for an absent here result (%s)', (adoption_verdict) => {
    const [, claim, here] = renderCells({ adoption_verdict, adoption_median_delta_pct: null })
    expect(claim).toContain('data-outcome="verdict:reproduced"')
    expect(here).toContain('Not measured yet')
    expect(here).not.toContain('data-outcome')
    expect(here).not.toContain('12.3%')
  })

  it('shows a measured here result independently of a missing claim result', () => {
    const [, claim, here] = renderCells({ verdict: null, median_delta_pct: null })
    expect(claim).toContain('Not measured yet')
    expect(here).toContain('data-outcome="adoption:regression"')
    expect(here).toContain('4.5%')
  })
})

describe('experiment status lights', () => {
  it.each([
    'blocked', 'queued', 'planning', 'awaiting_approval', 'approving', 'building', 'smoke_testing',
    'tuning', 'waiting_gpu', 'running', 'judging',
  ] as const)('shows a pulsing green light before the title while %s', (status) => {
    const [title] = renderCells({ status })
    expect(title).toContain(`data-experiment-status="${status}"`)
    expect(title).toContain('text-positive-fg motion-safe:animate-pulse')
    expect(title.indexOf('data-experiment-status')).toBeLessThan(title.indexOf('Test experiment'))
  })

  it.each(['awaiting_decision', 'finalizing', 'cancelling', 'failed', 'cancelled', 'merged', 'dropped', 'rejected'] as const)('shows no light for %s', (status) => {
    const [title] = renderCells({ status })
    expect(title).not.toContain('data-experiment-status')
  })
})
