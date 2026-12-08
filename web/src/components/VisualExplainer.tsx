import { useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useClaimVisualsJobs, useVisualizeClaim } from '../api/queries'
import type { ClaimVisuals, GlossaryEntry, SceneItem, SceneVisual } from '../api/types'
import {
  barPercents,
  formatSceneValue,
  groupItems,
  ITEM_REVEAL_MS,
  linkTerms,
  numberLine,
  sceneDuration,
  timelineLanes,
} from '../lib/visuals'
import { ErrorOutput } from './JobStatus'
import { SystemsPoster } from './SystemsPoster'
import { ArrowRightIcon, BookIcon, FlowIcon, LightbulbIcon, PlayIcon, RefreshIcon, SparkIcon } from './Icons'
import { Term } from './Tooltip'
import { Button, cx, InlineError, RelativeTime, TabPanel, Tabs } from './ui'

type View = 'systems' | 'intuition' | 'glossary'

// ---- terms -------------------------------------------------------------------------------------

/** Text with every glossary term marked: dotted underline, full form + meaning on hover/focus. */
function Terms({ text, glossary }: { text: string; glossary: GlossaryEntry[] }) {
  return (
    <>
      {linkTerms(text, glossary).map((part, index) =>
        part.term ? (
          <Term
            key={index}
            term={part.term.full_form && part.term.full_form.toLowerCase() !== part.term.term.toLowerCase() ? `${part.term.term} · ${part.term.full_form}` : part.term.term}
            definition={part.term.meaning}
          >
            {part.text}
          </Term>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  )
}

function GlossaryList({ glossary }: { glossary: GlossaryEntry[] }) {
  if (!glossary.length) return <p className="text-sm text-muted">No abbreviations or special terms used.</p>
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {glossary.map((entry) => (
        <div key={entry.term} className="min-w-0">
          <dt className="font-semibold text-fg">
            {entry.term}
            {entry.full_form && entry.full_form.toLowerCase() !== entry.term.toLowerCase() && (
              <span className="font-normal text-muted"> · {entry.full_form}</span>
            )}
          </dt>
          <dd className="m-0 text-muted">{entry.meaning}</dd>
        </div>
      ))}
    </dl>
  )
}

// ---- systems view (infographic) ------------------------------------------------------------------

/** The idea as a system-design poster (SystemsPoster), with every glossary term marked. */
export function SystemsView({ visuals }: { visuals: ClaimVisuals }) {
  return <SystemsPoster visuals={visuals} t={(text) => <Terms text={text} glossary={visuals.glossary} />} />
}

// ---- intuition view (animated scenes) --------------------------------------------------------------

function usePrefersReducedMotion() {
  const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
  const [reduced, setReduced] = useState(!!query?.matches)
  useEffect(() => {
    if (!query) return
    const onChange = () => setReduced(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [query])
  return reduced
}

const appear = (shown: boolean) => cx('transition-all duration-500 ease-out motion-reduce:transition-none', shown ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0')
// 3Blue1Brown-like stage: dark canvas, blue ink, yellow for what to look at.
const itemTone = (item: SceneItem) => (item.highlight ? 'border-[#FFD166] bg-[#FFD166]/15 text-[#FFE29A]' : 'border-[#58C4DD] bg-[#58C4DD]/10 text-[#BFE9F5]')

function GroupLabel({ children }: { children: ReactNode }) {
  return <div className="mb-1 text-xs font-semibold text-slate-400">{children}</div>
}

function PipelineScene({ visual, shown }: { visual: SceneVisual; shown: number }) {
  let index = 0
  return (
    <div className="space-y-3">
      {groupItems(visual.items).map(({ group, items }) => (
        <div key={group ?? '_'}>
          {group && <GroupLabel>{group}</GroupLabel>}
          <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
            {items.map((item, i) => {
              const visible = index++ < shown
              return (
                <li key={i} className={cx('flex items-center gap-1.5', appear(visible))}>
                  {i > 0 && <ArrowRightIcon size={14} className="text-slate-400" />}
                  <span className={cx('rounded-md border px-2.5 py-1.5 text-sm', itemTone(item))}>
                    {item.label}
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
      ))}
    </div>
  )
}

function BarsScene({ visual, shown }: { visual: SceneVisual; shown: number }) {
  const percents = barPercents(visual.items)
  return (
    <ul className="m-0 list-none space-y-2 p-0">
      {visual.items.map((item, index) => (
        <li key={index} className="grid grid-cols-[minmax(5rem,30%)_1fr] items-center gap-2 text-sm">
          <span className="truncate text-slate-200">{item.label}</span>
          <span className="flex items-center gap-2">
            <span className="h-5 flex-1 rounded-sm bg-white/5">
              <span
                className={cx('block h-full rounded-sm transition-[width] duration-700 ease-out motion-reduce:transition-none', item.highlight ? 'bg-[#FFD166]' : 'bg-[#58C4DD]')}
                style={{ width: `${index < shown ? Math.max(percents[index], 1) : 0}%` }}
              />
            </span>
            <span className={cx('w-16 shrink-0 text-right text-xs text-slate-300 tabular-nums', appear(index < shown))}>{formatSceneValue(item.value, visual.unit)}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

function TimelineScene({ visual, shown }: { visual: SceneVisual; shown: number }) {
  let index = 0
  return (
    <div className="space-y-3">
      {timelineLanes(visual.items).map(({ lane, total, segments }) => (
        <div key={lane ?? '_'}>
          <GroupLabel>
            {lane ?? 'Timeline'} <span className="font-normal tabular-nums">· {formatSceneValue(total, visual.unit)}</span>
          </GroupLabel>
          <div className="flex h-8 w-full gap-0.5">
            {segments.map(({ item, percent }, i) => {
              const visible = index++ < shown
              return (
                <span
                  key={i}
                  className={cx(
                    'flex min-w-0 items-center justify-center overflow-hidden rounded-sm border px-1 text-xs whitespace-nowrap transition-[max-width,opacity] duration-500 ease-out motion-reduce:transition-none',
                    itemTone(item),
                    visible ? 'opacity-100' : 'opacity-0',
                  )}
                  style={{ width: `${percent}%`, maxWidth: visible ? `${percent}%` : 0 }}
                >
                  <span className="truncate">{item.label}</span>
                </span>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

function GridScene({ visual, shown }: { visual: SceneVisual; shown: number }) {
  let index = 0
  return (
    <div className="space-y-1 overflow-x-auto">
      {groupItems(visual.items).map(({ group, items }) => (
        <div key={group ?? '_'} className="flex items-center gap-1">
          {group && <span className="w-20 shrink-0 truncate text-xs text-slate-400">{group}</span>}
          {items.map((item, i) => {
            const visible = index++ < shown
            return (
              <span
                key={i}
                className={cx(
                  'relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-sm border text-xs',
                  item.highlight ? 'border-[#FFD166] ring-2 ring-[#FFD166]/40' : 'border-[#58C4DD]/40',
                  appear(visible),
                )}
              >
                <span className="absolute inset-0 bg-[#58C4DD]" style={{ opacity: (item.value ?? 0.15) * 0.55 }} />
                <span className="relative truncate px-0.5 text-white">{item.label}</span>
              </span>
            )
          })}
        </div>
      ))}
    </div>
  )
}

const ROLE_BORDER = ['border-solid', 'border-dashed', 'border-dotted', 'border-double']

function TokensScene({ visual, shown }: { visual: SceneVisual; shown: number }) {
  const roles = [...new Set(visual.items.map((item) => item.group).filter((g): g is string => !!g))]
  return (
    <div className="space-y-2">
      <ol className="m-0 flex list-none flex-wrap gap-1 p-0">
        {visual.items.map((item, index) => (
          <li
            key={index}
            className={cx('rounded-sm border-2 px-1.5 py-0.5 font-mono text-sm', itemTone(item), ROLE_BORDER[Math.max(0, roles.indexOf(item.group ?? '')) % 4], appear(index < shown))}
          >
            {item.label}
          </li>
        ))}
      </ol>
      {roles.length > 1 && (
        <ul className="m-0 flex list-none flex-wrap gap-3 p-0 text-xs text-slate-400">
          {roles.map((role, i) => (
            <li key={role} className="flex items-center gap-1">
              <span className={cx('inline-block h-3 w-4 rounded-sm border-2 border-slate-300', ROLE_BORDER[i % 4])} /> {role}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function NumberLineScene({ visual, shown }: { visual: SceneVisual; shown: number }) {
  const { min, max, positions } = numberLine(visual.items)
  return (
    <div className="px-2 pt-10 pb-6">
      <div className="relative h-0.5 bg-white/50">
        {visual.items.map((item, index) =>
          positions[index] === null ? null : (
            <span
              key={index}
              className={cx('absolute top-1/2 -translate-x-1/2 -translate-y-1/2 transition-[left,opacity] duration-700 ease-out motion-reduce:transition-none', index < shown ? 'opacity-100' : 'opacity-0')}
              style={{ left: `${index < shown ? positions[index] : 0}%` }}
            >
              <span className={cx('block size-3 rounded-full border-2', item.highlight ? 'border-[#FFD166] bg-[#FFD166]' : 'border-[#58C4DD] bg-[#0b0d12]')} />
              <span
                className={cx('absolute left-1/2 -translate-x-1/2 text-center text-xs whitespace-nowrap', index % 2 ? 'top-4' : 'bottom-4', item.highlight ? 'font-semibold text-[#FFE29A]' : 'text-[#BFE9F5]')}
              >
                {item.label}
                {item.value !== null && <span className="block text-xs text-slate-400 tabular-nums">{formatSceneValue(item.value, visual.unit)}</span>}
              </span>
            </span>
          ),
        )}
      </div>
      <div className="mt-1 flex justify-between text-xs text-slate-400 tabular-nums">
        <span>{formatSceneValue(min, visual.unit)}</span>
        <span>{formatSceneValue(max, visual.unit)}</span>
      </div>
    </div>
  )
}

const SCENES: Record<string, (props: { visual: SceneVisual; shown: number }) => ReactNode> = {
  pipeline: PipelineScene,
  bars: BarsScene,
  timeline: TimelineScene,
  grid: GridScene,
  tokens: TokensScene,
  number_line: NumberLineScene,
}

/**
 * The idea told as a sequence of small animated scenes: a question, then one new idea per scene (its picture
 * builds up item by item while the narration explains it, then the "aha"), then how it all fits together.
 */
export function IntuitionPlayer({ visuals }: { visuals: ClaimVisuals }) {
  const { intuition, glossary } = visuals
  const scenes = intuition.scenes
  const reduced = usePrefersReducedMotion()
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [shown, setShown] = useState(0)
  const scene = scenes[index]
  const total = scene?.visual.items.length ?? 0
  const atEnd = index === scenes.length - 1
  const stageRef = useRef<HTMLDivElement>(null)

  // Build the picture up one item at a time each time a scene is shown.
  useEffect(() => {
    if (reduced) {
      setShown(total)
      return
    }
    setShown(0)
    let count = 0
    const timer = window.setInterval(() => {
      count += 1
      setShown(count)
      if (count >= total) window.clearInterval(timer)
    }, ITEM_REVEAL_MS)
    return () => window.clearInterval(timer)
  }, [index, total, reduced])

  // While playing, move on once the scene has been built and read.
  useEffect(() => {
    if (!playing || !scene) return
    const timer = window.setTimeout(() => (atEnd ? setPlaying(false) : setIndex((i) => i + 1)), sceneDuration(scene.visual, scene.narration))
    return () => window.clearTimeout(timer)
  }, [playing, scene, atEnd])

  if (!scene) return <p className="text-sm text-muted">No scenes were drawn for this claim.</p>
  const go = (next: number) => {
    setIndex(Math.min(scenes.length - 1, Math.max(0, next)))
  }
  const Scene = SCENES[scene.visual.type] ?? PipelineScene
  const built = shown >= total

  return (
    <div className="space-y-4">
      {intuition.question && (
        <p className="m-0 text-base text-fg">
          <span className="font-semibold">The question: </span>
          <em>
            <Terms text={intuition.question} glossary={glossary} />
          </em>
        </p>
      )}
      <div
        ref={stageRef}
        role="group"
        aria-roledescription="slideshow"
        aria-label={`Scene ${index + 1} of ${scenes.length}: ${scene.title}`}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') go(index + 1)
          else if (event.key === 'ArrowLeft') go(index - 1)
          else if (event.key === ' ') setPlaying((p) => !p)
          else return
          event.preventDefault()
        }}
        className="overflow-hidden rounded-xl border border-slate-800 bg-[#0b0d12] text-slate-100 shadow-lg focus-visible:outline-offset-2"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pt-4">
          <h4 className="m-0 font-serif text-lg font-normal text-white">
            <span className="mr-2 font-sans text-xs text-slate-500 tabular-nums">
              {index + 1}/{scenes.length}
            </span>
            <Terms text={scene.title} glossary={glossary} />
          </h4>
          <span className="text-xs text-slate-500">← → to step · space to play</span>
        </div>
        <div className="min-h-44 px-5 py-5" key={index}>
          <Scene visual={scene.visual} shown={shown} />
          {scene.visual.caption && <p className="mt-4 mb-0 text-xs text-slate-500 italic">{scene.visual.caption}</p>}
        </div>
        <div className="space-y-2 border-t border-white/10 bg-black/40 px-5 py-3" aria-live="polite">
          <p className="m-0 text-sm leading-relaxed text-slate-200">
            <Terms text={scene.narration} glossary={glossary} />
          </p>
          {scene.aha && (
            <p className={cx('m-0 flex items-start gap-1.5 text-sm font-semibold text-[#FFD166]', appear(built))}>
              <LightbulbIcon size={14} className="mt-0.5 shrink-0" />
              <span>
                <Terms text={scene.aha} glossary={glossary} />
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous scene">
          ← Prev
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={playing ? <span aria-hidden="true" className="text-xs leading-none">❚❚</span> : <PlayIcon size={14} />}
          onClick={() => {
            if (!playing && atEnd) setIndex(0)
            setPlaying(!playing)
          }}
        >
          {playing ? 'Pause' : atEnd && index > 0 ? 'Replay' : 'Play'}
        </Button>
        <Button size="sm" onClick={() => go(index + 1)} disabled={atEnd} aria-label="Next scene">
          Next →
        </Button>
        <ol className="m-0 ml-auto flex list-none p-0" aria-label="Scenes">
          {scenes.map((s, i) => (
            <li key={i}>
              <button
                type="button"
                onClick={() => go(i)}
                aria-label={`Scene ${i + 1}: ${s.title}`}
                aria-current={i === index ? 'step' : undefined}
                className="flex h-6 min-w-6 items-center justify-center rounded-full px-1"
              >
                <span
                  aria-hidden="true"
                  className={cx('block h-2.5 rounded-full transition-all', i === index ? 'w-6 bg-[#58C4DD]' : i < index ? 'w-2.5 bg-[#58C4DD]/50' : 'w-2.5 bg-line')}
                />
              </button>
            </li>
          ))}
        </ol>
      </div>

      {atEnd && built && intuition.summary && (
        <section className={cx('rounded-lg border-l-4 border-[#FFD166] bg-[#0b0d12] p-3 text-slate-100', appear(true))}>
          <h4 className="m-0 text-xs font-semibold tracking-wide text-[#FFD166] uppercase">Putting it together</h4>
          <p className="mt-1 mb-0 text-sm text-slate-100">
            <Terms text={intuition.summary} glossary={glossary} />
          </p>
        </section>
      )}
    </div>
  )
}

// ---- container: tabs, generation job --------------------------------------------------------------

function Surrounding({ visuals }: { visuals: ClaimVisuals }) {
  if (!visuals.surrounding.length) return null
  return (
    <section className="border-t border-line-muted pt-3">
      <h4 className="mb-1.5 text-xs font-semibold text-muted">How it fits with the paper’s other claims</h4>
      <ul className="m-0 list-none space-y-1 p-0 text-sm">
        {visuals.surrounding.map((entry) => (
          <li key={entry.claim_id}>
            <Link to={`/research/claims/${entry.claim_id}`}>Claim #{entry.claim_id}</Link>
            <span className="text-fg"> · <Terms text={entry.how_it_connects} glossary={visuals.glossary} /></span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Queue / watch the `visuals` job for one claim; refreshes the claim when a run finishes. */
function useVisualsJob(claimId: number) {
  const jobs = useClaimVisualsJobs(claimId)
  const visualize = useVisualizeClaim()
  const client = useQueryClient()
  const latest = jobs.data?.[0]
  const active = latest?.status === 'queued' || latest?.status === 'running'
  const previous = useRef(latest?.status)
  useEffect(() => {
    if (previous.current && previous.current !== latest?.status && latest?.status === 'done') client.invalidateQueries({ queryKey: ['claim', claimId] })
    previous.current = latest?.status
  }, [latest?.status, claimId, client])
  return { latest, active, visualize }
}

/**
 * Visual explanation of one claim, in two tabs: a systems-design infographic and a step-by-step animated
 * intuition, plus the glossary of every abbreviation used. Generated by the background `visuals` job.
 */
export function VisualExplainer({ claimId, visuals }: { claimId: number; visuals: ClaimVisuals | null | undefined }) {
  const [view, setView] = useState<View>('systems')
  const { latest, active, visualize } = useVisualsJob(claimId)
  const draw = () => visualize.mutate(claimId)
  const tabsId = `visuals-${claimId}`

  if (!visuals?.systems)
    return (
      <div className="space-y-2 text-sm">
        <p className="m-0 text-muted">
          Two pictures of this claim for engineers new to ML: a <strong className="text-fg">systems view</strong> (boxes, arrows and a before/after, like a
          system-design explainer) and a <strong className="text-fg">step-by-step intuition</strong> (small animated scenes that build the idea up). Every
          abbreviation is spelled out.
        </p>
        {active ? (
          <p className="m-0 flex items-center gap-2 text-fg">
            <span className="size-2 animate-pulse-dot rounded-full bg-info-emphasis" aria-hidden="true" />
            {latest?.status === 'running' ? 'Drawing the visuals…' : 'Queued — a worker draws them when one is free.'}
            <span className="text-xs text-muted">
              (job #{latest?.id}, queued <RelativeTime iso={latest?.created_at ?? null} />)
            </span>
          </p>
        ) : (
          <>
            {latest?.status === 'failed' && <p className="m-0 text-negative-fg">The last attempt failed.</p>}
            {latest?.status === 'done' && <p className="m-0 text-muted">The last run couldn’t draw this claim (see the worker log); try again.</p>}
            <Button size="sm" variant="invisible" icon={<SparkIcon size={14} />} onClick={draw} loading={visualize.isPending} className="px-1.5">
              {latest ? 'Try again' : 'Draw visual explanation'}
            </Button>
            {latest?.error && <ErrorOutput error={latest.error} />}
          </>
        )}
        <InlineError error={visualize.error} />
      </div>
    )

  return (
    <div className="space-y-4">
      <Tabs
        id={tabsId}
        label="Visual explanation"
        value={view}
        onChange={setView}
        tabs={[
          { value: 'systems', label: <span className="inline-flex items-center gap-1.5"><FlowIcon size={14} /> Systems view</span> },
          { value: 'intuition', label: <span className="inline-flex items-center gap-1.5"><PlayIcon size={14} /> Build intuition</span> },
          { value: 'glossary', label: <span className="inline-flex items-center gap-1.5"><BookIcon size={14} /> Terms</span>, count: visuals.glossary.length },
        ]}
      />
      <TabPanel tabsId={tabsId} value={view}>
        {view === 'systems' && <SystemsView visuals={visuals} />}
        {view === 'intuition' && <IntuitionPlayer visuals={visuals} />}
        {view === 'glossary' && <GlossaryList glossary={visuals.glossary} />}
      </TabPanel>
      <Surrounding visuals={visuals} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span>
          Original illustrations generated from the paper{visuals.model ? ` by ${visuals.model}` : ''}
          {visuals.generated_at && (
            <>
              {' '}
              · <RelativeTime iso={visuals.generated_at} />
            </>
          )}
          . Dotted terms open their full form and meaning.
        </span>
        <Button size="sm" variant="invisible" icon={<RefreshIcon size={12} />} onClick={draw} loading={visualize.isPending || active} className="px-1.5">
          {active ? 'Redrawing…' : 'Redraw'}
        </Button>
      </div>
    </div>
  )
}
