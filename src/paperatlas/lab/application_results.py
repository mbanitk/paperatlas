"""Read-only views of app-run receipts, without exposing raw traces, local paths or adapter commands."""

import json
import re
from pathlib import Path
from typing import Literal

from pydantic import AwareDatetime, BaseModel, FiniteFloat, HttpUrl, model_validator

from paperatlas import settings
from paperatlas.lab.service import ServiceError

REQUEST_KEY = re.compile(r"[0-9a-f]{64}")


class TrialInfo(BaseModel):
    flag: str
    workload: str
    metric: str
    source_url: HttpUrl
    hypothesis: str


class Metric(BaseModel):
    baseline_median: FiniteFloat
    variant_median: FiniteFloat
    median_improvement_pct: FiniteFloat
    ci_low_pct: FiniteFloat | None
    ci_high_pct: FiniteFloat | None
    pairs: int


class ApplicationEvidence(BaseModel):
    job_id: str
    quality_ok: bool
    median_delta_pct: FiniteFloat | None
    per_metric: dict[str, Metric]


class ApplicationRun(BaseModel):
    project_id: int
    key: str
    project: str
    status: Literal["submitted", "measured", "failed"]
    started_at: AwareDatetime
    finished_at: AwareDatetime | None = None
    trial: TrialInfo
    git_sha: str
    study_id: str | None = None
    potential_contention: bool
    evidence: ApplicationEvidence | None = None

    @model_validator(mode="after")
    def measured_requires_evidence(self):
        if self.status == "measured" and self.evidence is None:
            raise ValueError("measured receipt has no evidence")
        return self


class RunPage(BaseModel):
    total: int
    items: list[ApplicationRun]


def _read(root: Path, project_id: int, key: str) -> ApplicationRun:
    folder = root / str(project_id) / key
    path = folder / "receipt.json"
    if not REQUEST_KEY.fullmatch(key) or any(p.is_symlink() for p in (folder.parent, folder, path)):
        raise ServiceError("Standalone run not found", 404)
    if not path.is_file():
        raise ServiceError("Standalone run not found", 404)
    try:
        data = json.loads(path.read_bytes())
        if not isinstance(data, dict) or data.get("schema_version") != 1:
            raise ValueError("unsupported receipt")
        return ApplicationRun.model_validate({**data, "key": key, "project_id": project_id})
    except ValueError as exc:
        raise ServiceError(f"Invalid application receipt for project {project_id}, run {key}", 500) from exc


def get_run(project_id: int, key: str) -> ApplicationRun:
    return _read(settings.application_evidence_dir(), project_id, key)


def list_runs(project_id: int | None, limit: int, offset: int) -> RunPage:
    root = settings.application_evidence_dir()
    apps = [root / str(project_id)] if project_id is not None else root.glob("[0-9]*")
    runs = []
    for app in apps:
        if not re.fullmatch(r"[1-9][0-9]*", app.name) or app.is_symlink() or not app.is_dir():
            continue
        for folder in app.iterdir():
            path = folder / "receipt.json"
            if REQUEST_KEY.fullmatch(folder.name) and not folder.is_symlink() and not path.is_symlink() and path.is_file():
                runs.append(_read(root, int(app.name), folder.name))
    runs.sort(key=lambda r: (r.started_at, r.project_id, r.key), reverse=True)
    return RunPage(items=runs[offset:offset + limit], total=len(runs))
