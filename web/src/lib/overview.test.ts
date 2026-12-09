import { describe, expect, it } from 'vitest'
import {
  plainFailure,
  summarizeEvent,
} from './overview'

const TRACEBACK = `smoke: smoke benchmark failed (exit 1):
 recent call last):
  File "<frozen runpy>", line 198, in _run_module_as_main
  File "/x/techniques/latency_constrained_batching.py", line 150, in configuration
    raise ValueError(f"batch_limit={limit!r} is infeasible: offered concurrency is capped at {MAX_CONCURRENCY}")
ValueError: batch_limit=64 is infeasible: offered concurrency is capped at 8`
describe('plainFailure', () => {
  it('reads the exception line out of a traceback', () => {
    expect(plainFailure(TRACEBACK)).toEqual({
      headline: 'Smoke test failed',
      reason: 'ValueError: batch_limit=64 is infeasible: offered concurrency is capped at 8',
    })
  })

  it('turns timeouts into words', () => {
    expect(plainFailure('smoke: smoke benchmark failed (exit 124):\n[timeout after 1800s]')).toEqual({
      headline: 'Smoke test failed',
      reason: 'Timed out after 30 min',
    })
  })

  it('drops module paths and byte-string wrappers', () => {
    const error = `smoke benchmark failed (exit 1):\n  File "x.py", line 1\ninference_lab.bench.client.ServerError: chat completion failed: HTTP 404: b'{"error": "generation thread died"}'`
    expect(plainFailure(error).reason).toBe('ServerError: chat completion failed: HTTP 404: “generation thread died”')
  })

  it('falls back to the first line', () => {
    expect(plainFailure('build: copilot gave up after 3 attempts')).toEqual({ headline: 'Build failed', reason: 'copilot gave up after 3 attempts' })
    expect(plainFailure(null)).toEqual({ headline: 'Failed', reason: null })
  })
})


describe('summarizeEvent', () => {
  it.each([
    ['[bench] round 7 baseline: ttft=245.2ms decode=90.7tok/s tput=76.7tok/s peak=19.11GB', 'run', 'A/B test: measured round 8 (baseline arm)'],
    ['[bench] round 0 baseline: ttft=245.8ms decode=91.5tok/s', 'tune', 'Tuning run: measured round 1 (baseline arm)'],
    ["[bench] started server for arm variant flags=['suffix_decoding'] pid=18006", 'run', 'Starting the variant server'],
    ['Claim check: 10 rounds per arm, workload paper regime', 'run', 'Claim check started: 10 rounds per arm on the paper’s workload'],
    ['Adoption check: 10 rounds per arm, workload long_prompt', 'run', 'Adoption check started: 10 rounds per arm on long_prompt'],
    ['Tuning (3/3 max_draft_tokens=8): 1 rounds per arm, workload paper regime', 'tune', 'Tuning: trying setting 3 of 3'],
    ['Config 3/3 max_draft_tokens=8: baseline 1547.0553955019568, method 1155.81 (e2e_latency_ms)', 'tune', 'Tuning: setting 3 of 3 measured'],
    ['copilot is implementing `suffix_decoding` (attempt 1/3)', 'build', 'Coding agent is implementing the change (attempt 1 of 3)'],
    ['copilot: still running (101s elapsed)', 'build', 'Coding agent at work (1m 41s so far)'],
    ['copilot:  ● Edit  Create src/inference_lab/techniques/_suffix_compact.cpp', 'build', 'Coding agent at work'],
    [
      'Verdict: partial — peak_memory_gb improved +0.1%, below target 3.0%. Adoption: regression. Diagnosis: implementation suspect.',
      'decide',
      'Result: partly reproduced; on your default workload: worse than default. Waiting for your decision',
    ],
    ['Spec ready — waiting for approval (Gate 2)', 'approve', 'Test plan ready: waiting for your approval'],
  ])('%s', (message, stage, expected) => {
    expect(summarizeEvent({ message, stage, level: 'info' })).toBe(expected)
  })

  it('summarises errors instead of showing the traceback', () => {
    expect(summarizeEvent({ message: `smoke failed: ${TRACEBACK.replace(/^smoke: /, '')}`, stage: 'smoke', level: 'error' })).toBe(
      'Smoke test failed: ValueError: batch_limit=64 is infeasible: offered concurrency is capped at 8',
    )
  })

  it('keeps already-plain messages and cleans the rest', () => {
    expect(summarizeEvent({ message: 'Waiting for the GPU (another benchmark is running)', stage: 'waiting_gpu', level: 'info' })).toBe(
      'Waiting for the GPU (another benchmark is running)',
    )
  })
})
