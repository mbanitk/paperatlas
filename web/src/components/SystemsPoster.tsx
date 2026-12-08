import type { ReactNode } from 'react'
import type { ClaimVisuals, DiagramNode, FlowDiagramData } from '../api/types'
import { flowSequence } from '../lib/visuals'
import { CheckIcon, GLYPHS, LightbulbIcon, XIcon, type GlyphName } from './Icons'
import { cx } from './ui'

/*
 * The systems view as a system-design poster (in the spirit of ByteByteGo): bold title, pastel colour-coded
 * boxes with icons, numbered dashed groups, before/after columns, a sticky-note analogy and a takeaway banner.
 * Unlike the rest of the console, colour here only tells node kinds and steps apart; it never means an outcome.
 */

const KIND: Record<string, { box: string; chip: string; glyph: GlyphName; name: string }> = {
  input: { box: 'border-sky-400 bg-sky-50', chip: 'bg-sky-500', glyph: 'input', name: 'input' },
  model: { box: 'border-violet-400 bg-violet-50', chip: 'bg-violet-500', glyph: 'cube', name: 'model' },
  step: { box: 'border-amber-400 bg-amber-50', chip: 'bg-amber-500', glyph: 'step', name: 'step' },
  decision: { box: 'border-orange-400 bg-orange-50', chip: 'bg-orange-500', glyph: 'decision', name: 'decision' },
  memory: { box: 'border-emerald-400 bg-emerald-50', chip: 'bg-emerald-600', glyph: 'database', name: 'memory / cache' },
  output: { box: 'border-rose-400 bg-rose-50', chip: 'bg-rose-500', glyph: 'output', name: 'output' },
  hardware: { box: 'border-slate-400 bg-slate-100', chip: 'bg-slate-600', glyph: 'chip', name: 'hardware' },
  data: { box: 'border-teal-400 bg-teal-50', chip: 'bg-teal-600', glyph: 'table', name: 'data' },
}

const GROUPS = [
  { frame: 'border-sky-300 bg-sky-50/50', badge: 'bg-sky-500', heading: 'text-sky-800' },
  { frame: 'border-violet-300 bg-violet-50/50', badge: 'bg-violet-500', heading: 'text-violet-800' },
  { frame: 'border-emerald-300 bg-emerald-50/50', badge: 'bg-emerald-600', heading: 'text-emerald-800' },
  { frame: 'border-amber-300 bg-amber-50/50', badge: 'bg-amber-500', heading: 'text-amber-800' },
]
const NUMBER_INK = ['text-sky-600', 'text-violet-600', 'text-emerald-600']

type T = (text: string) => ReactNode

function Glyph({ name, className }: { name: GlyphName; className?: string }) {
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {GLYPHS[name]}
    </svg>
  )
}

function NodeBox({ node, t }: { node: DiagramNode; t: T }) {
  const kind = KIND[node.kind] ?? KIND.step
  return (
    <div
      className={cx(
        'relative flex min-h-11 items-center gap-2 rounded-xl border-2 py-1.5 pr-3 pl-1.5 shadow-[3px_3px_0_rgba(15,23,42,0.12)]',
        kind.box,
        node.highlight && 'ring-2 ring-yellow-400 ring-offset-2',
      )}
    >
      <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-lg text-white', kind.chip)}>
        <Glyph name={kind.glyph} />
      </span>
      <span className="text-sm leading-tight font-semibold text-slate-800">{t(node.label)}</span>
      {node.highlight && (
        <span className="absolute -top-2.5 -right-2 rotate-6 rounded border border-yellow-500 bg-yellow-300 px-1 text-xs font-bold text-yellow-950 shadow-sm">
          NEW
        </span>
      )}
    </div>
  )
}

function Arrow({ label, t }: { label: string | null; t: T }) {
  return (
    <div className="flex flex-col items-center px-1" aria-hidden={!label}>
      {label && <span className="mb-0.5 max-w-24 text-center text-xs leading-tight font-semibold text-slate-600">{t(label)}</span>}
      <svg width="40" height="12" viewBox="0 0 40 12" className="text-slate-700" aria-hidden="true">
        <path d="M1 6h33" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <path d="M31 1.5L38 6l-7 4.5z" fill="currentColor" />
      </svg>
    </div>
  )
}

/** A diagram as a row of colour-coded boxes joined by arrows; loops and shortcuts drawn as notes below. */
export function PosterFlow({ diagram, t }: { diagram: FlowDiagramData; t: T }) {
  const { steps, extras } = flowSequence(diagram)
  const description = steps.map((step) => step.node.label).join(' → ')
  return (
    <figure className="m-0 space-y-2" aria-label={diagram.title ? `${diagram.title}: ${description}` : description}>
      <div className="flex flex-wrap items-center gap-y-4 py-1">
        {steps.map((step, index) => (
          // The arrow stays with the box it points to, so a wrapped line starts with "→ box", never ends with "→".
          <div key={step.node.id} className="flex items-center">
            {index > 0 && <Arrow label={step.incoming} t={t} />}
            <NodeBox node={step.node} t={t} />
          </div>
        ))}
      </div>
      {extras.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {extras.map((edge, index) => (
            <li key={index} className="inline-flex items-center gap-1.5 rounded-full border-2 border-dashed border-slate-400 bg-white px-2.5 py-0.5 text-xs text-slate-700">
              <span aria-hidden="true" className="text-sm font-bold">{edge.style === 'loop' ? '↻' : edge.style === 'skip' ? '⤳' : '→'}</span>
              <span>
                {edge.style === 'loop' ? 'Repeat: ' : edge.style === 'skip' ? 'Shortcut: ' : 'Also: '}
                <strong className="font-semibold">{t(edge.from.label)}</strong> {edge.style === 'loop' ? 'back to' : 'to'} <strong className="font-semibold">{t(edge.to.label)}</strong>
                {edge.label && <> · {t(edge.label)}</>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  )
}

function DownArrow() {
  return (
    <div className="flex justify-center py-1" aria-hidden="true">
      <svg width="20" height="22" viewBox="0 0 20 22" className="text-slate-400">
        <path d="M10 1v14" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        <path d="M3 13l7 8 7-8z" fill="currentColor" />
      </svg>
    </div>
  )
}

function Legend({ visuals }: { visuals: ClaimVisuals }) {
  const kinds = [...new Set(visuals.systems.panels.flatMap((panel) => panel.diagram?.nodes.map((node) => node.kind) ?? []))].filter((kind) => KIND[kind])
  if (!kinds.length) return null
  return (
    <ul className="m-0 flex list-none flex-wrap justify-center gap-x-3 gap-y-1 p-0 text-xs text-slate-600" aria-label="Box colours">
      {kinds.map((kind) => (
        <li key={kind} className="inline-flex items-center gap-1">
          <span className={cx('inline-block size-3 rounded-sm border-2', KIND[kind].box)} />
          {KIND[kind].name}
        </li>
      ))}
      <li className="inline-flex items-center gap-1">
        <span className="rounded border border-yellow-500 bg-yellow-300 px-1 text-xs font-bold text-yellow-950">NEW</span> added or changed by the technique
      </li>
    </ul>
  )
}

export function SystemsPoster({ visuals, t }: { visuals: ClaimVisuals; t: T }) {
  const { systems } = visuals
  return (
    <div className="space-y-5 rounded-2xl border border-slate-200 bg-white [background-image:radial-gradient(#e2e8f0_1px,transparent_1px)] [background-size:18px_18px] p-4 sm:p-6">
      <header className="space-y-2 text-center">
        <h3 className="m-0 text-2xl font-extrabold tracking-tight text-slate-900">
          <span className="bg-[linear-gradient(transparent_62%,#fde68a_62%)] px-1">{t(systems.title)}</span>
        </h3>
        {systems.tagline && <p className="mx-auto mt-0 mb-0 max-w-2xl text-sm text-slate-700">{t(systems.tagline)}</p>}
        {systems.numbers.length > 0 && (
          <ul className="m-0 flex list-none flex-wrap justify-center gap-3 p-0 pt-2">
            {systems.numbers.map((number, index) => (
              <li key={index} className="rounded-xl border-2 border-slate-800 bg-white px-3 py-1.5 shadow-[3px_3px_0_rgba(15,23,42,0.85)]">
                <span className={cx('text-2xl font-black tabular-nums', NUMBER_INK[index % NUMBER_INK.length])}>{number.value}</span>
                <span className="ml-2 text-xs font-semibold text-slate-700">{t(number.label)}</span>
              </li>
            ))}
          </ul>
        )}
      </header>

      {systems.panels.length > 0 && (
        <div>
          <ol className="m-0 list-none p-0">
            {systems.panels.map((panel, index) => {
              const group = GROUPS[index % GROUPS.length]
              return (
                <li key={index}>
                  {index > 0 && <DownArrow />}
                  <section className={cx('relative mt-4 space-y-2 rounded-2xl border-2 border-dashed p-4 pt-5', group.frame)}>
                    <span className={cx('absolute -top-4 left-4 flex size-8 items-center justify-center rounded-full border-2 border-white text-sm font-black text-white shadow', group.badge)} aria-hidden="true">
                      {index + 1}
                    </span>
                    <h4 className={cx('m-0 text-base font-bold', group.heading)}>
                      <span className="sr-only">Step {index + 1}: </span>
                      {t(panel.heading)}
                    </h4>
                    <p className="m-0 text-sm text-slate-700">{t(panel.body)}</p>
                    {panel.diagram && <PosterFlow diagram={panel.diagram} t={t} />}
                    {panel.callouts.length > 0 && (
                      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                        {panel.callouts.map((callout, i) => (
                          <li key={i} className="relative rounded-lg border-2 border-slate-800 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800">
                            <span aria-hidden="true" className="absolute -top-1.5 left-4 size-2.5 rotate-45 border-t-2 border-l-2 border-slate-800 bg-white" />
                            {t(callout)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </li>
              )
            })}
          </ol>
          <div className="mt-3">
            <Legend visuals={visuals} />
          </div>
        </div>
      )}

      {systems.comparison.rows.length > 0 && (
        <section aria-label="Standard approach compared with the technique" className="grid gap-3 md:grid-cols-2">
          {(
            [
              { label: systems.comparison.before_label, key: 'before', head: 'bg-rose-500', frame: 'border-rose-300', icon: <XIcon size={14} /> },
              { label: systems.comparison.after_label, key: 'after', head: 'bg-emerald-600', frame: 'border-emerald-300', icon: <CheckIcon size={14} /> },
            ] as const
          ).map((side) => (
            <div key={side.key} className={cx('overflow-hidden rounded-xl border-2 bg-white', side.frame)}>
              <h4 className={cx('m-0 flex items-center gap-2 px-3 py-2 text-sm font-bold text-white', side.head)}>
                {side.icon} {t(side.label)}
              </h4>
              <dl className="m-0 divide-y divide-slate-100">
                {systems.comparison.rows.map((row, index) => (
                  <div key={index} className="px-3 py-2">
                    <dt className="text-xs font-bold tracking-wide text-slate-500 uppercase">{t(row.aspect)}</dt>
                    <dd className="m-0 text-sm font-medium text-slate-800">{t(side.key === 'before' ? row.before : row.after)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </section>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        {systems.analogy.software_concept && (
          <section className="-rotate-[0.6deg] rounded-md border border-yellow-300 bg-yellow-100 p-4 shadow-[4px_4px_0_rgba(15,23,42,0.1)]">
            <h4 className="m-0 flex items-center gap-2 text-sm font-bold text-yellow-950">
              <LightbulbIcon size={16} />
              <span>Think of it like: {t(systems.analogy.software_concept)}</span>
            </h4>
            <p className="mt-1.5 mb-0 text-sm text-yellow-950">{t(systems.analogy.explanation)}</p>
          </section>
        )}
        {systems.takeaway && (
          <section className="flex flex-col justify-center rounded-xl bg-slate-900 p-4 shadow-[4px_4px_0_rgba(250,204,21,0.9)]">
            <h4 className="m-0 text-xs font-black tracking-widest text-yellow-300 uppercase">Key takeaway</h4>
            <p className="mt-1 mb-0 text-base font-semibold text-white">{t(systems.takeaway)}</p>
          </section>
        )}
      </div>
    </div>
  )
}
