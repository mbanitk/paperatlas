/**
 * Plain-language helpers for the Overview page (docs/ux-review.md §4.2): the answer line, honest outcome
 * counts, decision counts, "what's happening now" summaries of raw lab events, and plain failure reasons.
 * Unit-tested in overview.test.ts.
 */

import type { LabEvent } from '../api/types'
import { formatDuration, pluralize, sanitizeText } from './format'
import { adoptionSemantics, claimCheckSemantics, type SemanticTone } from './semantics'

// ---- outcomes (claim checks) ---------------------------------------------------------------------
// ---- counts and the answer line ----------------------------------------------------------------------

export interface AnswerPart {
  text: string
  /** Where the part links to. */
  to?: string
  /** The part that needs the reader (bold). */
  emphasis?: boolean
  tone?: SemanticTone
}

// ---- gate rows ------------------------------------------------------------------------------------------
/** "Running A/B test" → "running A/B test"; acronyms ("GPU") keep their case. */
export const lowerFirst = (text: string) => (text && !/^[A-Z]{2}/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text)

// ---- failures ---------------------------------------------------------------------------------------------

export interface PlainFailure {
  /** "Smoke test failed" */
  headline: string
  /** The one line that explains it: "ValueError: batch_limit=64 is infeasible…", "Timed out after 30 min". */
  reason: string | null
}

const FAILED_STEP: [RegExp, string][] = [
  [/\bsmoke/i, 'Smoke test failed'],
  [/\bbuild|\bcompil|\bimplement/i, 'Build failed'],
  [/\btun(e|ing)\b/i, 'Tuning failed'],
  [/\bjudg/i, 'Judging failed'],
  [/\bplan|\bspec\b/i, 'Planning failed'],
  [/\bbench|\brun\b|\beval/i, 'A/B test failed'],
]

const EXCEPTION_LINE = /^([A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Failure|Timeout))\b:?\s*(.*)$/

/**
 * A raw error (often a whole traceback) → a headline and the one line that explains it. The raw text stays
 * available behind a "Show error output" disclosure; this is what people read first.
 */
export function plainFailure(error: string | null | undefined): PlainFailure {
  const text = (error ?? '').trim()
  if (!text) return { headline: 'Failed', reason: null }
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const first = lines[0] ?? ''
  const headline = FAILED_STEP.find(([pattern]) => pattern.test(first))?.[1] ?? 'Failed'

  const timeout = text.match(/\[timeout after (\d+(?:\.\d+)?)\s*s\]/i)
  if (timeout) return { headline, reason: `Timed out after ${timeLabel(Number(timeout[1]))}` }

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = lines[index].match(EXCEPTION_LINE)
    if (match && !/^Traceback\b/.test(lines[index])) {
      const name = match[1].split('.').pop() as string
      return { headline, reason: clip(cleanMessage(match[2] ? `${name}: ${match[2]}` : name)) }
    }
  }
  const message = first.replace(/^[a-z_]+:\s+/i, '').replace(/:$/, '')
  return { headline, reason: message ? clip(cleanMessage(message)) : null }
}

function cleanMessage(message: string): string {
  return sanitizeText(message.replace(/b'\{"error":\s*"([^"]+)"\}'/g, '“$1”').replace(/b'([^']*)'/g, '$1'))
}

function timeLabel(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0 && seconds < 3600) return `${seconds / 60} min`
  return formatDuration(seconds)
}

const clip = (text: string, max = 160) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)

// ---- what's happening now -------------------------------------------------------------------------------

const BENCH_ROUND = /^\[bench\] round (\d+) (baseline|variant)\b/i
const PHASE_START = /^(Claim check|Adoption check|Smoke A\/B|Tuning \((\d+)\/(\d+)[^)]*\)):\s*(\d+) rounds? per arm(?:,\s*workload\s+(.+))?/i

/**
 * One plain sentence for a raw lab event (bench lines, coding-agent output, tracebacks). The raw message stays
 * available to experts behind a disclosure.
 */
export function summarizeEvent(event: Pick<LabEvent, 'message' | 'stage' | 'level'>): string {
  const message = (event.message ?? '').trim()
  const firstLine = message.split('\n')[0]?.trim() ?? ''
  let match: RegExpMatchArray | null

  if (event.level === 'error' || /^\w+ failed:/i.test(firstLine)) {
    const failure = plainFailure(message.replace(/^\w+ failed:\s*/i, `${event.stage}: `))
    return failure.reason ? `${failure.headline}: ${failure.reason}` : failure.headline
  }
  if ((match = firstLine.match(BENCH_ROUND))) {
    const phase = event.stage === 'tune' ? 'Tuning run' : event.stage === 'smoke' ? 'Smoke test' : 'A/B test'
    return `${phase}: measured round ${Number(match[1]) + 1} (${match[2].toLowerCase()} arm)`
  }
  if ((match = firstLine.match(/^\[bench\] started server for arm (\w+)/i))) return `Starting the ${match[1].toLowerCase()} server`
  if ((match = firstLine.match(/^\[bench\] quality (\w+)/i))) return `Checking output quality (${match[1].toLowerCase()} arm)`
  if ((match = firstLine.match(PHASE_START))) {
    const rounds = pluralize(Number(match[4]), 'round')
    const workload = match[5] ? (/paper/i.test(match[5]) ? ' on the paper’s workload' : ` on ${match[5].trim()}`) : ''
    if (/^Claim check/i.test(match[1])) return `Claim check started: ${rounds} per arm${workload}`
    if (/^Adoption check/i.test(match[1])) return `Adoption check started: ${rounds} per arm${workload}`
    if (/^Smoke/i.test(match[1])) return `Smoke test on the small model: ${rounds} per arm`
    return `Tuning: trying setting ${match[2]} of ${match[3]}`
  }
  if ((match = firstLine.match(/^Config (\d+)\/(\d+)\b/i))) return `Tuning: setting ${match[1]} of ${match[2]} measured`
  if (/^Tuned:/i.test(firstLine)) return 'Tuning finished: best settings chosen'
  if ((match = firstLine.match(/^copilot is implementing .*?\(attempt (\d+)\/(\d+)\)/i))) return `Coding agent is implementing the change (attempt ${match[1]} of ${match[2]})`
  if ((match = firstLine.match(/^copilot:\s*still running \((\d+)s elapsed\)/i))) return `Coding agent at work (${formatDuration(Number(match[1]))} so far)`
  if (/^copilot:/i.test(firstLine)) return 'Coding agent at work'
  if (/^Worktree ready/i.test(firstLine)) return 'Working copy ready on a new branch'
  if ((match = firstLine.match(/^Verdict:\s*(\w+)/i))) {
    const adoption = firstLine.match(/Adoption:\s*(\w+)/i)
    const parts = [`Result: ${lowerFirst(claimCheckSemantics(match[1]).label)}`]
    if (adoption) parts.push(`on your default workload: ${lowerFirst(adoptionSemantics(adoption[1]).label)}`)
    return `${parts.join('; ')}. Waiting for your decision`
  }
  if (/^Spec ready/i.test(firstLine)) return 'Test plan ready: waiting for your approval'
  if (/^Spec approved/i.test(firstLine)) return 'Test plan approved'
  if (/^Gate 2: approve requested/i.test(firstLine)) return 'Approval received'
  if (/^Writing the experiment spec/i.test(firstLine)) return 'Writing the test plan'
  if (/^Experiment created/i.test(firstLine)) return 'Experiment created from a picked claim'
  return clip(sanitizeText(firstLine), 140)
}
