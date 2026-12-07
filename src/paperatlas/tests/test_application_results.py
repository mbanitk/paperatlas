import json

from fastapi.testclient import TestClient

from paperatlas.services.lab_api import app


def receipt(root, project, key, status, day, study=None):
    folder = root / str(project) / key
    folder.mkdir(parents=True)
    record = {
        "schema_version": 1, "project": f"app-{project}", "git_sha": "abc123",
        "trial": {"flag": "weighted", "workload": "lookup", "metric": "top_1",
                  "source_url": "https://example.org/study", "hypothesis": "Improve top-1 accuracy."},
        "started_at": f"2026-12-0{day}T08:00:00Z", "status": status, "study_id": study,
        "potential_contention": False, "argv": ["private command"], "repo": "/private/checkout",
    }
    if status == "measured":
        record["evidence"] = {
            "job_id": "job-1", "quality_ok": True, "median_delta_pct": 10, "per_metric": {
                "top_1": {"baseline_median": 0.5, "variant_median": 0.55, "median_improvement_pct": 10,
                          "ci_low_pct": 8, "ci_high_pct": 12, "pairs": 5, "deltas": [10] * 5}},
            "app_result": "/private/result.json",
        }
    (folder / "receipt.json").write_text(json.dumps(record))
    return folder


def test_standalone_run_routes_show_past_and_followup_runs_without_exposing_process_data(tmp_path, monkeypatch):
    monkeypatch.setenv("PAPERATLAS_APPLICATION_EVIDENCE_DIR", str(tmp_path))
    a, b = "a" * 64, "b" * 64
    receipt(tmp_path, 3, a, "measured", 1)
    receipt(tmp_path, 3, b, "measured", 2, "nightly-followup")
    receipt(tmp_path, 4, a, "failed", 3)
    with TestClient(app) as client:
        page = client.get("/application-runs", params={"limit": 1}).json()
        assert page["total"] == 3 and page["items"][0]["status"] == "failed"
        scoped = client.get("/application-runs", params={"project_id": 3, "limit": 1, "offset": 1}).json()
        assert scoped["total"] == 2 and scoped["items"][0]["key"] == a
        response = client.get(f"/application-runs/3/{b}")
        assert response.status_code == 200 and "/private/" not in response.text and "argv" not in response.text
        detail = response.json()
        assert detail["study_id"] == "nightly-followup"
        assert detail["evidence"]["per_metric"]["top_1"]["pairs"] == 5
        assert client.get(f"/application-runs/4/{b}").status_code == 404


def test_scope_and_integrity_of_receipt_store(tmp_path, monkeypatch):
    store = tmp_path / "store"
    monkeypatch.setenv("PAPERATLAS_APPLICATION_EVIDENCE_DIR", str(store))
    key = "a" * 64
    outside = receipt(tmp_path / "elsewhere", 3, key, "submitted", 2)
    with TestClient(app) as client:
        assert client.get("/application-runs").json() == {"items": [], "total": 0}
        (store / "3").mkdir(parents=True)
        (store / "3" / key).symlink_to(outside, target_is_directory=True)
        assert client.get(f"/application-runs/3/{key}").status_code == 404
        assert client.get("/application-runs").json()["total"] == 0
        folder = receipt(store, 3, "b" * 64, "submitted", 1)
        assert client.get(f"/application-runs/3/{folder.name}").json()["evidence"] is None
        (folder / "receipt.json").write_text("invalid json")
        res = client.get(f"/application-runs/3/{folder.name}")
        assert res.status_code == 500 and "Invalid application receipt" in res.json()["detail"]
