import json
import subprocess
from pathlib import Path

import pytest
import yaml
from sqlalchemy import select

from paperatlas.db.engine import session_scope
from paperatlas.db.schema import Claim, Concept, Paper, PaperTopic, Project, Topic
from paperatlas.discovery.ranking import application_topic
from paperatlas.discovery.topics import list_topics
from paperatlas.lab import applications, service
from paperatlas.lab.profiler import get_project, register_project
from paperatlas.tests.conftest import bench_results


@pytest.fixture
def app(db, tmp_path, demo_repo, monkeypatch):
    # This adapter fixture is not a real service or empirical evidence.
    profile = {
        "name": "test-app", "hardware": {"accelerator": "cpu"}, "models": {},
        "workloads": ["held-out"], "metrics": [{"name": "work_ms", "direction": "lower_is_better"}],
        "discovery_queries": ["regression testing"],
        "commands": {"list_flags": "python3 adapter.py list",
                     "bench_ab": "python3 adapter.py bench --flags={flags} --base={baseline_flags} {workload} {rounds} {warmup} {out}"},
        "local_experiments": [{"flag": "candidate", "workload": "held-out", "metric": "work_ms",
                               "source_url": "https://example.org/paper", "hypothesis": "Less work at equal accuracy."}],
    }
    (demo_repo / "lab.yaml").write_text(yaml.safe_dump(profile))
    result = bench_results([10] * 5, [8] * 5, metric="work_ms")
    result.update(workload="held-out", arms={"baseline": {"flags": []}, "variant": {"flags": ["candidate"]}})
    script = """import json, os, subprocess, sys
from pathlib import Path
if sys.argv[1] == "list":
    print('[{"name":"candidate"}]')
    sys.exit()
assert sys.argv[2:-1] == ['--flags=candidate', '--base=', 'held-out', '5', '1']
raw = Path(os.environ["APP_FIXTURE_RESULT"])
r = json.loads(Path('fixture.json').read_text())
r['environment'] = {'job_id': 'test-job', 'git_sha': subprocess.check_output(['git','rev-parse','HEAD'], text=True).strip(), 'result_path': str(raw)}
if os.environ.get('APP_FIXTURE_FAILURE'):
    r['quality']['variant']['n'] = 0
raw.write_text(json.dumps(r))
Path(sys.argv[-1]).write_bytes(raw.read_bytes())
"""
    (demo_repo / "adapter.py").write_text(script)
    (demo_repo / "fixture.json").write_text(json.dumps(result))
    subprocess.run(["git", "-C", str(demo_repo), "add", "."], check=True)
    subprocess.run(["git", "-C", str(demo_repo), "-c", "user.name=test", "-c", "user.email=test@localhost",
                    "commit", "-qm", "adapter"], check=True)
    monkeypatch.setattr(applications, "host_capacity", lambda: 2)
    monkeypatch.setenv("APP_FIXTURE_RESULT", str(tmp_path / "raw.json"))
    return register_project(demo_repo)


def test_reviewed_requests_keep_raw_evidence_dedupe_and_fail_closed(app, tmp_path, monkeypatch):
    root = tmp_path / "paperatlas evidence"
    select_trial = dict(flag="candidate", workload="held-out", metric="work_ms", study_id="follow-up-1")
    runs = applications.application_run(["test-app"], root, **select_trial)["runs"]
    receipt = json.loads(Path(runs[0]["receipt"]).read_text())
    assert receipt["evidence"]["status"] == "preliminary"
    assert receipt["evidence"]["adoption"] == "not_decided"
    assert receipt["evidence"]["median_delta_pct"] == 20
    assert receipt["trial"]["source_url"] == "https://example.org/paper"
    assert applications.application_run(["test-app"], root, **select_trial)["runs"][0]["receipt"] == runs[0]["receipt"]
    with pytest.raises(applications.ApplicationError, match="not in the reviewed manifest"):
        applications.application_run(["test-app"], root, **{**select_trial, "flag": "unreviewed"})
    with pytest.raises(applications.ApplicationError, match="previously measured job"):
        applications.application_run(["test-app"], root, **{**select_trial, "study_id": "different-trial"})
    monkeypatch.setenv("APP_FIXTURE_FAILURE", "yes")
    with pytest.raises(applications.ApplicationError, match="quality sample"):
        applications.application_run(["test-app"], root)
    failed = applications.application_run(["test-app"], root)["failed_receipts"]
    assert json.loads(Path(failed[0]).read_text())["status"] == "failed"
    assert Path(failed[0]).with_name("result.json").is_file()


def test_application_intake_never_replaces_inference_topics_or_enqueues_build(app):
    from paperatlas.lab.matcher import match_project

    with session_scope() as session:
        session.add(Topic(slug="inference", name="Inference", rank=1))
    slug = application_topic(app["id"])
    assert slug == application_topic(app["id"])
    with session_scope() as session:
        assert list(session.scalars(select(Topic.slug).where(Topic.rank.is_not(None)))) == ["inference"]
        assert session.scalar(select(Topic.queries).where(Topic.slug == slug)) == ["regression testing"]
    with pytest.raises(service.ServiceError, match="owns its experiment queue"):
        service.create_experiments(app["id"], [1], force=True)
    with session_scope() as session:
        topic_id = session.scalar(select(Topic.id).where(Topic.slug == slug))
        project = session.get(Project, app["id"])
        other = Project(name="inference", repo_path="/unused", embedding=project.embedding,
                        profile={"repo_kind": "llm-inference-server", "metrics": [{"name": "ttft_ms"}]})
        session.add(other)
        ids = []
        for pid, metric in (("app-paper", "work ms"), ("existing-paper", "TTFT")):
            session.add(Paper(paper_id=pid, title=pid))
            session.flush()
            concept = Concept(concept_key=pid, name=pid, kind="method", paper_id=pid)
            session.add(concept)
            session.flush()
            claim = Claim(paper_id=pid, concept_id=concept.id, technique="Adjust scheduling",
                          primary_metric=metric, card={}, testable=True)
            session.add(claim)
            session.flush()
            ids.append(claim.id)
        session.add(PaperTopic(topic_id=topic_id, paper_id="app-paper"))
    local = match_project(project.id, use_llm=False)
    assert [(m["claim_id"], m["target_metric"]) for m in local] == [(ids[0], "work_ms")]
    assert [m["claim_id"] for m in match_project(other.id, use_llm=False)] == [ids[1]]

    with session_scope() as session:
        inference = session.scalar(select(Topic.id).where(Topic.slug == "inference"))
        session.add(PaperTopic(topic_id=inference, paper_id="existing-paper"))
    for pid, paper, claim, topic in ((app["id"], "app-paper", ids[0], slug), (other.id, "existing-paper", ids[1], "inference")):
        assert [t["slug"] for t in list_topics(project_id=pid)] == [topic]
        assert [p["paper_id"] for p in service.list_papers(project_id=pid)["items"]] == [paper]
        assert [c["id"] for c in service.list_claims(project_id=pid, scoped=True)["items"]] == [claim]
        assert service.stats(pid)["claims"] == 1
    assert len(service.list_claims(project_id=app["id"])["items"]) == 2


def test_global_lock_and_host_pressure_prevent_dispatch(app, tmp_path, monkeypatch):
    from paperatlas.lab.batch import batch_lock

    with batch_lock(0) as held:
        assert held
        assert applications.application_run(["test-app"], tmp_path / "other")["status"] == "busy"
    monkeypatch.setattr(applications, "host_capacity", lambda: 0)
    assert applications.application_run(["test-app"], tmp_path / "root")["status"] == "deferred_host_pressure"
    folder = tmp_path / "root" / str(get_project("test-app").id) / "interrupted"
    folder.mkdir()
    (folder / "receipt.json").write_text('{"status":"submitted"}')
    with pytest.raises(applications.ApplicationError, match="Unresolved app submission"):
        applications.application_run(["test-app"], tmp_path / "root")
