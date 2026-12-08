import { describe, expect, it } from 'vitest'
import type { SceneItem } from '../api/types'
import { barPercents, flowSequence, linkTerms, numberLine, timelineLanes } from './visuals'

const glossary = [
  { term: 'KV', full_form: 'Key-Value', meaning: 'Cached attention keys and values.' },
  { term: 'KV cache', full_form: 'Key-Value cache', meaning: 'Memory of earlier tokens.' },
  { term: 'LLM', full_form: 'Large Language Model', meaning: 'Predicts the next token.' },
  { term: 'IT', full_form: 'Information Technology', meaning: 'Computers.' },
  { term: 'token', full_form: 'token', meaning: 'A word piece.' },
]
const item = (label: string, value: number | null, group: string | null = null): SceneItem => ({ label, value, group, highlight: false, note: null })

describe('linkTerms', () => {
  it('marks whole-word terms, longest first, plurals included', () => {
    const parts = linkTerms('LLMs reuse the KV cache; KV-heavy is not a match, nor is KVS.', glossary)
    expect(parts.filter((part) => part.term).map((part) => [part.text, part.term!.term])).toEqual([
      ['LLMs', 'LLM'],
      ['KV cache', 'KV cache'],
    ])
    expect(parts.map((part) => part.text).join('')).toBe('LLMs reuse the KV cache; KV-heavy is not a match, nor is KVS.')
  })

  it('matches abbreviations case-sensitively and ordinary terms in any case', () => {
    const marked = linkTerms('Is it IT? Tokens and token.', glossary).filter((part) => part.term).map((part) => part.text)
    expect(marked).toEqual(['IT', 'Tokens', 'token'])
  })
})

describe('scene scales', () => {
  it('sizes bars and timeline segments against the largest value / longest lane', () => {
    expect(barPercents([item('a', 50), item('b', 100), item('c', null)])).toEqual([50, 100, 0])
    const lanes = timelineLanes([item('t1', 1, 'standard'), item('t2', 1, 'standard'), item('t3', 1, 'standard'), item('t4', 1, 'standard'), item('draft', 1, 'fast'), item('check', 1, 'fast')])
    expect(lanes.map((lane) => [lane.lane, lane.total])).toEqual([
      ['standard', 4],
      ['fast', 2],
    ])
    expect(lanes[1].segments.map((segment) => segment.percent)).toEqual([25, 25])
  })

  it('places number-line points inside the axis, even for a single value', () => {
    expect(numberLine([item('base', 10), item('new', 20)]).positions).toEqual([5, 95])
    expect(numberLine([item('only', 3)]).positions).toEqual([50])
  })
})

describe('flowSequence', () => {
  it('orders nodes along forward edges and sets loops and branches aside', () => {
    const node = (id: string) => ({ id, label: id.toUpperCase(), kind: 'step', highlight: false })
    const { steps, extras } = flowSequence({
      nodes: [node('out'), node('in'), node('llm'), node('alt')],
      edges: [
        { from: 'in', to: 'llm', label: 'prompt', style: 'normal' },
        { from: 'llm', to: 'out', label: null, style: 'normal' },
        { from: 'out', to: 'llm', label: 'append', style: 'loop' },
        { from: 'in', to: 'alt', label: null, style: 'skip' },
      ],
    })
    expect(steps.map((step) => [step.node.id, step.incoming])).toEqual([
      ['in', null],
      ['llm', 'prompt'],
      ['out', null],
      ['alt', null],
    ])
    expect(extras.map((edge) => [edge.from.id, edge.to.id, edge.style])).toEqual([
      ['out', 'llm', 'loop'],
      ['in', 'alt', 'skip'],
    ])
  })
})
