import type { DiagramEdge, DiagramNode, FlowDiagramData, GlossaryEntry, SceneItem, SceneVisual } from '../api/types'

/** A run of text, optionally an abbreviation/term with its glossary definition. */
export interface TermPart {
  text: string
  term?: GlossaryEntry
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Splits text into plain runs and glossary terms (whole words; plural "LLMs" matches "LLM"), so every
 * abbreviation can carry its full form and meaning inline. Longer terms win ("KV cache" over "KV").
 */
export function linkTerms(text: string, glossary: GlossaryEntry[] | undefined): TermPart[] {
  if (!text) return []
  const terms = (glossary ?? []).filter((entry) => entry.term.trim()).sort((a, b) => b.term.length - a.term.length)
  if (!terms.length) return [{ text }]
  const byKey = new Map(terms.map((entry) => [entry.term.toLowerCase(), entry]))
  const isAbbreviation = (term: string) => /[A-Z].*[A-Z]/.test(term)
  const pattern = new RegExp(`(?<![\\w-])(${terms.map((entry) => escape(entry.term)).join('|')})(s?)(?![\\w-])`, 'gi')
  const parts: TermPart[] = []
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const term = byKey.get(match[1].toLowerCase())
    // Abbreviations match case-sensitively (so "IT" isn't "it"); ordinary terms ignore case.
    if (!term || (isAbbreviation(term.term) && match[1] !== term.term) || match[2] === 'S') continue
    const start = match.index ?? 0
    if (start > last) parts.push({ text: text.slice(last, start) })
    parts.push({ text: match[0], term })
    last = start + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

/** Items grouped by `group` in first-seen order (ungrouped items share one unnamed group). */
export function groupItems(items: SceneItem[]): { group: string | null; items: SceneItem[] }[] {
  const groups = new Map<string | null, SceneItem[]>()
  for (const item of items) {
    const key = item.group ?? null
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return [...groups].map(([group, members]) => ({ group, items: members }))
}

/** Bar lengths in % of the largest value (missing values draw as empty bars). */
export function barPercents(items: SceneItem[]): number[] {
  const max = Math.max(0, ...items.map((item) => item.value ?? 0))
  return items.map((item) => (max > 0 && item.value ? (item.value / max) * 100 : 0))
}

/** Timeline lanes: each segment's width in % of the longest lane, so lane lengths compare honestly. */
export function timelineLanes(items: SceneItem[]): { lane: string | null; total: number; segments: { item: SceneItem; percent: number }[] }[] {
  const lanes = groupItems(items).map(({ group, items: members }) => ({
    lane: group,
    total: members.reduce((sum, item) => sum + Math.max(0, item.value ?? 1), 0),
    members,
  }))
  const longest = Math.max(0, ...lanes.map((lane) => lane.total))
  return lanes.map(({ lane, total, members }) => ({
    lane,
    total,
    segments: members.map((item) => ({ item, percent: longest > 0 ? (Math.max(0, item.value ?? 1) / longest) * 100 : 0 })),
  }))
}

/** Positions on a number line in % (5–95, so end labels stay inside), with the axis' end values. */
export function numberLine(items: SceneItem[]): { min: number; max: number; positions: (number | null)[] } {
  const values = items.map((item) => item.value).filter((value): value is number => typeof value === 'number')
  if (!values.length) return { min: 0, max: 0, positions: items.map(() => null) }
  let min = Math.min(...values)
  let max = Math.max(...values)
  if (min === max) {
    min -= 1
    max += 1
  }
  return { min, max, positions: items.map((item) => (typeof item.value === 'number' ? 5 + ((item.value - min) / (max - min)) * 90 : null)) }
}

const REVEAL_MS = 450
const READ_MS = 4500

/** How long one scene stays up while playing: items appear one by one, then time to read the narration. */
export function sceneDuration(visual: SceneVisual, narration: string): number {
  const words = narration.split(/\s+/).filter(Boolean).length
  return visual.items.length * REVEAL_MS + Math.max(READ_MS, words * 260)
}

export const ITEM_REVEAL_MS = REVEAL_MS

export function formatSceneValue(value: number | null, unit: string | null): string {
  if (value === null) return ''
  const rounded = Math.abs(value) >= 100 ? Math.round(value).toString() : Number(value.toPrecision(3)).toString()
  if (!unit) return rounded
  return unit === '%' || unit === '×' || unit === 'x' ? `${rounded}${unit}` : `${rounded} ${unit}`
}

/**
 * A diagram as one left-to-right sequence for poster-style rendering: nodes in flow order (forward edges,
 * ties in their listed order), the label of the arrow into each node, and the edges that don't fit the
 * sequence (feedback loops, shortcuts, branches) to draw separately.
 */
export function flowSequence(diagram: FlowDiagramData | null | undefined): {
  steps: { node: DiagramNode; incoming: string | null }[]
  extras: { from: DiagramNode; to: DiagramNode; label: string | null; style: string }[]
} {
  const nodes = diagram?.nodes ?? []
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const edges = (diagram?.edges ?? []).filter((edge) => byId.has(edge.from) && byId.has(edge.to))
  const forward = edges.filter((edge) => edge.style !== 'loop')
  const indegree = new Map(nodes.map((node) => [node.id, 0]))
  for (const edge of forward) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1)
  const order: DiagramNode[] = []
  const done = new Set<string>()
  while (order.length < nodes.length) {
    const next = nodes.find((node) => !done.has(node.id) && indegree.get(node.id) === 0) ?? nodes.find((node) => !done.has(node.id))!
    done.add(next.id)
    order.push(next)
    for (const edge of forward) if (edge.from === next.id) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) - 1)
  }
  const used = new Set<DiagramEdge>()
  const steps = order.map((node, index) => {
    const edge = index > 0 ? edges.find((e) => e.from === order[index - 1].id && e.to === node.id && e.style !== 'loop') : undefined
    if (edge) used.add(edge)
    return { node, incoming: edge?.label ?? null }
  })
  const extras = edges
    .filter((edge) => !used.has(edge))
    .map((edge) => ({ from: byId.get(edge.from)!, to: byId.get(edge.to)!, label: edge.label ?? null, style: edge.style ?? 'normal' }))
  return { steps, extras }
}
