"""`paperatlas` command line: database, services, and the Research → Experiment loop.

The CLI and the web console share the same service layer and job queue, so a gate can be
approved from either. Long-running steps are executed by the worker
(`paperatlas services up`, or `paperatlas r2e worker`).
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from datetime import date
from pathlib import Path
from typing import Any

from paperatlas.services.common import configure_logging
from paperatlas.settings import application_evidence_dir


def _print(value: Any) -> None:
    print(json.dumps(value, indent=2, default=str))


def _table(rows: list[dict[str, Any]], columns: list[tuple[str, str, int]]) -> None:
    if not rows:
        print("(none)")
        return
    print("  ".join(f"{title:<{width}}" for _, title, width in columns))
    for row in rows:
        cells = []
        for key, _, width in columns:
            value = row.get(key)
            if isinstance(value, float):
                value = f"{value:.3f}"
            text = "" if value is None else str(value)
            cells.append(f"{text[:width]:<{width}}")
        print("  ".join(cells))


def _project_id(name_or_id: str) -> int:
    from paperatlas.lab.profiler import get_project

    return get_project(name_or_id).id


def _parse_sets(values: list[str]) -> dict[str, Any]:
    overrides: dict[str, Any] = {}
    for item in values or []:
        key, _, raw = item.partition("=")
        try:
            overrides[key.strip()] = json.loads(raw)
        except json.JSONDecodeError:
            overrides[key.strip()] = raw
    return overrides


def _drain(experiment_id: int | None = None) -> None:
    from paperatlas.lab.events import claim_next_job
    from paperatlas.lab.orchestrator import setup_checkpointer
    from paperatlas.services.worker import execute, lease_keeper

    setup_checkpointer()
    with lease_keeper():
        while (job := claim_next_job()) is not None:
            print(f"→ running job {job['id']} ({job['kind']})", flush=True)
            execute(job)


# ---- command handlers ------------------------------------------------------------------


def cmd_db(args: argparse.Namespace) -> None:
    from paperatlas.db import migrate

    if args.action == "upgrade":
        migrate.upgrade()
        print("database schema is up to date")
    else:
        migrate.current()


def cmd_services(args: argparse.Namespace) -> None:
    from paperatlas.services.supervisor import up

    sys.exit(up(args.only, args.host, args.reload))


def cmd_worker(args: argparse.Namespace) -> None:
    if args.once:
        _drain()
        return
    from paperatlas.services.worker import run_worker

    run_worker(args.concurrency)


def cmd_topics(args: argparse.Namespace) -> None:
    from paperatlas.discovery.topics import list_topics, refresh_topics

    topics = refresh_topics(use_llm=not args.no_llm) if args.action == "refresh" else list_topics(args.all)
    _table(topics, [("rank", "#", 3), ("name", "topic", 44), ("seed", "seed area", 32), ("trend_score", "trend", 6), ("needs_gpu_cluster", "cluster?", 8)])


def cmd_discover(args: argparse.Namespace) -> None:
    from paperatlas.discovery.ranking import discover
    from paperatlas.lab.profiler import get_project

    project_id = get_project(args.project).id if args.project else None
    stats = discover(args.topic, args.per_topic, expand=not args.no_expand, fetch_text=not args.no_text, project_id=project_id)
    print(f"{len(stats.selected)} papers selected across {stats.topics} topics; {stats.text_fetched} PDFs parsed")
    if args.project:
        print(f"{len(stats.upstream)} of them from the project's engineering sources")


def cmd_upstream(args: argparse.Namespace) -> None:
    from collections import defaultdict

    from paperatlas.discovery.upstream import discover_upstream, read_lab_upstream
    from paperatlas.lab.profiler import get_project

    if not args.project and not args.lab_yaml:
        sys.exit("give --project (its registered lab.yaml) or --lab-yaml PATH")
    project_id = get_project(args.project).id if args.project else None
    upstream = read_lab_upstream(args.lab_yaml) if args.lab_yaml else None
    stats = discover_upstream(
        project_id, upstream=upstream, dry_run=args.dry_run, report=lambda stage, message, data=None: print(message)
    )
    _table(
        [vars(result) for result in stats.results],
        [("name", "source", 40), ("fetched", "read", 5), ("kept", "kept", 5), ("new", "new", 4), ("truncated", "more?", 6), ("error", "error", 50)],
    )
    print(f"\n{stats.fetched} read, {len(stats.kept)} kept" + (" (dry run: nothing stored)" if args.dry_run else f", {len(stats.stored)} stored"))
    for candidate in sorted(stats.kept, key=lambda c: -c.assessment.score)[: args.examples]:
        print(f"  + {candidate.assessment.score:4.1f}  {candidate.metadata.title[:100]}  [{candidate.origin}; {'; '.join(candidate.assessment.reasons)}]")
    by_reason: dict[str, list] = defaultdict(list)
    for candidate in sorted(stats.dropped, key=lambda c: -c.assessment.score):
        reason = next((r.split(":")[0] for r in candidate.assessment.reasons if r.startswith(("not this", "bug fix", "chore", "title not", "no performance"))), "score too low")
        by_reason[reason].append(candidate)
    for reason, items in sorted(by_reason.items(), key=lambda item: -len(item[1])):
        print(f"  dropped, {reason}: {len(items)}")
        for candidate in items[: max(1, args.examples // 4)]:
            print(f"    - {candidate.metadata.title[:100]}  [{candidate.origin}]")
    if stats.selected:
        print(f"\nNext to distill ({len(stats.selected)}): " + ", ".join(stats.selected))
    if args.json:
        def items(candidates: list) -> list[dict[str, Any]]:
            return [
                {"id": c.paper_id, "title": c.metadata.title, "origin": c.origin, "score": c.assessment.score, "reasons": c.assessment.reasons}
                for c in candidates
            ]

        result = {"results": [vars(r) for r in stats.results], "kept": items(stats.kept), "dropped": items(stats.dropped), "selected": stats.selected}
        with open(args.json, "w", encoding="utf-8") as handle:
            json.dump(result, handle, indent=2, default=str)
        print(f"\nreport written to {args.json}")


def cmd_distill(args: argparse.Namespace) -> None:
    from paperatlas.concepts.extraction.generate import run

    run(args)


def cmd_claims(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    if args.id:
        _print(service.get_claim(args.id))
        return
    result = service.list_claims(args.q, args.category, args.topic, True if args.testable else None, limit=args.limit)
    _table(result["items"], [("id", "id", 5), ("category", "category", 22), ("claimed_gain_pct", "gain%", 7), ("effort", "effort", 6), ("name", "concept", 60)])


def cmd_project(args: argparse.Namespace) -> None:
    from paperatlas.lab.profiler import get_project, project_dict, register_project

    if args.action == "add":
        project = register_project(args.path, args.name)
        print(f"registered project {project['name']} (id {project['id']}) from {project['repo_path']}")
    elif args.action == "profile":
        project = get_project(args.name or args.path)
        _print(register_project(project.repo_path, project.name))
    elif args.action == "roofline":
        from paperatlas.lab.costmodel import summarize
        from paperatlas.lab.profiler import measure_roofline

        project = get_project(args.name or args.path)
        roofline = measure_roofline(project.id, lambda stage, message, data=None, **kw: print(f"[{stage}] {message}", flush=True))
        print(summarize(roofline))
    else:
        from sqlalchemy import select

        from paperatlas.db.engine import session_scope
        from paperatlas.db.schema import Project

        with session_scope() as session:
            rows = [project_dict(p) for p in session.scalars(select(Project)).all()]
        _table(rows, [("id", "id", 4), ("name", "name", 20), ("repo_path", "path", 60)])


def cmd_match(args: argparse.Namespace) -> None:
    from paperatlas.lab.matcher import match_project

    ranked = match_project(_project_id(args.project), use_llm=not args.no_llm, explain_top=args.explain_top)
    print(f"matched {len(ranked)} claims; {sum(1 for r in ranked if not r['blockers'])} testable here")


def cmd_recommend(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    rows = service.recommendations(_project_id(args.project), args.limit, args.all)
    for row in rows:
        row["blockers"] = ", ".join(row["blockers"])
    _table(rows, [("rank", "#", 3), ("claim_id", "claim", 6), ("score", "score", 6), ("target_metric", "metric", 22), ("claimed_gain_pct", "gain%", 7), ("name", "concept", 48), ("blockers", "blockers", 30)])


def cmd_assets(args: argparse.Namespace) -> None:
    from paperatlas.lab.assets import backfill
    from paperatlas.lab.profiler import get_project
    from paperatlas.llm.client import build_default_llm_client

    project = get_project(args.project)
    llm = None if args.no_llm else build_default_llm_client()
    if llm is None and not args.no_llm:
        print("no LLM configured: classifying with keyword rules", flush=True)
    result = backfill(
        project.id, llm, force=args.force, every_claim=args.all, dry_run=args.dry_run, reprofile=args.reprofile,
        workers=args.workers, say=lambda line: print(line, flush=True),
    )
    caps = result["capabilities"]
    assumed = f" (assumed: {', '.join(caps['assumed'])})" if caps["assumed"] else ""
    print(
        f"\ncapabilities: {', '.join(f'{k}={caps[k]}' for k in ('architecture', 'draft_models', 'mtp_heads', 'offline_artifacts', 'calibration_data', 'max_context_tokens', 'trained_adapters', 'accelerator'))}{assumed}"
    )
    print(
        f"classified {result['classified']} claims ({result['sources']['llm']} by LLM, {result['sources']['rules']} by rules); "
        f"{result['needs_assets']} need assets {project.name} doesn't have"
    )
    verb = "would become" if args.dry_run else "became"
    print(
        f"testable: {result['testable_before']} → {result['testable_after']}; {len(result['newly_needs_assets'])} {verb} "
        f"'needs assets', {len(result['newly_testable'])} {verb} testable"
    )
    if result["by_category"]:
        print("newly needing assets, by category: " + ", ".join(f"{k} {v}" for k, v in result["by_category"].items()))
    print("\nexperiments:")
    rows = [
        {**row, "prescreen": "needs " + "; ".join(row["missing"]) if row["needs_assets"] else "ok"}
        for row in result["experiments"]
    ]
    _table(rows, [("experiment_id", "#", 4), ("claim_id", "claim", 6), ("status", "status", 17), ("verdict", "verdict", 14), ("prescreen", "pre-screen", 90)])
    if args.json:
        with open(args.json, "w", encoding="utf-8") as handle:
            json.dump(result, handle, indent=2, default=str)
        print(f"\nreport written to {args.json}")


def cmd_scan(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    triage = service.start_triage(
        _project_id(args.project),
        {"refresh_topics": args.refresh_topics, "per_topic": args.per_topic, "distill_limit": args.distill_limit, "use_llm": not args.no_llm},
    )
    print(f"research scan {triage['id']} queued")
    if args.inline:
        _drain()
        print(f"scan status: {service.get_triage(triage['id'])['status']}")


def cmd_pick(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    experiments = service.create_experiments(_project_id(args.project), args.claim_ids, args.triage, args.force, args.mode)
    for experiment in experiments:
        print(f"experiment {experiment['id']} created for claim {experiment['claim_id']}: {experiment['title']}")
    if args.inline:
        _drain()


def cmd_status(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    project_id = _project_id(args.project) if args.project else None
    rows = service.list_experiments(project_id, args.filter)
    _table(rows, [("id", "id", 4), ("status", "status", 18), ("gate", "gate", 12), ("verdict", "verdict", 14), ("median_delta_pct", "Δ%", 7), ("flag_name", "flag", 24), ("title", "concept", 40)])


def cmd_show(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    experiment = service.get_experiment(args.experiment)
    if not args.full:
        experiment.pop("claim", None)
        experiment["events"] = [f"[{e['stage']}] {e['message']}" for e in service.experiment_events(args.experiment)[-15:]]
    _print(experiment)


def cmd_gate(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    if args.gate_action in ("approve", "revise", "reject"):
        result = service.decide_spec(args.experiment, args.gate_action, _parse_sets(args.set) or None, args.comment)
    else:
        result = service.decide_merge(args.experiment, args.gate_action, args.comment)
    print(f"experiment {result['id']}: {result['status']}")
    if args.inline:
        _drain()


def cmd_control(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    result = service.cancel_experiment(args.experiment) if args.control == "cancel" else service.retry_experiment(args.experiment)
    print(f"experiment {result['id']}: {result['status']}")


def cmd_rerun(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    result = service.rerun_experiment(args.experiment, replan=args.replan, comment=args.comment)
    print(f"experiment {result['id']} re-runs #{args.experiment}: {result['status']}")


def cmd_watch(args: argparse.Namespace) -> None:
    from paperatlas.lab import service

    cursor = 0
    while True:
        for event in service.experiment_events(args.experiment, cursor):
            cursor = event["id"]
            print(f"{event['created_at'][11:19]} [{event['stage']}] {event['message']}", flush=True)
        status = service.experiment_status(args.experiment)
        if status in service.TERMINAL_STATUSES or status in service.GATE_OF_STATUS:
            print(f"status: {status}")
            return
        time.sleep(2)


def cmd_nightly_papers(args: argparse.Namespace) -> None:
    from paperatlas.r2e.manuscripts import command

    command(args)


def cmd_digest(args: argparse.Namespace) -> None:
    from paperatlas.r2e.digest import write_digest

    path = write_digest(_project_id(args.project), days=args.days)
    print(f"digest written to {path}")


def cmd_batch(args: argparse.Namespace) -> None:
    from datetime import datetime

    from paperatlas.lab.batch import run_batch

    def say(message: str) -> None:
        print(f"{datetime.now():%H:%M:%S} {message}", flush=True)

    run_batch(_project_id(args.project), limit=args.limit, poll_s=args.poll, say=say, current_engine_only=args.retest,
              parallel=args.parallel, min_likelihood=args.min_likelihood)


def cmd_application_run(args: argparse.Namespace) -> None:
    from pathlib import Path

    from paperatlas.lab.applications import ApplicationError, application_run

    try:
        _print(application_run(args.project, Path(args.evidence_dir), args.parallel, args.flag,
                               args.workload, args.metric, args.study_id))
    except ApplicationError as exc:
        sys.exit(f"application-run: {exc}")


def cmd_application_research(args: argparse.Namespace) -> None:
    from paperatlas.discovery.ranking import application_research

    _print(application_research(args.project))


def cmd_report(args: argparse.Namespace) -> None:
    from paperatlas.lab.report import rerender_report

    print(f"report written to {rerender_report(args.experiment)}")


def cmd_changes(args: argparse.Namespace) -> None:
    from paperatlas.lab.backfill import backfill_code_changes

    counts = backfill_code_changes(
        args.experiments or None, explain=not args.no_explain, use_llm=not args.no_llm, force=args.force,
        say=lambda line: print(line, flush=True),
    )
    print(
        f"{counts['experiments']} experiments: {counts['diffs']} diffs saved, {counts['explained']} results explained, "
        f"{counts['no_diff']} without a recoverable diff, {counts['skipped']} skipped (in progress)"
    )


def cmd_explain(args: argparse.Namespace) -> None:
    from paperatlas.r2e.explainers import backfill

    project_id = _project_id(args.project) if args.project else None
    result = backfill(
        project_id, args.claims, not args.no_papers, not args.no_topics, args.force, args.workers, maps=not args.no_maps,
        all_claims=args.all_claims,
    )
    print(
        f"explained {result['topics']} topics, {result['papers']} papers, {result['claims']} claims; "
        f"{result['maps']} concept maps"
    )


def cmd_visuals(args: argparse.Namespace) -> None:
    from paperatlas.r2e.visuals import visualize_claims

    result = visualize_claims(
        claim_ids=args.claim or None, paper_ids=args.paper or None, force=args.force, limit=args.limit, workers=args.workers
    )
    print(f"drew visual explanations for {result['claims']}/{result['requested']} claims")


def cmd_schedule(args: argparse.Namespace) -> None:
    from paperatlas.r2e.schedule import schedule, unschedule

    daily_options = {
        "--every-hours": args.every_hours,
        "--parallel": args.parallel,
        "--min-likelihood": args.min_likelihood,
        "--per-topic": args.per_topic,
        "--distill-limit": args.distill_limit,
    }
    if not args.daily and (used := [flag for flag, value in daily_options.items() if value is not None]):
        raise SystemExit(f"error: {', '.join(used)} only apply to the --daily run")
    if args.every_hours is not None and args.every_hours < 1:
        raise SystemExit("error: --every-hours must be at least 1")
    what = "daily run" if args.daily else "weekly scan"
    if args.remove:
        print(f"{what} removed" if unschedule(args.daily) else f"no {what} installed")
        return
    daily_args = [
        str(part)
        for flag, value in daily_options.items()
        if value is not None and flag != "--every-hours"
        for part in (flag, value)
    ]
    result = schedule(
        args.project, args.weekday, args.hour, install=args.install, daily=args.daily, minute=args.minute,
        every_hours=args.every_hours, daily_args=daily_args,
    )
    print(f"installed {result}" if args.install else result)


def cmd_daily(args: argparse.Namespace) -> None:
    from datetime import datetime

    from paperatlas.r2e.daily import run_daily

    def say(message: str) -> None:
        print(f"{datetime.now():%Y-%m-%d %H:%M:%S} {message}", flush=True)

    run_daily(args.project, parallel=args.parallel, min_likelihood=args.min_likelihood, per_topic=args.per_topic,
              distill_limit=args.distill_limit, say=say)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="paperatlas", description=__doc__.split("\n")[0])
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="command", required=True)

    db = sub.add_parser("db", help="database schema")
    db.add_argument("action", choices=["upgrade", "current"])
    db.set_defaults(func=cmd_db)

    services = sub.add_parser("services", help="run the microservices")
    services_sub = services.add_subparsers(dest="action", required=True)
    services_up = services_sub.add_parser("up", help="start gateway, research-api, lab-api and worker")
    services_up.add_argument("--only", nargs="+", choices=["gateway", "research", "lab", "worker"])
    services_up.add_argument("--host", default="127.0.0.1")
    services_up.add_argument("--reload", action="store_true")
    services_up.set_defaults(func=cmd_services)

    r2e = sub.add_parser("r2e", help="Research → Experiment")
    r2e_sub = r2e.add_subparsers(dest="r2e_command", required=True)

    worker = r2e_sub.add_parser("worker", help="run the job worker in the foreground")
    worker.add_argument("--concurrency", type=int, default=3)
    worker.add_argument("--once", action="store_true", help="drain the queue and exit")
    worker.set_defaults(func=cmd_worker)

    topics = r2e_sub.add_parser("topics", help="top trending topics")
    topics.add_argument("action", choices=["list", "refresh"], nargs="?", default="list")
    topics.add_argument("--all", action="store_true", help="include archived topics")
    topics.add_argument("--no-llm", action="store_true")
    topics.set_defaults(func=cmd_topics)

    discover = r2e_sub.add_parser("discover", help="rank papers per topic and fetch full text")
    discover.add_argument("--topic", action="append")
    discover.add_argument("--per-topic", type=int)
    discover.add_argument("--no-expand", action="store_true")
    discover.add_argument("--no-text", action="store_true")
    discover.add_argument("--project", help="also bring in this project's engineering sources (lab.yaml `upstream`)")
    discover.set_defaults(func=cmd_discover)

    upstream = r2e_sub.add_parser(
        "upstream",
        help="engineering sources: merged PRs, release notes and blog posts of a project's upstreams (new since "
        "the last run), filtered for performance changes",
    )
    upstream.add_argument("--project", help="registered project (its lab.yaml `upstream` section)")
    upstream.add_argument("--lab-yaml", help="read `upstream` from this lab.yaml instead (try a list before re-profiling)")
    upstream.add_argument("--dry-run", action="store_true", help="read and filter only: store nothing, keep the cursors")
    upstream.add_argument("--examples", type=int, default=12, help="kept / dropped titles to print")
    upstream.add_argument("--json", help="also write the full report to this JSON file")
    upstream.set_defaults(func=cmd_upstream)

    distill = r2e_sub.add_parser("distill", help="papers → concepts → claim cards")
    from paperatlas.concepts.extraction.generate import add_arguments

    add_arguments(distill)
    distill.set_defaults(func=cmd_distill)

    claims = r2e_sub.add_parser("claims", help="list / search claim cards")
    claims.add_argument("id", nargs="?", type=int)
    claims.add_argument("--q")
    claims.add_argument("--category")
    claims.add_argument("--topic")
    claims.add_argument("--testable", action="store_true")
    claims.add_argument("--limit", type=int, default=30)
    claims.set_defaults(func=cmd_claims)

    project = r2e_sub.add_parser("project", help="target projects")
    project.add_argument("action", choices=["add", "list", "profile", "roofline"])
    project.add_argument("path", nargs="?", help="repo path (add) or project name (profile)")
    project.add_argument("--name")
    project.set_defaults(func=cmd_project)

    match = r2e_sub.add_parser("match", help="score claims against a project")
    match.add_argument("--project", required=True)
    match.add_argument("--no-llm", action="store_true")
    match.add_argument("--explain-top", type=int, default=15, help="generate explainers for the top N")
    match.set_defaults(func=cmd_match)

    recommend = r2e_sub.add_parser("recommend", help="show recommendations for a project")
    recommend.add_argument("--project", required=True)
    recommend.add_argument("--limit", type=int, default=20)
    recommend.add_argument("--all", action="store_true", help="include blocked claims")
    recommend.set_defaults(func=cmd_recommend)

    assets = r2e_sub.add_parser(
        "assets",
        help="pre-screen claims for prerequisites the project lacks (trained drafters, offline artifacts, MoE…): "
        "classify, mark them 'needs assets' and report the effect",
    )
    assets.add_argument("--project", default="inference-lab")
    assets.add_argument("--reprofile", action="store_true", help="re-read lab.yaml first (its `capabilities`)")
    assets.add_argument("--all", action="store_true", help="classify every matched claim, not only testable and tested ones")
    assets.add_argument("--no-llm", action="store_true", help="keyword rules only")
    assets.add_argument("--force", action="store_true", help="re-classify claims that already have a stored result")
    assets.add_argument("--dry-run", action="store_true", help="report what would change; matches are not updated")
    assets.add_argument("--workers", type=int, default=3, help="LLM calls in parallel")
    assets.add_argument("--json", help="also write the report to this JSON file")
    assets.set_defaults(func=cmd_assets)

    scan = r2e_sub.add_parser("scan", help="topics → discover → distill → match (ends at Gate 1)")
    scan.add_argument("--project", required=True)
    scan.add_argument("--refresh-topics", action="store_true")
    scan.add_argument("--per-topic", type=int)
    scan.add_argument("--distill-limit", type=int, default=60)
    scan.add_argument("--no-llm", action="store_true")
    scan.add_argument("--inline", action="store_true", help="run now instead of waiting for the worker")
    scan.set_defaults(func=cmd_scan)

    pick = r2e_sub.add_parser("pick", help="Gate 1: pick claims to test")
    pick.add_argument("claim_ids", nargs="+", type=int)
    pick.add_argument("--project", required=True)
    pick.add_argument("--triage", type=int)
    pick.add_argument("--force", action="store_true")
    pick.add_argument("--mode", choices=["single", "bundle", "chain"], default="single",
                      help="bundle: include prerequisites in one experiment; chain: prerequisites first")
    pick.add_argument("--inline", action="store_true")
    pick.set_defaults(func=cmd_pick)

    status = r2e_sub.add_parser("status", help="experiments")
    status.add_argument("--project")
    status.add_argument("--filter", help="status, 'active' or 'needs_you'")
    status.set_defaults(func=cmd_status)

    show = r2e_sub.add_parser("show", help="experiment details")
    show.add_argument("experiment", type=int)
    show.add_argument("--full", action="store_true")
    show.set_defaults(func=cmd_show)

    for gate_action, help_text in [
        ("approve", "Gate 2: approve the spec (optionally --set field=value)"),
        ("revise", "Gate 2: ask for a revised spec (--comment required)"),
        ("reject", "Gate 2: reject the experiment"),
        ("merge", "Gate 3: merge the experiment branch"),
        ("drop", "Gate 3: drop the experiment branch"),
    ]:
        gate = r2e_sub.add_parser(gate_action, help=help_text)
        gate.add_argument("experiment", type=int)
        gate.add_argument("--comment")
        gate.add_argument("--inline", action="store_true")
        if gate_action == "approve":
            gate.add_argument("--set", action="append", metavar="FIELD=VALUE")
        gate.set_defaults(func=cmd_gate, gate_action=gate_action, set=None)

    for control in ("cancel", "retry"):
        command = r2e_sub.add_parser(control, help=f"{control} an experiment")
        command.add_argument("experiment", type=int)
        command.set_defaults(func=cmd_control, control=control)

    rerun = r2e_sub.add_parser("rerun", help="start a new experiment for the same claim on the current code")
    rerun.add_argument("experiment", type=int)
    rerun.add_argument("--replan", action="store_true", help="write a fresh spec from the paper instead of reusing it")
    rerun.add_argument("--comment", default=None)
    rerun.set_defaults(func=cmd_rerun)

    watch = r2e_sub.add_parser("watch", help="follow an experiment until its next gate")
    watch.add_argument("experiment", type=int)
    watch.set_defaults(func=cmd_watch)

    digest = r2e_sub.add_parser("digest", help="HTML digest of new testable claims and verdicts")
    digest.add_argument("--project", required=True)
    digest.add_argument("--days", type=int, default=7)
    digest.set_defaults(func=cmd_digest)

    papers = r2e_sub.add_parser("nightly-papers", help="author private research drafts and test their predictions")
    papers.add_argument("action", choices=("brief", "generate", "register", "run"))
    papers.add_argument("--night", type=date.fromisoformat, default=date.today(), help="local date (YYYY-MM-DD)")
    papers.add_argument("--submission", type=Path, help="reviewed edition JSON for register")
    papers.add_argument("--evidence-dir", type=Path,
                        default=application_evidence_dir(),
                        help="standalone application-run receipt directory")
    papers.set_defaults(func=cmd_nightly_papers)

    batch = r2e_sub.add_parser(
        "batch", help="run every claim testable on the project, one experiment at a time (auto-approves Gate 2)"
    )
    batch.add_argument("--project", required=True)
    batch.add_argument("--limit", type=int, default=None)
    batch.add_argument("--poll", type=float, default=20.0)
    batch.add_argument(
        "--parallel", type=int, default=1,
        help="experiments in flight at once (builds run side by side; GPU benchmarks still take turns)",
    )
    batch.add_argument(
        "--min-likelihood", choices=["likely", "marginal", "unknown"], default="unknown",
        help="only claims the cost model rates at least this likely to gain here",
    )
    batch.add_argument(
        "--retest", action="store_true",
        help="also re-run claims whose experiments predate the engine's last change (hardware, models or stack in lab.yaml)",
    )
    batch.set_defaults(func=cmd_batch)

    apps = r2e_sub.add_parser("application-run", help="request reviewed A/B trials from independent CPU applications")
    apps.add_argument("--project", action="append", required=True, help="registered application (repeatable)")
    apps.add_argument("--evidence-dir", required=True, help="shared absolute path for durable dispatch receipts")
    apps.add_argument("--parallel", type=int, choices=(1, 2), default=2)
    apps.add_argument("--flag", help="specific reviewed flag (requires --workload and --metric)")
    apps.add_argument("--workload")
    apps.add_argument("--metric")
    apps.add_argument("--study-id", help="idempotency key for an explicitly requested follow-up trial")
    apps.set_defaults(func=cmd_application_run)

    intake = r2e_sub.add_parser("application-research", help="search one application's topical literature and rank claims for review")
    intake.add_argument("--project", required=True)
    intake.set_defaults(func=cmd_application_research)

    report = r2e_sub.add_parser("report", help="re-render an experiment's HTML report from stored results")
    report.add_argument("experiment", type=int)
    report.set_defaults(func=cmd_report)

    code = r2e_sub.add_parser(
        "changes",
        help="save experiments' diffs from git and explain their results from the code change (backfill)",
    )
    code.add_argument("experiments", type=int, nargs="*", help="experiment ids (default: all)")
    code.add_argument("--no-explain", action="store_true", help="only save the diffs")
    code.add_argument("--no-llm", action="store_true", help="rule-based explanations (no LLM calls)")
    code.add_argument("--force", action="store_true", help="re-save diffs and regenerate explanations that exist")
    code.set_defaults(func=cmd_changes)

    explain = r2e_sub.add_parser("explain", help="generate plain-language explainers + diagrams")
    explain.add_argument("--project", help="also explain the top claims for this project")
    explain.add_argument("--claims", type=int, default=25, help="top N recommendations to explain")
    explain.add_argument("--all-claims", action="store_true", help="every claim matched to the project (all cards)")
    explain.add_argument("--no-papers", action="store_true")
    explain.add_argument("--no-topics", action="store_true")
    explain.add_argument("--no-maps", action="store_true", help="skip concept maps (links between a paper's concepts)")
    explain.add_argument("--force", action="store_true", help="regenerate existing explainers")
    explain.add_argument("--workers", type=int, default=4)
    explain.set_defaults(func=cmd_explain)

    visuals = r2e_sub.add_parser(
        "visuals", help="draw visual explanations of claims (systems infographic + step-by-step intuition)"
    )
    visuals.add_argument("--claim", type=int, action="append", help="claim id (repeatable; default: claims without visuals)")
    visuals.add_argument("--paper", action="append", help="paper id (repeatable)")
    visuals.add_argument("--force", action="store_true", help="redraw existing visuals")
    visuals.add_argument("--limit", type=int, default=200)
    visuals.add_argument("--workers", type=int, default=3)
    visuals.set_defaults(func=cmd_visuals)

    weekly = r2e_sub.add_parser(
        "schedule", help="weekly scan + digest, or --daily run, via launchd (prints the plist unless --install)"
    )
    weekly.add_argument("--project", default="inference-lab")
    weekly.add_argument("--weekday", type=int, default=1, help="0=Sunday … 6=Saturday")
    weekly.add_argument("--hour", type=int, default=8)
    weekly.add_argument("--minute", type=int, default=0)
    weekly.add_argument("--daily", action="store_true", help="every day: `r2e daily` (new papers → experiments)")
    weekly.add_argument("--every-hours", type=int, help="with --daily: run every N hours instead of at --hour")
    weekly.add_argument("--parallel", type=int, help="with --daily: experiments at a time for a batch it starts")
    weekly.add_argument("--min-likelihood", choices=["likely", "marginal", "unknown", "unlikely"],
                        help="with --daily: least likely claims its batch tests")
    weekly.add_argument("--per-topic", type=int, help="with --daily: papers kept per topic in each scan")
    weekly.add_argument("--distill-limit", type=int, help="with --daily: papers distilled per scan")
    weekly.add_argument("--install", action="store_true")
    weekly.add_argument("--remove", action="store_true")
    weekly.set_defaults(func=cmd_schedule)

    daily = r2e_sub.add_parser(
        "daily", help="new papers → claim cards → experiments: scan, explain, and start a batch unless one is running"
    )
    daily.add_argument("--project", default="inference-lab")
    daily.add_argument("--parallel", type=int, default=3, help="experiments at a time for a batch it starts")
    daily.add_argument("--min-likelihood", default="marginal", choices=["likely", "marginal", "unknown", "unlikely"])
    daily.add_argument("--per-topic", type=int)
    daily.add_argument("--distill-limit", type=int, default=60)
    daily.set_defaults(func=cmd_daily)
    return parser


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    configure_logging(logging.DEBUG if args.verbose else logging.INFO)
    from paperatlas.lab.service import ServiceError

    try:
        args.func(args)
    except ServiceError as exc:
        print(f"error: {exc}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
