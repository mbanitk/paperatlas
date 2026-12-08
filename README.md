# PaperAtlas

PaperAtlas finds new research, turns it into testable claims, tries the best ones in **your**
project, and checks whether the claimed gain is real.

**Research → Experiment** loop (plan: [`.docs/research-to-experiment-plan.html`](.docs/research-to-experiment-plan.html)):

```mermaid
flowchart LR
  D[1 · Discover<br/>top-10 trending topics<br/>papers + patents] --> S[2 · Distill<br/>5–10 concepts per paper<br/>→ claim cards]
  S --> M[3 · Match &amp; Plan<br/>score vs project<br/>experiment spec]
  M -->|"✋ Gate 1: pick 1–2<br/>✋ Gate 2: approve spec"| B[4 · Build &amp; Run<br/>coding agent on a branch<br/>interleaved A/B bench]
  B --> V[5 · Validate<br/>median Δ + 95% CI<br/>verdict + report]
  V -->|"✋ Gate 3: merge or drop"| D
```

- **Discover** — auto-picks the top trending topics inside the seed areas in
  [`src/paperatlas/config/r2e.yaml`](src/paperatlas/config/r2e.yaml) using arXiv, Semantic Scholar,
  OpenAlex, Hugging Face Papers and USPTO patents; ranks papers per topic and fetches full text.
  For a project scan it also reads the project's **engineering sources** (`upstream` in its `lab.yaml`): merged
  pull requests and release notes of the repositories its stack is built on and engineering / research blogs, new
  since the last scan. A keyword filter (no LLM) keeps only performance changes — `[Perf]` tags, words such as
  *faster*, *fused* or *kv cache*, reported numbers (1.3x, +18% throughput, tok/s, ms) — and drops bug fixes, chores
  and items about hardware the project doesn't run; the best few per scan are distilled like papers.
- **Distill** — one structured LLM call per paper produces technical concepts, each with a
  *claim card*: technique, change required, claimed effects (value/unit/direction/baseline),
  paper setup, prerequisites (CUDA, multi-GPU, training), effort, risks and a verbatim evidence quote.
  Near-duplicate claims across papers are grouped.
- **Match & Plan** — claims are scored against the target project's profile (`lab.yaml`): fit,
  claimed gain, effort, hardware blockers and past verdicts. A pre-screen lists what each claim needs
  (trained draft model or heads, MTP heads, offline-quantized artifacts, calibration data, MoE or other
  architecture, CUDA kernels, several GPUs, a minimum context, training, trained adapters) and compares it
  with the project's `capabilities`; claims that need something missing are marked **Needs assets** and
  left out of recommendations and batches, so no build or GPU time is spent on them. A planner writes the
  experiment spec (hypothesis, flag, metric, workload, rounds, success bar, guardrails).
- **Build & Run** — a coding agent (GitHub Copilot CLI by default, Codex supported) implements the
  technique behind a feature flag in a git worktree; tests and a smoke A/B must pass; then an
  interleaved (ABBA) A/B benchmark runs on the eval model. Only one benchmark uses the GPU at a time.
- **Validate** — paired deltas, bootstrap 95% CI and quality guardrails give a verdict:
  `reproduced`, `partial`, `not_reproduced` or `regression`, with an HTML report (and a draft PR if
  the target repo has a GitHub remote).
- **Explain** — each verified build's diff is saved under `data/r2e/experiments/<id>/changes/`
  (`iteration-<n>.patch` + a `.json` summary; branches and worktrees don't outlive a drop). The
  experiment page shows the measured iteration's files with +/− and each file's diff, and *Why this
  result*: the code change linked to the gain, loss or no change, grounded in the checks' CIs and the
  technique's counters per request (it says so plainly when the change never triggered or the effect
  is within noise). One LLM call at the end of judging writes the explanation; rule-based otherwise.

## Architecture

[Interactive architecture field guide](docs/architecture.html) — open the HTML file locally.
The system context diagram opens directly to **System map · all connections**, grouped into clients,
the PaperAtlas application, persistence and integrations. Select a block to inspect its execution
and data flow, code-health evidence and suggested improvements. The [agentic workflow diagram](docs/architecture.html#agent-workflow) separates
model proposals, coding-agent changes, measured verdicts and human decisions, including retry paths.
On the expanded system map, hover or keyboard-focus a block to highlight its connections.
A filled dot on a routed wire marks a connected branch; a gap means two lines cross without connecting.
Moving arrows show direction; motion can be paused and starts off for reduced-motion users.
The guide works offline; only its source links need a connection.

| Service | Port | Role |
|---|---|---|
| `gateway` | 8100 | Web console (`web/`) + proxy for `/api/research/*` and `/api/lab/*` |
| `research-api` | 8101 | Topics, papers, claim cards, hybrid search; queues discover/distill jobs |
| `lab-api` | 8102 | Projects, recommendations, experiments, the three gates, live events (SSE) |
| `worker` | — | Executes jobs from the Postgres queue; runs LangGraph graphs until the next gate |

Storage is **PostgreSQL 18 + pgvector**: `research.*` (topics, papers, concepts, claims, groups),
`lab.*` (projects, matches, triage, experiments, runs, verdicts, jobs, events) and `agent.*`
(LangGraph checkpoints). Hybrid search fuses full-text (`tsvector`) and vector (HNSW) rankings
with reciprocal-rank fusion.

## Setup

```bash
brew install uv postgresql@18 pgvector node
brew services start postgresql@18
createdb paperatlas

uv venv --python 3.12 && source .venv/bin/activate
uv pip install -e .
cp .env.example .env          # add OPENAI_API_KEY (and optional source API keys)
paperatlas db upgrade
(cd web && npm install && npm run build)
```

## Run the web console

```bash
paperatlas services up        # http://127.0.0.1:8100
```

For frontend development run `npm run dev` in `web/` (Vite proxies `/api` to the gateway).

If the machine restarts or the app is closed mid-experiment, the next `paperatlas services up` resumes the
interrupted work from its last completed step: jobs that failed while the previous worker was shutting down
(within `PAPERATLAS_SHUTDOWN_WINDOW_S`, default 120 s) and experiments left without a job are re-queued.
Failures from before the shutdown stay failed. A `paperatlas r2e batch` run has to be started again.

To search for new papers and test them every day (at 00:00 here), install the daily run:

```bash
paperatlas r2e schedule --daily --hour 0 --install   # launchd; --remove to uninstall
paperatlas r2e daily --project inference-lab         # the same run, now
```

To crawl more often and test more, run it every N hours and pass `r2e daily` options through, e.g. hourly with
15 papers per topic, claims of unknown likelihood included, and 4 experiments at a time:

```bash
paperatlas r2e schedule --daily --every-hours 1 --per-topic 15 --min-likelihood unknown --parallel 4 --install
```

launchd never starts a run while the previous one is still going.

It starts the services if no worker is alive, scans (topics → discover, including the project's engineering sources
→ distill → match; papers already in the database are not fetched or distilled again), explains new testable claim cards, and starts a background batch
for claims not yet tested on the current engine unless a batch is already running (only one runs per project; a
running batch picks up new claims itself). Its log is `data/logs/daily.log`.

### Nightly research papers

`paperatlas r2e nightly-papers` keeps private, dated manuscripts under
`$PAPERATLAS_DATA_DIR/nightly-papers/YYYY-MM-DD/`. A night targets **two distinct drafts**.
It is not a publication quota: if fewer hypotheses survive methods review, `edition.json`
records the shortfall. The source material is measured project verdicts and standalone app
receipts, including failures of the quality guardrails. Manuscripts are not ingested as
independent sources or published. Later editions can cite a measured follow-up by its study
ID, linked to the parent experiment; a pending job or a prediction is never carried forward as a finding.

```sh
paperatlas r2e nightly-papers brief     # freeze the evidence; emit IDs, prior drafts and submission schema
paperatlas r2e nightly-papers generate  # optional: author and critique using a local Responses API
paperatlas r2e nightly-papers run       # run approved app protocols or queue native inference follow-ups
```

For `generate`, configure `PAPERATLAS_LLM_BASE_URL` on loopback and `PAPERATLAS_LLM_MODEL`.
Alternatively a scheduled research author can use `brief`, check the original sources, then
`register --submission edition.json`. Both paths freeze the hypotheses, metrics, thresholds
and workloads **before** requesting follow-ups. A new inference study can select a different
registered workload for the adoption check; an app study must use its own reviewed protocol.
`--evidence-dir` selects the app receipt store. If the application adapter is installed in a
separate PaperAtlas environment, set `PAPERATLAS_APPLICATION_RUNNER` to its executable.

Repeat `run --night YYYY-MM-DD` to collect outstanding results. Each study has an idempotent
request ID; a queued experiment is not a result. Inference uses the existing worker and
approval gates; standalone apps keep their own queues. Local interval tests are exploratory:
they do not establish novelty, generalization, production suitability, or peer review.

### Independently deployed experiment applications

For a local software, ML or build/test use case, register the **application's own clean, pinned deployment checkout**.
It owns its loopback service, startup/health/shutdown, single-job queue, benchmark fixtures, correctness oracle
and durable raw results. Keep state outside the checkout. PaperAtlas neither installs an experimental feature
nor switches the service's default. These projects do **not** use the inference builder, GPU lock or `r2e daily`.

In addition to the standard root `lab.yaml` profile (`name`, `description`, `repo_kind`, `hardware` with
`accelerator: cpu`, `models: {}`, `metrics`, `workloads`, `commands`), declare:

```yaml
discovery_queries: [cache eviction scan resistance, build artifact caching]
local_experiments:
  - flag: sieve
    workload: mixed-scan
    metric: hit_rate
    source_url: https://www.usenix.org/conference/nsdi24/presentation/zhang-yazhuo
    hypothesis: SIEVE improves hit rate over LRU on mixed hot and scan traffic at equal capacity.
```

`commands.list_flags` must print a JSON array of named flags. `commands.bench_ab` is an **argv template** (no
shell pipelines or expansions); it must accept `{flags}`, `{baseline_flags}`, `{workload}`, `{rounds}`,
`{warmup}`, `{out}`. The adapter submits to the deployed app and waits; the app must enforce a job deadline
of at most 120 seconds even if the client disappears. PaperAtlas allows 180 seconds for the client. A run uses
five alternating paired rounds after one discarded warmup per arm, empty baseline flags and one reviewed variant.

The exported JSON must match a separate, app-owned durable result: `schema_version: 1`, `workload`,
`arms.{baseline,variant}.flags`, `rounds[].{arm,metrics}`, `quality.{baseline,variant}.{n,exact_match}`
(the same number of distinct cases, fraction matching the app's oracle), and `environment.{git_sha,job_id,result_path}`.
Incomplete, mismatched or non-finite measurements are errors, not negative results.

```bash
paperatlas r2e project add /absolute/path/to/deployed-app
paperatlas r2e application-research --project artifact-cache
paperatlas r2e application-run --project artifact-cache --evidence-dir "/absolute/persistent/evidence"
```

Research intake rotates through the app's queries, searches one query for up to five Crossref records, and ranks
linked papers in a project-specific topic. It distills at most one abstract per call if an LLM is configured; otherwise
it retains the bibliography for review. On a Mac shared with inference, set `PAPERATLAS_EMBEDDING_DEVICE=cpu`
and `OMP_NUM_THREADS=1` for these CLI processes: literature embeddings must not contend for Metal. Leave the
inference service's environment unchanged. A discovered claim cannot execute code or enqueue a trial. Review the
method in its source paper, implement it in the app, and re-register the reviewed deployment and `local_experiments`
entry. Adding an app or query never replaces the inference schedule or its trending topics.

`application-run` accepts repeated `--project` arguments. One dispatch can submit at most one job per selected
app, up to two CPU apps total when macOS reports normal memory pressure and CPU headroom. Overlapping dispatches
exit `busy`. Concurrent measurements are marked for isolated confirmation; even `--parallel 1` does not guarantee
an idle host. Use **one shared absolute evidence directory** across manual, hourly and manuscript jobs. Each
reviewed configuration is tried once per deployed revision. For a preregistered follow-up, specify one
`--project`, `--flag`, `--workload`, `--metric` and a stable `--study-id`; a repeat of the same request returns
the original receipt, not another job. Repeating the same fixture under a new ID is not independent evidence.

`<evidence-dir>/<project-id>/<request-key>/receipt.json` records the source, hypothesis, immutable revision,
request, times, paired effect, quality and raw job reference; `result.json` and `adapter.log` sit beside it.
Failure receipts are kept. After an interruption, inspect the app's queue and raw records before reconciling
a `submitted` receipt; never discard it or automatically resubmit an uncertain request. Results are preliminary
local comparisons, **not** paper reproduction, a merge/adoption decision, or permission to publish.

Open **Experiments → Standalone app runs** in the console to browse receipts by project. Each run has a
read-only page with its source paper, workload, measured metrics, uncertainty, quality check and revision.
Follow-up studies appear as separate runs. The lab API reads `~/Library/Application Support/PaperAtlas/application-trials`
by default; if the runner uses a different `--evidence-dir`, set `PAPERATLAS_APPLICATION_EVIDENCE_DIR` on
the lab API to that directory. The console does not need the apps' bearer tokens or access to their raw traces.

## Command line

The CLI uses the same service layer and job queue as the console, so either can approve a gate.

```bash
paperatlas r2e project add ~/development/inference-lab     # target project with a lab.yaml
paperatlas r2e scan --project inference-lab --refresh-topics  # topics → discover → distill → match
paperatlas r2e recommend --project inference-lab           # ranked claim cards
paperatlas r2e pick 42 --project inference-lab             # Gate 1
paperatlas r2e show 1                                      # spec, stages, events
paperatlas r2e approve 1 --set rounds=12                   # Gate 2 (or: revise --comment …, reject)
paperatlas r2e watch 1                                     # follow progress to the next gate
paperatlas r2e merge 1                                     # Gate 3 (or: drop)
paperatlas r2e status --filter needs_you
```

Without `paperatlas services up`, run jobs with `paperatlas r2e worker` (or add `--inline`).
Individual stages: `paperatlas r2e topics refresh`, `paperatlas r2e discover`,
`paperatlas r2e distill`, `paperatlas r2e claims --q "kv cache"`, `paperatlas r2e match`,
`paperatlas r2e upstream --project inference-lab [--dry-run] [--lab-yaml PATH]` (the engineering sources alone: what
was read, kept and dropped per repository and feed; `--lab-yaml` tries an `upstream` list before re-profiling),
`paperatlas r2e digest --project inference-lab` (weekly HTML digest),
`paperatlas r2e assets --project inference-lab [--reprofile] [--dry-run]` (pre-screen the matched claims for
missing assets and report which would be held back; classifications are stored per claim text, so only new or
changed claims cost an LLM call).
`paperatlas r2e changes [IDS…]` saves the diffs of experiments judged before diffs were saved (from
their branch or worktree, per iteration while the commits exist) and explains their results; add
`--no-llm` for rule-based text, `--force` to redo. Experiments the worker is building are skipped.

### Visual explanations

Each claim gets two visual explanations for engineers new to ML, shown on the claim and experiment pages:
**Systems view** (a system-design poster in the spirit of ByteByteGo: numbered steps, colour-coded boxes and
arrows, before/after, a software-engineering analogy, a takeaway) and **Build intuition** (animated scenes in the
spirit of 3Blue1Brown that build the idea up step by step, with play/pause/step controls). Every abbreviation is
defined: hover or tap a dotted term, or open the **Terms** tab. Both are original illustrations generated from the
paper, the claim card and the surrounding claims of the same paper (`src/paperatlas/r2e/visuals.py`).

They're drawn by a separate `visuals` job, queued automatically after distill for the new claims (one LLM call
per claim, plus one for any abbreviation without a built-in definition). For existing claims use **Draw visual
explanation** on the page, or:

```bash
paperatlas r2e visuals                      # claims without visuals (testable first)
paperatlas r2e visuals --claim 42 --force   # redraw one claim; --paper ID for a paper's claims
```

## Target project contract

A target project describes itself in a `lab.yaml` at its root: `hardware` (e.g. `cuda: false`),
`models` (`smoke` and `eval`), `metrics` (name + `higher_is_better`/`lower_is_better`),
`workloads`, `extension_points`, `constraints`, and `commands` (`install`, `test`, `list_flags`,
`bench_ab` with `{model}` `{flags}` `{workload}` `{rounds}` `{out}` placeholders). `bench_ab` must
write a JSON file with interleaved per-round metrics per arm, quality results and environment info
(see `paperatlas.lab.runner.validate_results`). Each research technique is a feature flag that is
off by default.

`capabilities` declares the assets claims can rely on (missing keys default to the conservative value shown):

```yaml
capabilities:
  architecture: dense            # dense | moe (default: inferred from models.eval)
  draft_models: [draft]          # model profiles usable as speculative drafters ([])
  mtp_heads: false
  offline_artifacts: []          # e.g. [awq_calibration, hqq_checkpoint]
  calibration_data: false
  max_context_tokens: 32768
  trained_adapters: []           # EAGLE, Medusa, MemOnce…
  accelerator: apple-gpu-mlx     # default: inferred from hardware
```

Re-profiling (`paperatlas r2e project profile <name>` or the console's Re-profile) re-checks every claim against
it without LLM calls. Only changes to `hardware`, `models` or `stack` count as a new engine for
`r2e batch --retest`.

`upstream` (optional) lists the engineering sources of the project: the GitHub repositories its stack is built on
(their merged pull requests and release notes) and blogs (RSS or Atom). `exclude` drops items about hardware or
backends the project doesn't run — matched in title tags such as `[CUDA]`, `cuda:`, titles and PR labels — unless
they also mention an `include` term. inference-lab's entry:

```yaml
upstream:
  github:
    - ml-explore/mlx
    - ml-explore/mlx-lm
    - ggml-org/llama.cpp   # releases are per-commit pre-releases (skipped by default); its merged PRs carry the changes
    - vllm-project/vllm
    - sgl-project/sglang
    # long form: {repo: owner/name, pulls: true, releases: true, prereleases: false}
  feeds:
    - {name: Apple Machine Learning Research, url: "https://machinelearning.apple.com/rss.xml"}
  exclude: [CUDA, ROCm, HIP, AMD, NVIDIA, NPU, XPU, TPU, Intel, Ascend, Vulkan, SYCL, OpenCL, Hexagon, zDNN, WebGPU,
            OpenVINO, MUSA, MLU, Blackwell, Hopper, H20, H100, H200, B200, B300, GB200, GB300, MI300, MI325, MI350,
            MI355, SM90, SM100, SM120, Triton, FlashInfer, CUTLASS, CuTeDSL, DeepGEMM, Marlin, NCCL, RDMA, NIXL,
            Mooncake, ggml-cpu, SVE, AVX, VNNI, s390x, RISC-V, tensor parallel, pipeline parallel, expert parallel,
            EPLB, disaggregation, disaggregated, multi-node, diffusion]
  include: [Metal, MLX, Apple, apple-silicon]
```

Items are stored like papers with `doc_type` `pull_request`, `release` or `blog` and `source` `github_pr`,
`github_release` or `engineering_blog` (so their yield can be compared with the paper sources), with ids such as
`github:vllm-project/vllm/pull/123`. Each scan reads only what is new since the previous one (cursors in
`<data dir>/r2e/upstream-cursors.json`; the first run looks back `engineering.initial_lookback_days`) and distills
`engineering.per_run` items, the best of each repository and blog in turn in the order listed; the rest wait for
the next scans. How much is read and kept is set under `engineering` in `r2e.yaml`.

## Configuration

Environment variables (or `.env`, see [`.env.example`](.env.example)):
`OPENAI_API_KEY`/`PAPERATLAS_LLM_API_KEY`, `PAPERATLAS_LLM_MODEL`, `PAPERATLAS_DATABASE_URL`,
`PAPERATLAS_S2_API_KEY`, `PAPERATLAS_OPENALEX_API_KEY`, `PAPERATLAS_USPTO_API_KEY`,
`PAPERATLAS_BUILDER` (`copilot`/`codex`), service ports and worker concurrency.
Without source keys, Semantic Scholar is rate limited and patents are skipped. Engineering sources use a GitHub
token from `GITHUB_TOKEN`, `GH_TOKEN` or `PAPERATLAS_GITHUB_TOKEN`, else `gh auth token`; without one GitHub allows
60 requests an hour and 10 searches a minute, and when the limit is reached the remaining repositories wait for the
next scan.

`PAPERATLAS_LLM_PROVIDER` selects the LLM: `openai` (needs `OPENAI_API_KEY`), `copilot` (the GitHub
Copilot CLI, no key), or an ordered fallback list such as `openai,copilot`, which uses Copilot when an OpenAI
request fails (for example, an expired key or no quota). When it is unset, OpenAI is used if a key is set.
`PAPERATLAS_COPILOT_LLM_MODEL` / `PAPERATLAS_BUILDER_MODEL` pick the Copilot models (the CLI default otherwise);
`PAPERATLAS_COPILOT_CONTEXT` and `PAPERATLAS_COPILOT_REASONING_EFFORT` apply to every Copilot CLI call.

## Paper ingestion (single papers)

```bash
python -m paperatlas.concepts.extraction.ingest --query "graph neural networks" --last-days 365 --max-results 50
python -m paperatlas.concepts.extraction.ingest --arxiv 2106.09685
python -m paperatlas.concepts.extraction.generate --limit 50               # same as `paperatlas r2e distill`
```

Papers, claim cards and the LLM response cache (`research.llm_cache`) all live in PostgreSQL;
`PAPERATLAS_DATA_DIR` only holds experiment worktrees, run logs/artifacts, reports, digests and the engineering-source
cursors (losing them only makes the next scan look back `initial_lookback_days` again).

## Tests

```bash
createdb paperatlas_test
python -m pytest src/paperatlas        # DB tests use PAPERATLAS_TEST_DATABASE_URL (default: local paperatlas_test)
```

## Other modules

The original scaffold (embeddings, GNN/ranking models, recommender and the stub API in
`paperatlas.api`, run with `uvicorn paperatlas.api.main:app`) is unchanged and independent of the
Research → Experiment services.
