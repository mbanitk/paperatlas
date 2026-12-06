"""Coordinate reviewed comparisons on independently deployed CPU applications. Never build or merge."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shlex
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field

from paperatlas.lab.batch import batch_lock
from paperatlas.lab.judge import evaluate
from paperatlas.lab.planner import _workload_names
from paperatlas.lab.process import run_command
from paperatlas.lab.profiler import ProfileError, get_project
from paperatlas.lab.safety import redact
from paperatlas.lab.workspace import git

ROUNDS = 5
WARMUP = 1
TIMEOUT_S = 180  # Apps enforce their own <=120s job deadline, independent of this client.


class ApplicationError(RuntimeError):
    pass


class Trial(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    flag: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    workload: str = Field(pattern=r"^[a-zA-Z0-9_.-]+$")
    metric: str = Field(min_length=1)
    source_url: str
    hypothesis: str = Field(min_length=1)


def reviewed_trials(profile: dict) -> list[Trial]:
    hardware = profile.get("hardware") or {}
    if hardware.get("accelerator") != "cpu" or hardware.get("cuda") or hardware.get("multi_gpu"):
        raise ProfileError("Local application trials require CPU-only hardware")
    queries = profile.get("discovery_queries")
    if not isinstance(queries, list) or not 1 <= len(queries) <= 3 or not all(isinstance(q, str) and q.strip() for q in queries):
        raise ProfileError("Application needs 1–3 non-empty discovery_queries")
    template = (profile.get("commands") or {}).get("bench_ab") or ""
    tokens = shlex.split(template)
    values = {token.partition("=")[2] if "=" in token else token for token in tokens}
    if not all("{" + key + "}" in values for key in ("flags", "baseline_flags", "workload", "rounds", "warmup", "out")):
        raise ProfileError("Application bench_ab needs {flags} {baseline_flags} {workload} {rounds} {warmup} {out} arguments")
    metrics = {m["name"]: m.get("direction") for m in profile["metrics"]}
    flags = {f["name"] for f in profile["techniques"]}
    trials = [Trial.model_validate(item) for item in profile["local_experiments"]]
    if len({(t.flag, t.workload, t.metric) for t in trials}) != len(trials):
        raise ProfileError("Each reviewed flag/workload/metric tuple must be unique")
    for trial in trials:
        url = urlsplit(trial.source_url)
        if url.scheme != "https" or not url.hostname or url.username or url.password:
            raise ProfileError("source_url must be an HTTPS paper reference")
        if trial.flag not in flags or trial.workload not in _workload_names(profile):
            raise ProfileError(f"Unregistered flag or workload in local_experiments: {trial.flag}/{trial.workload}")
        if metrics.get(trial.metric) not in ("higher_is_better", "lower_is_better"):
            raise ProfileError(f"Missing metric or direction for {trial.metric}")
    return trials


def _json(path: Path, value: dict) -> None:
    pending = path.with_suffix(".tmp")
    pending.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    pending.replace(path)


def _finite(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def assess(result: dict, trial: Trial, profile: dict, sha: str, exported: Path) -> dict:
    """A local signal, not a reproduction of the paper or evidence of adoption."""
    if result.get("schema_version") != 1:
        raise ApplicationError("Expected schema_version: 1")
    workload = result.get("workload")
    if (workload.get("name") if isinstance(workload, dict) else workload) != trial.workload:
        raise ApplicationError("App measured a different workload")
    env = result.get("environment") or {}
    if env.get("git_sha") != sha or not env.get("job_id") or env.get("dirty"):
        raise ApplicationError("Missing job ID or deployed git_sha does not match the registered revision")
    raw = Path(env.get("result_path") or "")
    if not raw.is_absolute() or not raw.is_file() or raw.samefile(exported):
        raise ApplicationError("Missing app-owned durable result_path")
    if json.loads(raw.read_text(encoding="utf-8")) != result:
        raise ApplicationError("App-owned raw evidence differs from the adapter result")
    arms, quality = result.get("arms") or {}, result.get("quality") or {}
    for arm, expected in (("baseline", []), ("variant", [trial.flag])):
        if (arms.get(arm) or {}).get("flags") != expected:
            raise ApplicationError(f"Wrong flags in {arm} arm")
        q = quality.get(arm) or {}
        if type(q.get("n")) is not int or q["n"] < 1 or not _finite(q.get("exact_match")) or not 0 <= q["exact_match"] <= 1:
            raise ApplicationError(f"Invalid quality sample count or exact_match in {arm}")
    if quality["baseline"]["n"] != quality["variant"]["n"]:
        raise ApplicationError("Quality arms used different sample counts")
    rounds = result.get("rounds") or []
    if len(rounds) != 2 * ROUNDS:
        raise ApplicationError(f"Expected {ROUNDS} measured pairs, excluding warmup")
    for i in range(0, len(rounds), 2):
        pair = rounds[i:i + 2]
        if {r.get("arm") for r in pair} != {"baseline", "variant"}:
            raise ApplicationError(f"Unpaired observations at pair {1 + i // 2}")
        if i and pair[0]["arm"] == rounds[i - 2]["arm"]:
            raise ApplicationError("Measurement order must alternate across pairs")
        if not all(_finite((r.get("metrics") or {}).get(trial.metric)) for r in pair):
            raise ApplicationError(f"Missing or nonfinite {trial.metric} in pair {1 + i // 2}")
    judged = evaluate(result, {"rounds": ROUNDS, "primary_metric": trial.metric,
                               "guardrails": {"max_exact_match_drop": 0}}, profile)
    return {
        "status": "preliminary", "adoption": "not_decided", "metric": trial.metric,
        "quality_ok": judged["quality_ok"], "quality_problems": judged["quality_problems"],
        "median_delta_pct": judged["median_delta_pct"], "ci_low_pct": judged["ci_low_pct"],
        "ci_high_pct": judged["ci_high_pct"], "per_metric": judged["per_metric"],
        "quality": quality, "job_id": env["job_id"], "app_result": str(raw),
    }


def _perform(project, trial: Trial, folder: Path, contention: bool, study_id: str | None, seen_jobs: set) -> dict:
    profile = project.profile
    sha = profile["repo"]["sha"]
    repo = Path(project.repo_path)
    if git(repo, "rev-parse", "HEAD") != sha or git(repo, "status", "--porcelain"):
        raise ApplicationError(f"{project.name}: deployment checkout is dirty or revision changed; review and re-register")
    folder.mkdir()
    out = folder / "result.json"
    values = dict(flags=trial.flag, baseline_flags="", workload=trial.workload, rounds=str(ROUNDS),
                  warmup=str(WARMUP), out=str(out))
    argv = [arg.format(**values) for arg in shlex.split(profile["commands"]["bench_ab"])]
    receipt = {"schema_version": 1, "project": project.name, "repo": str(repo), "git_sha": sha, "trial": trial.model_dump(),
               "started_at": datetime.now(UTC).isoformat(), "status": "submitted", "argv": argv,
               "study_id": study_id, "potential_contention": contention, "timeout_s": TIMEOUT_S}
    path = folder / "receipt.json"
    _json(path, receipt)  # An interrupted submission is never silently retried.
    try:
        run = run_command(argv, repo, folder / "adapter.log", timeout_s=TIMEOUT_S,
                          env={"OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1", "VECLIB_MAXIMUM_THREADS": "1"})
        if not run.ok:
            raise ApplicationError(f"adapter exit {run.returncode}: {run.tail[-1500:]}")
        evidence = assess(json.loads(out.read_text(encoding="utf-8")), trial, profile, sha, out)
        if evidence["job_id"] in seen_jobs:
            raise ApplicationError(f"App returned previously measured job {evidence['job_id']}; not a new experiment")
        receipt.update(status="measured", evidence=evidence)
    except Exception as exc:
        receipt.update(status="failed", error=redact(str(exc)))
        raise ApplicationError(f"{project.name}: {receipt['error']} (see {path})") from exc
    finally:
        receipt["finished_at"] = datetime.now(UTC).isoformat()
        _json(path, receipt)
    return {"project": project.name, "status": receipt["status"], "receipt": str(path)}


def host_capacity() -> int:
    # The local automation is deployed on macOS. Unknown pressure must never grant extra capacity.
    pressure = subprocess.run(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"],
                              capture_output=True, text=True, check=True, timeout=5)
    if int(pressure.stdout.strip()) != 1:
        return 0
    headroom = (os.cpu_count() or 1) * 0.7 - os.getloadavg()[0]
    return max(0, min(2, int(headroom)))


def application_run(
    names: list[str], evidence_dir: Path, parallel: int = 2, flag: str | None = None,
    workload: str | None = None, metric: str | None = None, study_id: str | None = None,
) -> dict:
    if not evidence_dir.is_absolute() or not 1 <= parallel <= 2 or not names or len(names) != len(set(names)):
        raise ApplicationError("Need distinct application names, an absolute evidence directory and parallelism 1 or 2")
    targeted = any(x is not None for x in (flag, workload, metric, study_id))
    if targeted and (len(names) != 1 or not all((flag, workload, metric))):
        raise ApplicationError("Select exactly one --project, --flag, --workload and --metric for a specific trial")
    if study_id is not None and not re.fullmatch("[A-Za-z0-9][A-Za-z0-9_.-]{0,79}", study_id):
        raise ApplicationError("Invalid --study-id (use 1–80 letters, digits, dots, dashes or underscores)")
    evidence_dir.mkdir(parents=True, exist_ok=True)
    # Positive keys belong to per-project inference batches. Zero is the single host dispatch,
    # including nightly targeted requests even when invoked from different worktrees/directories.
    with batch_lock(0) as held:
        if not held:
            return {"status": "busy", "runs": []}
        projects = [get_project(name) for name in names]
        if len({p.id for p in projects}) != len(projects):
            raise ApplicationError("The same application was selected more than once")
        pending, failed = [], []
        for project in projects:
            if "local_experiments" not in project.profile:
                raise ApplicationError(f"{project.name} has not opted into application trials")
            app_dir = evidence_dir / str(project.id)
            app_dir.mkdir(exist_ok=True)
            prior = list(app_dir.iterdir())
            seen_jobs = set()
            for folder in prior:
                previous = folder / "receipt.json"
                record = json.loads(previous.read_text()) if previous.is_file() else {}
                status = record.get("status")
                if status not in ("measured", "failed"):
                    raise ApplicationError(f"Unresolved app submission: inspect the deployed queue and reconcile {folder}")
                if status == "failed":
                    failed.append(str(previous))
                else:
                    seen_jobs.add(record["evidence"]["job_id"])
            trials = reviewed_trials(project.profile)
            if targeted:
                trials = [t for t in trials if (t.flag, t.workload, t.metric) == (flag, workload, metric)]
                if not trials:
                    raise ApplicationError(f"{project.name}: requested configuration is not in the reviewed manifest")
            for trial in trials:
                identity = [project.profile["repo"]["sha"], trial.model_dump(), study_id]
                key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
                folder = app_dir / key
                if not folder.exists():
                    pending.append((len(prior), project, trial, folder, seen_jobs))
                    break
                if targeted:
                    receipt = folder / "receipt.json"
                    if str(receipt) in failed:
                        raise ApplicationError(f"Requested trial previously failed; inspect {receipt}")
                    return {"status": "already_measured", "runs": [{"project": project.name,
                            "status": "already_measured", "receipt": str(receipt)}]}
        if not pending:
            return {"status": "no_untried_reviewed_configuration", "runs": [], "failed_receipts": failed}
        capacity = min(host_capacity(), parallel)
        if not capacity:
            return {"status": "deferred_host_pressure", "runs": [], "failed_receipts": failed}
        selected = sorted(pending, key=lambda entry: entry[0])[:capacity]
        with ThreadPoolExecutor(max_workers=capacity) as pool:
            futures = [pool.submit(_perform, p, t, folder, len(selected) > 1, study_id, jobs)
                       for _, p, t, folder, jobs in selected]
            results, errors = [], []
            for future in futures:
                try:
                    results.append(future.result())
                except ApplicationError as exc:
                    errors.append(str(exc))
            if errors:
                raise ApplicationError("; ".join(errors) + f"; completed: {results}")
        return {"status": "measured", "runs": results, "failed_receipts": failed}
