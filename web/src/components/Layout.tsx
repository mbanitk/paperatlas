import { Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate, useProjectId } from '../lib/router'
import { useProjects, useServices, useStats } from '../api/queries'
import { AlertIcon, GateIcon, MenuIcon, XIcon } from './Icons'
import { Counter, cx, Loading } from './ui'

const NAV = [
  { to: '/recommendations', label: 'Recommendations', end: false },
  { to: '/experiments', label: 'Experiments', end: false },
  { to: '/research', label: 'Research', end: false },
  { to: '/settings', label: 'Settings', end: false },
]

function currentSection(pathname: string) {
  const path = pathname.replace(/^\/p\/[^/]+/, '')
  return NAV.find((item) => path === item.to || path.startsWith(`${item.to}/`))
}

/** Which research workspace you're in; switching keeps the section (Recommendations, Experiments, …). */
function ProjectSwitcher({ projectId }: { projectId: number }) {
  const projects = useProjects()
  const navigate = useNavigate()
  const location = useLocation()
  const section = location.pathname.split('/')[3] ?? 'recommendations'
  return (
    <>
      <label htmlFor="project-switcher" className="sr-only">
        Project
      </label>
      <select
        id="project-switcher"
        className="input h-8 w-auto max-w-36 min-w-0 shrink py-0 text-sm font-semibold sm:max-w-44 md:max-w-56"
        value={projectId}
        onChange={(event) => navigate(event.target.value ? `/p/${event.target.value}/${section}` : '/')}
      >
        {projects.data?.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
        <option value="">All projects…</option>
      </select>
    </>
  )
}

function ServicesBanner() {
  const services = useServices()
  if (services.isLoading) return null
  if (services.isError) {
    return (
      <div role="alert" className="border-b border-negative/30 bg-negative-subtle">
        <div className="mx-auto flex max-w-7xl items-start gap-2 px-4 py-2 text-sm sm:px-6">
          <AlertIcon className="mt-0.5 shrink-0 text-negative-fg" />
          <span className="text-fg">
            <strong className="text-negative-fg">The gateway isn’t responding.</strong> What you see may be out of date. Start the services with{' '}
            <code className="code-inline">paperatlas services up</code>.
          </span>
        </div>
      </div>
    )
  }
  const down = Object.entries(services.data ?? {}).filter(([, health]) => health.status !== 'ok')
  if (!down.length) return null
  return (
    <div role="alert" className="border-b border-caution-emphasis/40 bg-caution-subtle">
      <div className="mx-auto flex max-w-7xl items-start gap-2 px-4 py-2 text-sm sm:px-6">
        <AlertIcon className="mt-0.5 shrink-0 text-caution-fg" />
        <span>
          <strong className="text-caution-fg">Some services are down:</strong> {down.map(([name, health]) => `${name} (${health.status})`).join(', ')}. Some
          panels won’t load until they’re back.
        </span>
      </div>
    </div>
  )
}

/** "Needs you 5": persistent pill on small screens, where the nav counter is inside the menu. */
function NeedsYouPill({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <Link
      to="/experiments?status=awaiting_approval,awaiting_decision"
      aria-label={`${count} ${count === 1 ? 'decision needs' : 'decisions need'} you`}
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-caution-emphasis bg-caution-subtle px-2.5 text-xs font-semibold whitespace-nowrap text-caution-fg hover:no-underline"
    >
      <GateIcon size={12} />
      Needs you
      <span className="tabular-nums">{count}</span>
    </Link>
  )
}

function navClass(isActive: boolean, compact = false) {
  return cx(
    'inline-flex items-center gap-1.5 text-sm whitespace-nowrap hover:no-underline',
    compact ? 'min-h-11 rounded-md px-3' : 'border-b-2 px-2.5 py-4',
    compact
      ? isActive
        ? 'bg-canvas-subtle font-semibold text-fg'
        : 'text-fg hover:bg-canvas-subtle'
      : isActive
        ? 'border-[#fd8c73] font-semibold text-fg'
        : 'border-transparent text-muted hover:border-line hover:text-fg',
  )
}

export default function Layout() {
  const projectId = useProjectId()
  const projects = useProjects()
  const multipleProjects = (projects.data?.length ?? 0) > 1
  const stats = useStats(projectId)
  const location = useLocation()
  const awaiting = projectId ? (stats.data?.awaiting_you ?? 0) : 0
  const headerRef = useRef<HTMLElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuId = useId()
  const section = currentSection(location.pathname)

  useEffect(() => {
    if (location.hash) {
      const target = document.getElementById(decodeURIComponent(location.hash.slice(1)))
      if (target) {
        target.scrollIntoView()
        return
      }
    }
    window.scrollTo({ top: 0 })
  }, [location.pathname, location.hash])

  useEffect(() => setMenuOpen(false), [location.pathname, location.search])

  // Publish the sticky header's height so anchors, popovers and toasts stay below it.
  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header) return
    const publish = () => document.documentElement.style.setProperty('--header-h', `${Math.ceil(header.getBoundingClientRect().height)}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>('a') ?? []).find((link) => link.getClientRects().length > 0)?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        menuButtonRef.current?.focus()
      }
    }
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !menuButtonRef.current?.contains(target)) setMenuOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [menuOpen])

  const counter = (to: string) =>
    to === '/experiments' && awaiting > 0 ? (
      <span aria-label={`${awaiting} waiting for you`} className="inline-flex">
        <Counter value={awaiting} tone="attention" />
      </span>
    ) : null

  return (
    <div className="min-h-screen">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded focus:bg-canvas focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <header ref={headerRef} className="sticky top-0 z-(--z-header) border-b border-line bg-canvas/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 sm:px-6 md:gap-4">
          <NavLink to="/" end className="flex shrink-0 items-center py-3 text-fg hover:no-underline" aria-label="PaperAtlas home">
            <img src="/favicon.svg" alt="" className="size-7" />
          </NavLink>

          {projectId ? (
            <>
              {multipleProjects && <ProjectSwitcher projectId={projectId} />}
              {/* Compact header below 768px: current section, "Needs you", and a menu with the sections. */}
              <div className="flex min-w-0 flex-1 items-center justify-end gap-2 md:hidden">
                <span className="sr-only">{section?.label}</span>
                <NeedsYouPill count={awaiting} />
              </div>
              <nav aria-label="Main" className="-mb-px hidden flex-1 gap-1 md:flex">
                {NAV.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => navClass(isActive)}>
                    {item.label}
                    {counter(item.to)}
                  </NavLink>
                ))}
              </nav>
              <button
                ref={menuButtonRef}
                type="button"
                aria-expanded={menuOpen}
                aria-controls={menuId}
                onClick={() => setMenuOpen((value) => !value)}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line bg-canvas px-2.5 text-sm font-medium text-fg hover:bg-canvas-subtle md:hidden"
              >
                {menuOpen ? <XIcon size={16} /> : <MenuIcon size={16} />}
                <span className="sr-only sm:not-sr-only">{section?.label ?? 'Menu'}</span>
                <span className="sm:hidden">Menu</span>
              </button>
            </>
          ) : (
            <span className="flex-1 py-4 text-sm font-semibold text-fg lg:hidden">PaperAtlas</span>
          )}
        </div>

        {menuOpen && projectId && (
          <div ref={menuRef} id={menuId} className="border-t border-line-muted bg-canvas shadow-lg md:hidden">
            <nav aria-label="Main" className="mx-auto flex max-w-7xl flex-col gap-0.5 px-2 py-2 sm:px-4">
              {NAV.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => navClass(isActive, true)}>
                  <span className="flex-1">{item.label}</span>
                  {counter(item.to)}
                </NavLink>
              ))}
              {multipleProjects && (
                <NavLink to="/" end className={({ isActive }) => navClass(isActive, true)}>
                  All projects
                </NavLink>
              )}
            </nav>
          </div>
        )}
      </header>
      <ServicesBanner />
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto max-w-7xl px-4 py-6 outline-none sm:px-6"
        style={{ paddingBottom: 'calc(2rem + var(--action-bar-h))' }}
      >
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  )
}
