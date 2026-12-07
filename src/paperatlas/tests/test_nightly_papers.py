import json
import subprocess
from datetime import date

import pytest

from paperatlas.r2e import manuscripts as m


def draft(title="Testing a workload adoption boundary"):
    return m.Draft(
        title=title,
        abstract="What changes when a fixed scheduling rule is transferred from concurrent to serial requests?",
        related_work_and_gap="The source evaluated concurrent workloads; it does not predict the serial quality-adjusted gain.",
        hypothesis="The serial workload will shrink the previously measured loss.",
        methods="Hold the technique and its paired baseline fixed, changing only the registered adoption workload.",
        alternative_explanation="The implementation may change across engine revisions.",
        falsifier="An interval wholly below the specified threshold contradicts the prediction.",
        limitations="Only a single machine and one fixture are being tested.",
        evidence_ids=["experiment:1"],
        target_id="experiment:1",
        endpoint="adoption",
        workload="serial",
        prediction="above",
        threshold_pct=-10,
    )


def observation():
    return {
        "project": "inference-lab",
        "source_url": "https://example.org/paper",
        "source_title": "Scheduling",
        "metric": "tokens_per_s",
        "warnings": [],
        "findings": {"median_delta_pct": -45, "ci_low_pct": -47, "ci_high_pct": -43, "quality_ok": True},
        "target": {"experiment_id": 1, "original_workload": "concurrent", "workloads": ["concurrent", "serial"]},
    }


def test_freeze_before_dispatch_and_reconcile(tmp_path, monkeypatch):
    root, trials = tmp_path / "papers", tmp_path / "apps"
    night = date(2026, 1, 1)
    monkeypatch.setattr(m, "_snapshot", lambda _: {"findings": {"experiment:1": observation()}})
    edition = {"drafts": [draft().model_dump()], "shortfall_reason": "Only one independent target."}
    source = tmp_path / "drafts.json"
    source.write_text(json.dumps(edition))
    m.nightly("brief", night, root, trials)
    report = m.nightly("register", night, root, trials, source)
    assert report["followups"] == [{"status": "preregistered"}]
    attempts = []

    def dispatch(d, row, study, trials, runner):
        attempts.append(study)
        return {"status": "measured", "assessment": "inconclusive", "measurements": row["findings"]}

    monkeypatch.setattr(m, "_followup", dispatch)
    m.nightly("run", night, root, trials)
    m.nightly("run", night, root, trials)
    assert attempts == ["nightly-paper-2026-01-01-1"]
    assert "inconclusive" in (root / str(night) / "paper-1.md").read_text()
    edition["drafts"][0]["threshold_pct"] = -55
    source.write_text(json.dumps(edition))
    with pytest.raises(ValueError, match="preregistered"):
        m.nightly("register", night, root, trials, source)
    tomorrow = date(2026, 1, 2)
    packet = m.nightly("brief", tomorrow, root, trials)
    carry = packet["findings"]["followup:2026-01-01:1"]
    assert carry["target"] is None and carry["workload"] == "serial"
    assert "experiment:1" in carry["warnings"][0]
    with pytest.raises(ValueError, match="duplicate"):
        m.nightly("register", tomorrow, root, trials, source)


def test_disallowed_workload_or_missing_citation_is_not_a_runnable_protocol():
    obs = {"experiment:1": observation()}
    for overrides in ({"target_id": "invented"}, {"workload": "custom shell command"}, {"endpoint": "claim"}):
        d = draft().model_copy(update=overrides)
        with pytest.raises(ValueError):
            m._validate(m.Edition(drafts=[d], shortfall_reason="One distinct question."), obs, [])


@pytest.mark.parametrize(
    "low,high,quality,contention,expected",
    [
        (-6, -4, True, False, "supported locally"),
        (-12, -11, True, False, "contradicted locally"),
        (-12, -9, True, False, "inconclusive"),
        (-6, -4, False, False, "inconclusive"),
        (-6, -4, True, True, "inconclusive"),
    ],
)
def test_decision_needs_quality_and_entire_interval(low, high, quality, contention, expected):
    values = {"ci_low_pct": low, "ci_high_pct": high, "median_delta_pct": (low + high) / 2, "quality_ok": quality}
    assert m._interpret(draft(), values, contention)["assessment"] == expected


def test_methods_review_can_reject_an_otherwise_valid_draft():
    d = draft()
    replies = iter(
        [
            {"drafts": [d.model_dump()], "shortfall_reason": "One target."},
            {"reviews": [{"title": d.title, "accept": False, "reason": "No identifiable comparison."}]},
        ]
    )

    class Client:
        def generate(self, *_):
            return json.dumps(next(replies))

    result = m.generate({"experiment:1": observation()}, [], Client())
    assert not result.drafts and "No identifiable comparison" in result.shortfall_reason


def test_pinned_app_runner_rejects_a_stale_job(tmp_path, monkeypatch):
    path = tmp_path / "2" / "key" / "receipt.json"
    path.parent.mkdir(parents=True)
    target = {"flag": "policy", "workload": "mixed", "metric": "hit_rate"}
    path.write_text(json.dumps({"project": "cache", "study_id": "older-study", "trial": target, "status": "measured"}))
    monkeypatch.setenv("PYTHONPATH", "/other/revision")

    def run(argv, **kwargs):
        assert "PYTHONPATH" not in kwargs["env"]
        assert argv[0] == "/pinned/runner" and "--study-id" in argv
        return subprocess.CompletedProcess(argv, 0, json.dumps({"runs": [{"receipt": str(path)}]}))

    monkeypatch.setattr(subprocess, "run", run)
    with pytest.raises(ValueError, match="mismatched"):
        m._followup(draft(), {"project": "cache", "target": target}, "new-study", tmp_path, "/pinned/runner")
