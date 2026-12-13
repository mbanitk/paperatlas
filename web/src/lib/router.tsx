/* eslint-disable react-refresh/only-export-components */
/**
 * Project-scoped drop-in for `react-router`.
 *
 * Every research workspace lives under `/p/:projectId/…`. Pages keep writing app paths such as
 * `/experiments/12` or `/research/claims?topic=x`; `Link`, `NavLink`, `Navigate` and `useNavigate` from this
 * module rewrite them to the current project's workspace. A `project=N` query parameter on such a path (and
 * `/projects?project=N`) targets that project's workspace instead.
 */
import { forwardRef } from 'react'
import * as RR from 'react-router'

export * from 'react-router'

const SCOPED = /^\/(recommendations|experiments|research|settings)(?=[/?#]|$)/

function parseProjectId(value: string | null | undefined) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

/** The project whose workspace the current route is in. */
export function useProjectId() {
  return parseProjectId(RR.useParams().projectId)
}

/** The workspace path of an app path for `projectId` (unchanged when it isn't a workspace path). */
export function scopePath(path: string, projectId?: number): string {
  const [base, hash = ''] = path.split(/(?=#)/)
  const [pathname, search = ''] = base.split('?')
  const params = new URLSearchParams(search)
  const target = parseProjectId(params.get('project'))
  if (pathname === '/projects') return target ? `/p/${target}/settings${hash}` : `/${hash}`
  if (!SCOPED.test(pathname)) return path
  const project = target ?? projectId
  if (!project) return path
  params.delete('project')
  const query = params.toString()
  return `/p/${project}${pathname}${query ? `?${query}` : ''}${hash}`
}

function scopeTo(to: RR.To, projectId?: number): RR.To {
  if (typeof to === 'string') return scopePath(to, projectId)
  if (!to.pathname) return to
  const scoped = scopePath(`${to.pathname}${to.search ?? ''}${to.hash ?? ''}`, projectId)
  return RR.parsePath(scoped)
}

export const Link = forwardRef<HTMLAnchorElement, RR.LinkProps>(function Link(props, ref) {
  return <RR.Link ref={ref} {...props} to={scopeTo(props.to, useProjectId())} />
})

export const NavLink = forwardRef<HTMLAnchorElement, RR.NavLinkProps>(function NavLink(props, ref) {
  return <RR.NavLink ref={ref} {...props} to={scopeTo(props.to, useProjectId())} />
})

export function Navigate(props: RR.NavigateProps) {
  return <RR.Navigate {...props} to={scopeTo(props.to, useProjectId())} />
}

export function useNavigate(): RR.NavigateFunction {
  const navigate = RR.useNavigate()
  const projectId = useProjectId()
  return ((to: RR.To | number, options?: RR.NavigateOptions) =>
    typeof to === 'number' ? navigate(to) : navigate(scopeTo(to, projectId), options)) as RR.NavigateFunction
}
