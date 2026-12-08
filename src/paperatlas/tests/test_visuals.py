from paperatlas.concepts.extraction.models import PaperMetadata
from paperatlas.db.store import PaperStore
from paperatlas.distill.extractor import ClaimExtractor
from paperatlas.distill.pipeline import DistillPipeline
from paperatlas.r2e.visuals import clean_visuals, complete_glossary, find_acronyms, generate_visuals
from paperatlas.tests.conftest import FakeLLM, concept


def test_find_acronyms_keeps_abbreviations_and_skips_names():
    words = find_acronyms(["The KV cache of LLMs on a GPU", "MoE and LoRA beat PyTorch on H100 with FLOPs", "OK, Qwen3"])
    assert words == ["KV", "LLM", "GPU", "MoE", "LoRA", "FLOPs"]


def test_clean_visuals_clamps_scenes_and_keeps_only_known_surrounding_claims():
    visuals = clean_visuals(
        {
            "systems": {"panels": [{"heading": "Draft", "body": "b", "diagram": {"nodes": []}, "callouts": []}]},
            "intuition": {
                "scenes": [
                    {
                        "title": "Fill",
                        "narration": "n",
                        "aha": "a",
                        "visual": {"type": "hologram", "caption": "c", "unit": None, "items": [{"label": "x", "value": 3, "group": None, "highlight": False, "note": None}, {"label": ""}]},
                    },
                    {"title": "Grid", "narration": "n", "aha": "a", "visual": {"type": "grid", "items": [{"label": "c", "value": 7}]}},
                ]
            },
            "surrounding": [{"claim_id": 2, "how_it_connects": "feeds it"}, {"claim_id": 99, "how_it_connects": "made up"}],
            "glossary": [],
        },
        sibling_ids={2},
    )
    first, grid = visuals["intuition"]["scenes"]
    assert first["visual"]["type"] == "pipeline" and len(first["visual"]["items"]) == 1
    assert grid["visual"]["items"][0]["value"] == 1.0
    assert visuals["systems"]["panels"][0]["diagram"] is None
    assert visuals["surrounding"] == [{"claim_id": 2, "how_it_connects": "feeds it"}]


def test_complete_glossary_defines_every_abbreviation():
    visuals = clean_visuals(
        {"systems": {"tagline": "Reuses the KV cache so TTFT drops; ZQX helps."}, "glossary": [{"term": "KV", "full_form": "Key-Value", "meaning": "cache"}]},
        set(),
    )
    llm = FakeLLM({"visual_terms": {"terms": [{"term": "ZQX", "full_form": "Zero Queue eXchange", "meaning": "made up"}, {"term": "GPU", "full_form": "x", "meaning": "y"}]}})
    glossary = complete_glossary(visuals, llm, "context")["glossary"]
    assert [entry["term"] for entry in glossary] == ["KV", "TTFT", "ZQX"]
    assert glossary[1]["full_form"] == "Time To First Token"


VISUALS = {
    "systems": {
        "title": "Draft then verify",
        "tagline": "A small model drafts tokens the LLM checks in one pass.",
        "analogy": {"software_concept": "CPU branch prediction", "explanation": "Guess ahead, roll back on a miss."},
        "panels": [
            {
                "heading": "Draft",
                "body": "The draft model guesses.",
                "diagram": {
                    "title": "d",
                    "nodes": [{"id": "a", "label": "Prompt", "kind": "input", "highlight": False}, {"id": "b", "label": "Draft", "kind": "model", "highlight": True}],
                    "edges": [{"from": "a", "to": "b", "label": None, "style": "normal"}],
                },
                "callouts": ["cheap"],
            }
        ],
        "comparison": {"before_label": "One token per pass", "after_label": "Several per pass", "rows": [{"aspect": "Passes", "before": "N", "after": "N/3"}]},
        "numbers": [{"value": "2.0x", "label": "decode throughput"}],
        "takeaway": "Verification is parallel, generation is not.",
    },
    "intuition": {
        "question": "Why is generating text slow?",
        "scenes": [
            {
                "title": "One at a time",
                "narration": "Each token waits for the previous one.",
                "visual": {"type": "tokens", "caption": "illustrative", "unit": None, "items": [{"label": "The", "value": None, "group": "output", "highlight": False, "note": None}]},
                "aha": "Sequential.",
            }
        ],
        "summary": "Guess cheaply, check in bulk.",
    },
    "surrounding": [],
    "glossary": [{"term": "LLM", "full_form": "Large Language Model", "meaning": "Predicts the next token."}],
}


def test_visuals_are_queued_after_distill_and_use_surrounding_claims(db):
    from sqlalchemy import select

    from paperatlas.db.engine import session_scope
    from paperatlas.db.schema import Claim, Job
    from paperatlas.lab.service import get_claim
    from paperatlas.services.worker import HANDLERS

    PaperStore().upsert(PaperMetadata(title="Drafts", abstract="We draft tokens. " * 30, arxiv_id="2611.00001", source="arxiv"))
    seen = {}

    def visuals(user):
        seen["material"] = user
        sibling = int(user.split("Surrounding claims from the same paper:\n- #")[1].split(" ")[0])
        return {**VISUALS, "surrounding": [{"claim_id": sibling, "how_it_connects": "trains the drafter"}]}

    llm = FakeLLM(
        {
            "paper_distillation": {"paper_summary": "s", "concepts": [concept("Speculative drafting"), concept("Drafter training", requires_training=True)]},
            "claim_visuals": visuals,
        }
    )
    stats = DistillPipeline(extractor=ClaimExtractor(llm)).run(limit=5)
    with session_scope() as session:
        job = session.get(Job, stats.visuals_job_id)
        assert job.kind == "visuals" and sorted(job.payload["claim_ids"]) == sorted(stats.claim_ids)
        first = session.scalar(select(Claim.id).order_by(Claim.id))
    assert "visuals" in HANDLERS

    result = generate_visuals(first, llm)
    assert "Drafter training" in seen["material"] and "Speculative drafting" in seen["material"].split("Surrounding")[0]
    assert result["surrounding"][0]["how_it_connects"] == "trains the drafter"
    assert {entry["term"] for entry in result["glossary"]} >= {"LLM", "CPU"}
    assert result["model"] == "fake" and result["version"] == 1
    assert get_claim(first)["visuals"]["systems"]["title"] == "Draft then verify"
    assert generate_visuals(first, FakeLLM({})) == result  # cached unless forced


def test_clean_visuals_drops_step_numbers_and_cuts_long_text_at_a_word():
    visuals = clean_visuals(
        {"systems": {"panels": [{"heading": "3. Fit each candidate", "body": "word " * 200, "diagram": {}, "callouts": []}]}, "intuition": {"scenes": [{"title": "Step 2: Guess", "visual": {}}]}},
        set(),
    )
    panel = visuals["systems"]["panels"][0]
    assert panel["heading"] == "Fit each candidate" and visuals["intuition"]["scenes"][0]["title"] == "Guess"
    assert panel["body"].endswith("word…") and len(panel["body"]) <= 700
