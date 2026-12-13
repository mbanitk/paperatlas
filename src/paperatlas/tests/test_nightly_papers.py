import json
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
    root = tmp_path / "papers"
    night = date(2026, 1, 1)
    monkeypatch.setattr(m, "_snapshot", lambda: {"findings": {"experiment:1": observation()}})
    edition = {"drafts": [draft().model_dump()], "shortfall_reason": "Only one independent target."}
    source = tmp_path / "drafts.json"
    source.write_text(json.dumps(edition))
    m.nightly("brief", night, root)
    report = m.nightly("register", night, root, source)
    assert report["followups"] == [{"status": "preregistered"}]
    attempts = []

    def dispatch(d, row, study):
        attempts.append(study)
        return {"status": "measured", "assessment": "inconclusive", "measurements": row["findings"]}

    monkeypatch.setattr(m, "_followup", dispatch)
    m.nightly("run", night, root)
    m.nightly("run", night, root)
    assert attempts == ["nightly-paper-2026-01-01-1"]
    assert "inconclusive" in (root / str(night) / "paper-1.md").read_text()
    edition["drafts"][0]["threshold_pct"] = -55
    source.write_text(json.dumps(edition))
    with pytest.raises(ValueError, match="preregistered"):
        m.nightly("register", night, root, source)
    tomorrow = date(2026, 1, 2)
    packet = m.nightly("brief", tomorrow, root)
    carry = packet["findings"]["followup:2026-01-01:1"]
    assert carry["target"] is None and carry["workload"] == "serial"
    assert "experiment:1" in carry["warnings"][0]
    with pytest.raises(ValueError, match="duplicate"):
        m.nightly("register", tomorrow, root, source)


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


def test_legacy_application_target_cannot_dispatch():
    row = {**observation(), "target": {"flag": "policy", "workload": "serial", "metric": "hit_rate"}}
    with pytest.raises(ValueError, match="registered workload"):
        m._validate(m.Edition(drafts=[draft()], shortfall_reason="One target."), {"experiment:1": row}, [])
    with pytest.raises(ValueError, match="inference experiment"):
        m._followup(draft(), row, "new-study")
