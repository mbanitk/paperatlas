import { lazy } from 'react'
import { matchPath } from 'react-router'
import { useExperiment, useProjects } from './api/queries'
import Layout from './components/Layout'
import { LiveEventsProvider } from './components/LiveEvents'
import { EmptyState, Loading } from './components/ui'
import { Link, Navigate, Outlet, Route, Routes, scopePath, useLocation, useProjectId } from './lib/router'
import NotFound from './pages/NotFound'
import ResearchLayout from './pages/research/ResearchLayout'

// Route-level code splitting keeps the first load small; Layout / ResearchLayout wrap <Outlet> in <Suspense>.
const Projects = lazy(() => import('./pages/Projects'))
const ProjectSettings = lazy(() => import('./pages/Projects').then((module) => ({ default: module.ProjectSettings })))
const Recommendations = lazy(() => import('./pages/Recommendations'))
const Experiments = lazy(() => import('./pages/Experiments'))
const ExperimentDetail = lazy(() => import('./pages/ExperimentDetail'))
const Topics = lazy(() => import('./pages/research/Topics'))
const TopicDetail = lazy(() => import('./pages/research/TopicDetail'))
const Papers = lazy(() => import('./pages/research/Papers'))
const PaperDetailPage = lazy(() => import('./pages/research/PaperDetail'))
const Claims = lazy(() => import('./pages/research/Claims'))
const ClaimDetailPage = lazy(() => import('./pages/research/ClaimDetail'))
// Dev-only UX lab with every shared primitive (used by `npm run ux:check`); dropped from production builds.
const UxLab = import.meta.env.DEV ? lazy(() => import('../dev/UxLab')) : null

/** `/p/:projectId/…`: renders the workspace once the project is known to exist. */
function ProjectWorkspace() {
  const projectId = useProjectId()
  const projects = useProjects()
  if (projects.isLoading) return <Loading label="Loading project…" />
  if (projects.data && !projects.data.some((project) => project.id === projectId)) {
    return (
      <EmptyState title="Project not found" action={<Link to="/">Go to workspace</Link>}>
        There’s no project #{String(projectId ?? '')}. It may have been removed.
      </EmptyState>
    )
  }
  return <Outlet />
}

/** Pre-workspace links (`/experiments/12`, `/recommendations?project=2`, …) open the matching project's workspace. */
function LegacyRedirect() {
  const location = useLocation()
  const projects = useProjects()
  const experimentId = Number(matchPath('/experiments/:id', location.pathname)?.params.id) || 0
  const experiment = useExperiment(experimentId)
  if (projects.isLoading || (experimentId && experiment.isLoading)) return <Loading />
  const projectId =
    Number(new URLSearchParams(location.search).get('project')) ||
    experiment.data?.project_id ||
    projects.data?.[0]?.id
  if (!projectId) return <Navigate to="/" replace />
  return <Navigate to={scopePath(`${location.pathname}${location.search}${location.hash}`, projectId)} replace />
}

export default function App() {
  return (
    <LiveEventsProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Projects />} />
          <Route path="p/:projectId" element={<ProjectWorkspace />}>
            <Route index element={<Navigate to="recommendations" replace />} />
            <Route path="recommendations" element={<Recommendations />} />
            <Route path="experiments" element={<Experiments />} />
            <Route path="experiments/:id" element={<ExperimentDetail />} />
            <Route path="research" element={<ResearchLayout />}>
              <Route index element={<Navigate to="topics" replace />} />
              <Route path="topics" element={<Topics />} />
              <Route path="topics/:slug" element={<TopicDetail />} />
              <Route path="papers" element={<Papers />} />
              <Route path="papers/*" element={<PaperDetailPage />} />
              <Route path="claims" element={<Claims />} />
              <Route path="claims/:id" element={<ClaimDetailPage />} />
            </Route>
            <Route path="settings" element={<ProjectSettings />} />
          </Route>
          {['recommendations', 'experiments/*', 'research/*', 'settings'].map((path) => (
            <Route key={path} path={path} element={<LegacyRedirect />} />
          ))}
          <Route path="projects" element={<Navigate to="/" replace />} />
          <Route path="system" element={<Navigate to="/" replace />} />
          {UxLab && <Route path="__ux" element={<UxLab />} />}
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </LiveEventsProvider>
  )
}
