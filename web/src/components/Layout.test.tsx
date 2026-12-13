import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { scopePath } from '../lib/router'
import Layout from './Layout'

const state = vi.hoisted(() => ({ projects: [{ id: 7, name: 'inference-lab' }] }))

vi.mock('../api/queries', () => ({
  useProjects: () => ({ data: state.projects }),
  useServices: () => ({ data: { lab: { status: 'ok' } } }),
  useStats: () => ({ data: { awaiting_you: 2 } }),
}))

function renderLayout(path = '/p/7/recommendations') {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/p/:projectId/*" element={<Layout />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('workspace navigation', () => {
  beforeEach(() => {
    state.projects = [{ id: 7, name: 'inference-lab' }]
  })

  it('omits project selection and the redundant project name while keeping direct settings access for one project', () => {
    const html = renderLayout()
    expect(html).not.toContain('inference-lab')
    expect(html).not.toContain('project-switcher')
    expect(html).not.toContain('All projects')
    expect(html).toContain('href="/p/7/settings"')
    expect(html).toContain('href="/p/7/experiments"')
  })

  it('keeps project selection when more than one project exists', () => {
    state.projects.push({ id: 9, name: 'another-lab' })
    const html = renderLayout()
    expect(html).toContain('id="project-switcher"')
    expect(html).toContain('another-lab')
    expect(html).toContain('All projects')
  })

  it.each(['/p/7/recommendations', '/p/7/settings'])('keeps the home link logo-only on %s', (path) => {
    const html = renderLayout(path)
    expect(html).toContain('aria-label="PaperAtlas home"')
    expect(html).toContain('src="/favicon.svg"')
    expect(html).not.toContain('>PaperAtlas<')
  })

  it('scopes settings links without dropping the query or anchor', () => {
    expect(scopePath('/settings?section=models#configuration', 7)).toBe('/p/7/settings?section=models#configuration')
    expect(scopePath('/settings?project=9#configuration', 7)).toBe('/p/9/settings#configuration')
  })
})
