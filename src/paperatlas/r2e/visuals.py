"""Visual explanations of a claim for software engineers new to ML, in two complementary styles.

- systems: an infographic in the spirit of system-design explainers (ByteByteGo-like) — numbered panels of
  boxes and arrows, a before/after comparison, a software-engineering analogy and one takeaway.
- intuition: a step-by-step visual story in the spirit of 3Blue1Brown — start from a question, build the idea
  in small animated scenes (each one visual + narration + an "aha"), end with the big picture.

Both are original explanations grounded in the paper; the UI renders them (web/src/components/VisualExplainer.tsx).
They are generated per claim (project-independent) by the `visuals` job, with the surrounding claims of the
same paper as context, and stored on `research.claims.visuals`. Every abbreviation used is defined in the glossary.
"""

from __future__ import annotations

import logging
import re
from datetime import UTC, datetime
from typing import Any, Callable, Iterable, Optional

from sqlalchemy import or_, select, update

from paperatlas.db.engine import session_scope
from paperatlas.db.schema import Claim, Concept, ConceptLink, Paper
from paperatlas.llm.client import LLMClient
from paperatlas.r2e.explainers import DIAGRAM_SCHEMA, _require_llm, _run_all, _stamp, clean_diagram, evidence_window

logger = logging.getLogger(__name__)

VISUALS_VERSION = 1
SCENE_TYPES = ["pipeline", "bars", "timeline", "grid", "tokens", "number_line"]
MAX_PANELS = 4
MAX_SCENES = 6
MAX_ITEMS = 16
MAX_SIBLINGS = 6


def _nullable(kind: str) -> dict:
    return {"type": [kind, "null"]}


def _obj(properties: dict) -> dict:
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


_STRS = {"type": "array", "items": {"type": "string"}}

SCENE_VISUAL_SCHEMA = _obj(
    {
        "type": {"type": "string", "enum": SCENE_TYPES},
        "caption": {"type": "string"},
        "unit": _nullable("string"),
        "items": {
            "type": "array",
            "items": _obj(
                {
                    "label": {"type": "string"},
                    "value": _nullable("number"),
                    "group": _nullable("string"),
                    "highlight": {"type": "boolean"},
                    "note": _nullable("string"),
                }
            ),
        },
    }
)

VISUALS_SCHEMA = _obj(
    {
        "systems": _obj(
            {
                "title": {"type": "string"},
                "tagline": {"type": "string"},
                "analogy": _obj({"software_concept": {"type": "string"}, "explanation": {"type": "string"}}),
                "panels": {
                    "type": "array",
                    "items": _obj(
                        {
                            "heading": {"type": "string"},
                            "body": {"type": "string"},
                            "diagram": DIAGRAM_SCHEMA,
                            "callouts": _STRS,
                        }
                    ),
                },
                "comparison": _obj(
                    {
                        "before_label": {"type": "string"},
                        "after_label": {"type": "string"},
                        "rows": {
                            "type": "array",
                            "items": _obj({"aspect": {"type": "string"}, "before": {"type": "string"}, "after": {"type": "string"}}),
                        },
                    }
                ),
                "numbers": {"type": "array", "items": _obj({"value": {"type": "string"}, "label": {"type": "string"}})},
                "takeaway": {"type": "string"},
            }
        ),
        "intuition": _obj(
            {
                "question": {"type": "string"},
                "scenes": {
                    "type": "array",
                    "items": _obj(
                        {
                            "title": {"type": "string"},
                            "narration": {"type": "string"},
                            "visual": SCENE_VISUAL_SCHEMA,
                            "aha": {"type": "string"},
                        }
                    ),
                },
                "summary": {"type": "string"},
            }
        ),
        "surrounding": {
            "type": "array",
            "items": _obj({"claim_id": {"type": "integer"}, "how_it_connects": {"type": "string"}}),
        },
        "glossary": {
            "type": "array",
            "items": _obj({"term": {"type": "string"}, "full_form": {"type": "string"}, "meaning": {"type": "string"}}),
        },
    }
)

TERMS_SCHEMA = _obj(
    {
        "terms": {
            "type": "array",
            "items": _obj({"term": {"type": "string"}, "full_form": {"type": "string"}, "meaning": {"type": "string"}}),
        }
    }
)

VISUALS_SYSTEM = f"""You turn one research claim into two visual explanations for a software engineer who knows
backend systems (queues, caches, APIs, databases, load balancers, threads) but NOT machine learning.
Make the idea self-explanatory: no step may rely on knowledge the reader doesn't have.

1. systems — an infographic in the style of a system-design explainer:
   - title (at most 8 words), tagline (one sentence: what it does and why it matters).
   - analogy: the closest software-engineering concept (e.g. "CPU branch prediction", "write-back cache",
     "request batching") and one or two sentences mapping each part of the ML idea onto it, and where it breaks.
   - panels: 2-{MAX_PANELS} numbered panels that walk through the mechanism in order. Each has a heading (at most
     6 words), body (1-2 sentences), a small left-to-right diagram (3-6 nodes, labels at most 4 words; kind is one
     of input, model, step, decision, memory, output, hardware, data; highlight=true on what the technique adds or
     changes; edge style 'loop' for at most one feedback edge, 'skip' for a shortcut, else 'normal'), and 0-2
     callouts (short notes pointing at a detail, e.g. "this is where time goes").
   - comparison: the standard approach (before_label) vs with the technique (after_label), 3-5 rows of aspect /
     before / after, each cell at most 8 words.
   - numbers: 1-3 key numbers from the paper (value exactly as reported, label at most 6 words).
   - takeaway: one sentence the reader should remember.
2. intuition — a visual story that builds understanding from scratch, one idea at a time:
   - question: the curious question that motivates the idea (one sentence).
   - scenes: 3-{MAX_SCENES} scenes. Each scene adds exactly one idea: title (at most 6 words), narration (2-3 plain
     sentences that describe what the picture shows as it animates), visual, and aha (the one-line insight).
     visual.type is one of:
       pipeline    — items are stages in order (label); group 'before' or 'after' for two rows; highlight = changed stage.
       bars        — items compare quantities (label, value); unit set; highlight = the one to look at.
       timeline    — items are work segments (label, value = duration in relative units) in lanes (group = lane name,
                     e.g. 'standard' and 'with technique'), in time order within a lane.
       grid        — items are cells of a small matrix or memory layout (label, group = row name, value 0-1 =
                     intensity/fill); highlight = cells that matter.
       tokens      — items are a sequence of tokens/words/requests appearing one by one (label); group is the role
                     (e.g. 'draft', 'accepted', 'rejected', 'prompt', 'output'); highlight = the interesting ones.
       number_line — items are points on one axis (label, value), unit set; e.g. baseline vs claimed result.
     Use 3-{MAX_ITEMS} items. Prefer illustrative toy values over vague words, but label them as illustrative in
     the caption unless they are the paper's numbers. caption: one short line under the picture.
   - summary: how the scenes fit together (1-2 sentences).
3. surrounding: for each listed surrounding claim from the same paper that helps understand this one, its claim_id
   and how it connects (one sentence, e.g. "provides the draft model this step verifies"). Skip unrelated ones.
4. glossary: EVERY abbreviation or acronym you use anywhere (e.g. KV, LLM, GPU, TTFT) and every ML term a backend
   engineer wouldn't know (e.g. token, logits, attention): term, full_form (expanded abbreviation, or the term itself
   for non-abbreviations), meaning (one plain sentence).
Use only the material provided; copy numbers exactly; write 'not reported' when something is missing. No hype,
no emojis."""

TERMS_SYSTEM = """Define each abbreviation for a software engineer new to machine learning, as used in the given
context: term (unchanged), full_form (the expansion), meaning (one plain sentence). Skip a term only if it is not
an abbreviation."""

# Common abbreviations, so the glossary always covers them even when the model forgets one.
KNOWN_TERMS: dict[str, tuple[str, str]] = {
    "AI": ("Artificial Intelligence", "Software that performs tasks that normally need human judgement."),
    "ML": ("Machine Learning", "Programs that learn behaviour from data instead of hand-written rules."),
    "LLM": ("Large Language Model", "A neural network trained on lots of text that predicts the next token."),
    "NLP": ("Natural Language Processing", "Techniques that let computers work with human language."),
    "GPU": ("Graphics Processing Unit", "A processor with thousands of small cores that run the same math in parallel."),
    "CPU": ("Central Processing Unit", "The general-purpose processor that runs most program logic."),
    "TPU": ("Tensor Processing Unit", "Google's chip specialised for neural-network math."),
    "NPU": ("Neural Processing Unit", "A chip block specialised for neural-network math."),
    "KV": ("Key-Value (cache)", "Stored attention keys and values of earlier tokens, reused so they aren't recomputed."),
    "TTFT": ("Time To First Token", "How long a user waits before the first word of the answer appears."),
    "TPOT": ("Time Per Output Token", "Average time to produce each next token after the first."),
    "ITL": ("Inter-Token Latency", "The gap between two consecutive output tokens."),
    "MoE": ("Mixture of Experts", "A model with many sub-networks where a router sends each token to only a few."),
    "LoRA": ("Low-Rank Adaptation", "A cheap way to fine-tune a model by training small add-on matrices."),
    "FP32": ("32-bit Floating Point", "Standard single-precision numbers."),
    "FP16": ("16-bit Floating Point", "Half-precision numbers: half the memory of FP32, slightly less precise."),
    "BF16": ("Brain Floating Point 16", "A 16-bit number format with FP32's range but less precision."),
    "FP8": ("8-bit Floating Point", "Very small floating-point numbers used to save memory and bandwidth."),
    "INT8": ("8-bit Integer", "Whole numbers in 8 bits; used to store quantized model weights."),
    "INT4": ("4-bit Integer", "Whole numbers in 4 bits; aggressive quantization of model weights."),
    "SLO": ("Service Level Objective", "A target such as 'p99 latency under 200 ms'."),
    "QPS": ("Queries Per Second", "Request throughput."),
    "RPS": ("Requests Per Second", "Request throughput."),
    "API": ("Application Programming Interface", "The contract a program exposes for others to call."),
    "CUDA": ("Compute Unified Device Architecture", "NVIDIA's platform for programming its GPUs."),
    "MPS": ("Metal Performance Shaders", "Apple's GPU compute framework, used by PyTorch on Macs."),
    "HBM": ("High Bandwidth Memory", "Fast memory stacked next to a GPU; its bandwidth often limits LLM speed."),
    "SRAM": ("Static Random-Access Memory", "Tiny, very fast on-chip memory (caches, GPU shared memory)."),
    "DRAM": ("Dynamic Random-Access Memory", "Main memory: large but slower than on-chip SRAM."),
    "FLOP": ("Floating-Point Operation", "One multiply or add on floating-point numbers."),
    "FLOPs": ("Floating-Point Operations", "A count of multiplies/adds, used to measure compute cost."),
    "FLOPS": ("Floating-Point Operations Per Second", "Compute speed of a processor."),
    "MLP": ("Multi-Layer Perceptron", "Stacked fully connected layers; the 'feed-forward' block of a transformer."),
    "FFN": ("Feed-Forward Network", "The per-token MLP block inside each transformer layer."),
    "RAG": ("Retrieval-Augmented Generation", "Look up relevant documents first, then let the model answer with them."),
    "RLHF": ("Reinforcement Learning from Human Feedback", "Tuning a model with rewards learned from human preferences."),
    "SFT": ("Supervised Fine-Tuning", "Further training a model on labelled input/output examples."),
    "MHA": ("Multi-Head Attention", "Attention computed several times in parallel with different learned views."),
    "GQA": ("Grouped-Query Attention", "Attention where groups of query heads share keys/values, shrinking the KV cache."),
    "MQA": ("Multi-Query Attention", "Attention where all query heads share one set of keys/values."),
    "MLA": ("Multi-head Latent Attention", "Attention that stores a compressed latent instead of full keys/values."),
    "RoPE": ("Rotary Position Embedding", "Encodes token positions by rotating query/key vectors."),
    "SIMD": ("Single Instruction, Multiple Data", "One instruction applied to many values at once."),
    "TP": ("Tensor Parallelism", "Splitting each layer's matrices across several GPUs."),
    "PP": ("Pipeline Parallelism", "Placing different layers on different GPUs, like an assembly line."),
    "DP": ("Data Parallelism", "Running copies of the model on different inputs."),
    "EP": ("Expert Parallelism", "Placing MoE experts on different GPUs."),
    "NCCL": ("NVIDIA Collective Communications Library", "Library for fast data exchange between GPUs."),
    "RDMA": ("Remote Direct Memory Access", "Reading another machine's memory over the network without its CPU."),
    "OOM": ("Out Of Memory", "The process ran out of memory and failed."),
    "PPL": ("Perplexity", "How surprised a model is by text; lower means better predictions."),
    "MMLU": ("Massive Multitask Language Understanding", "A multiple-choice benchmark across 57 subjects."),
    "BLEU": ("Bilingual Evaluation Understudy", "A score of word overlap between generated and reference text."),
    "ROUGE": ("Recall-Oriented Understudy for Gisting Evaluation", "A word-overlap score used for summaries."),
    "CNN": ("Convolutional Neural Network", "A network that slides small filters over images or sequences."),
    "RNN": ("Recurrent Neural Network", "A network that processes a sequence one step at a time with a memory."),
    "SGD": ("Stochastic Gradient Descent", "Training by repeatedly nudging weights to reduce error on small batches."),
    "KL": ("Kullback-Leibler (divergence)", "A measure of how different two probability distributions are."),
    "MSE": ("Mean Squared Error", "Average of squared differences between prediction and target."),
    "ReLU": ("Rectified Linear Unit", "An activation function: max(0, x)."),
    "GELU": ("Gaussian Error Linear Unit", "A smooth activation function used in transformers."),
    "ViT": ("Vision Transformer", "A transformer that reads an image as a sequence of patches."),
    "VLM": ("Vision-Language Model", "A model that takes images and text together."),
    "SSD": ("Solid-State Drive", "Flash storage: much slower than RAM, much faster than disks."),
    "IO": ("Input/Output", "Moving data to or from storage, network or devices."),
    "P99": ("99th Percentile", "The value 99% of requests are faster than; a tail-latency measure."),
    "SM": ("Streaming Multiprocessor", "One of the compute blocks a GPU is built from."),
    "ANN": ("Approximate Nearest Neighbour", "Fast search for similar vectors that trades a little accuracy for speed."),
    "BM25": ("Best Matching 25", "A classic keyword-relevance ranking formula used by search engines."),
}

_ACRONYM = re.compile(r"\b[A-Za-z][A-Za-z0-9]{1,6}\b")
_NOT_ACRONYMS = {"OK", "ID", "IDs", "URL", "VS", "II", "III", "IV", "TL", "DR", "TLDR", "AM", "PM"}


def _is_acronym(word: str) -> bool:
    capitals = sum(ch.isupper() for ch in word)
    if capitals < 2 or word in _NOT_ACRONYMS:
        return False
    if word.isupper() or word.rstrip("s").isupper():
        return True
    # mixed-case abbreviations such as MoE, LoRA, vLLM, RoPE: short with most letters capitalised
    return len(word) <= 5 and capitals * 2 >= len(word) - sum(ch.isdigit() for ch in word)


def _singular(term: str) -> str:
    """LLMs → LLM, FLOPs stays FLOPs (it has its own definition)."""
    return term[:-1] if term.endswith("s") and term not in KNOWN_TERMS and _is_acronym(term[:-1]) else term


def find_acronyms(texts: Iterable[str]) -> list[str]:
    """Abbreviations in reading order (KV, LLM, MoE, FP8…), without duplicates."""
    seen: dict[str, None] = {}
    for text in texts:
        for word in _ACRONYM.findall(text or ""):
            if _is_acronym(word):
                seen.setdefault(_singular(word), None)
    return list(seen)


def _strings(value: Any) -> Iterable[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, item in value.items():
            if key not in ("id", "from", "to", "kind", "style", "type", "group", "glossary", "surrounding"):
                yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)


def _text(value: Any, limit: int) -> str:
    """Whitespace-normalised text; cut at a word boundary with an ellipsis when longer than `limit`."""
    text = " ".join(str(value or "").split())
    if len(text) <= limit:
        return text
    cut = text[: limit - 1].rsplit(" ", 1)[0].rstrip(",;:")
    return f"{cut}…"


_STEP_NUMBER = re.compile(r"^\s*(?:step\s*)?\d+\s*[.):–-]\s*", re.IGNORECASE)


def _heading(value: Any, limit: int) -> str:
    """A heading without the step number the UI already draws ("3. Fit…" → "Fit…")."""
    return _text(_STEP_NUMBER.sub("", str(value or "")), limit)


def _number(value: Any) -> Optional[float]:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def clean_scene_visual(visual: dict[str, Any]) -> dict[str, Any]:
    kind = visual.get("type") if visual.get("type") in SCENE_TYPES else "pipeline"
    items = []
    for item in (visual.get("items") or [])[:MAX_ITEMS]:
        label = _text(item.get("label"), 40)
        if not label:
            continue
        value = _number(item.get("value"))
        if kind == "grid" and value is not None:
            value = min(1.0, max(0.0, value))
        if kind in ("bars", "timeline") and value is not None:
            value = max(0.0, value)
        items.append(
            {
                "label": label,
                "value": value,
                "group": _text(item.get("group"), 24) or None,
                "highlight": bool(item.get("highlight")),
                "note": _text(item.get("note"), 80) or None,
            }
        )
    return {"type": kind, "caption": _text(visual.get("caption"), 160), "unit": _text(visual.get("unit"), 16) or None, "items": items}


def clean_glossary(entries: Iterable[dict[str, Any]]) -> list[dict[str, str]]:
    result: dict[str, dict[str, str]] = {}
    for entry in entries:
        term = _text(entry.get("term"), 40)
        meaning = _text(entry.get("meaning"), 240)
        if not term or not meaning or term.lower() in {key.lower() for key in result}:
            continue
        result[term] = {"term": term, "full_form": _text(entry.get("full_form"), 80) or term, "meaning": meaning}
    return list(result.values())


def clean_visuals(payload: dict[str, Any], sibling_ids: set[int]) -> dict[str, Any]:
    systems = payload.get("systems") or {}
    panels = []
    for panel in (systems.get("panels") or [])[:MAX_PANELS]:
        diagram = clean_diagram(panel.get("diagram") or {})
        panels.append(
            {
                "heading": _heading(panel.get("heading"), 60),
                "body": _text(panel.get("body"), 700),
                "diagram": diagram if diagram["nodes"] else None,
                "callouts": [_text(c, 120) for c in (panel.get("callouts") or [])[:2] if _text(c, 120)],
            }
        )
    comparison = systems.get("comparison") or {}
    intuition = payload.get("intuition") or {}
    scenes = [
        {
            "title": _heading(scene.get("title"), 60),
            "narration": _text(scene.get("narration"), 600),
            "visual": clean_scene_visual(scene.get("visual") or {}),
            "aha": _text(scene.get("aha"), 200),
        }
        for scene in (intuition.get("scenes") or [])[:MAX_SCENES]
    ]
    surrounding, seen = [], set()
    for entry in payload.get("surrounding") or []:
        claim_id = entry.get("claim_id")
        if claim_id in sibling_ids and claim_id not in seen:
            seen.add(claim_id)
            surrounding.append({"claim_id": claim_id, "how_it_connects": _text(entry.get("how_it_connects"), 200)})
    analogy = systems.get("analogy") or {}
    return {
        "version": VISUALS_VERSION,
        "systems": {
            "title": _text(systems.get("title"), 80),
            "tagline": _text(systems.get("tagline"), 240),
            "analogy": {
                "software_concept": _text(analogy.get("software_concept"), 80),
                "explanation": _text(analogy.get("explanation"), 500),
            },
            "panels": panels,
            "comparison": {
                "before_label": _text(comparison.get("before_label"), 40) or "Standard approach",
                "after_label": _text(comparison.get("after_label"), 40) or "With the technique",
                "rows": [
                    {"aspect": _text(r.get("aspect"), 40), "before": _text(r.get("before"), 80), "after": _text(r.get("after"), 80)}
                    for r in (comparison.get("rows") or [])[:5]
                ],
            },
            "numbers": [
                {"value": _text(n.get("value"), 24), "label": _text(n.get("label"), 60)} for n in (systems.get("numbers") or [])[:3]
            ],
            "takeaway": _text(systems.get("takeaway"), 300),
        },
        "intuition": {
            "question": _text(intuition.get("question"), 240),
            "scenes": scenes,
            "summary": _text(intuition.get("summary"), 400),
        },
        "surrounding": surrounding,
        "glossary": clean_glossary(payload.get("glossary") or []),
    }


def complete_glossary(visuals: dict[str, Any], llm: Optional[LLMClient], context: str) -> dict[str, Any]:
    """Make sure every abbreviation in the visuals is defined: built-in definitions first, then one LLM call."""
    glossary = visuals["glossary"]
    defined = {_singular(entry["term"]).lower() for entry in glossary}
    missing = [term for term in find_acronyms(_strings({k: v for k, v in visuals.items() if k != "glossary"})) if term.lower() not in defined]
    unknown = []
    for term in missing:
        known = KNOWN_TERMS.get(term) or KNOWN_TERMS.get(term.upper())
        if known:
            glossary.append({"term": term, "full_form": known[0], "meaning": known[1]})
        else:
            unknown.append(term)
    if unknown and llm is not None:
        try:
            answer = llm.generate_json(TERMS_SYSTEM, f"Terms: {unknown}\nContext:\n{context[:3000]}", "visual_terms", TERMS_SCHEMA)
            wanted = {term.lower() for term in unknown}
            glossary.extend(e for e in clean_glossary(answer.get("terms") or []) if e["term"].lower() in wanted)
        except Exception as exc:  # noqa: BLE001 - the visuals are still useful without these definitions
            logger.warning("Defining terms %s failed: %s", unknown, exc)
    visuals["glossary"] = clean_glossary(glossary)
    return visuals


# ---- context ------------------------------------------------------------------------------


def surrounding_claims(session, claim: Claim, limit: int = MAX_SIBLINGS) -> list[dict[str, Any]]:
    """Other claims of the same paper: those linked to this concept in the concept map first, then paper order."""
    rows = session.execute(
        select(Claim, Concept)
        .join(Concept, Concept.id == Claim.concept_id)
        .where(Claim.paper_id == claim.paper_id, Claim.id != claim.id)
    ).all()
    links = session.scalars(
        select(ConceptLink).where(
            or_(ConceptLink.source_concept_id == claim.concept_id, ConceptLink.target_concept_id == claim.concept_id)
        )
    ).all()
    relation: dict[int, str] = {}
    for link in links:
        if link.source_concept_id == claim.concept_id:
            relation.setdefault(link.target_concept_id, f"this claim {link.relation.replace('_', ' ')} it")
        else:
            relation.setdefault(link.source_concept_id, f"it {link.relation.replace('_', ' ')} this claim")
    rows.sort(key=lambda row: (row[1].id not in relation, row[1].paper_order if row[1].paper_order is not None else 1_000, row[0].id))
    return [
        {
            "claim_id": other.id,
            "name": concept.name,
            "kind": concept.kind,
            "summary": concept.summary,
            "technique": other.technique,
            "relation": relation.get(concept.id),
        }
        for other, concept in rows[:limit]
    ]


def visuals_material(claim_id: int) -> tuple[str, set[int]]:
    with session_scope() as session:
        row = session.execute(
            select(Claim, Concept, Paper)
            .join(Concept, Concept.id == Claim.concept_id)
            .join(Paper, Paper.paper_id == Claim.paper_id)
            .where(Claim.id == claim_id)
        ).first()
        if row is None:
            raise ValueError(f"claim {claim_id} not found")
        claim, concept, paper = row
        card = claim.card or {}
        quote = (card.get("evidence") or {}).get("quote")
        siblings = surrounding_claims(session, claim)
        lines = [
            f"Paper: {paper.title} ({paper.doc_type}, {paper.publication_date})",
            f"Abstract: {paper.abstract or 'not available'}",
            f"Paper explainer: {(paper.explainer or {}).get('tldr') or 'n/a'}",
            "",
            f"THE CLAIM (#{claim.id}): {concept.name} [{concept.kind}] — {concept.summary}",
            f"Key points: {list(concept.key_points or [])}",
            f"Category: {claim.category}",
            f"Technique: {claim.technique}",
            f"Change required: {claim.change_required}",
            f"Reported effects: {card.get('effects')}",
            f"Paper setup: {card.get('paper_setup')}",
            f"Prerequisites: {card.get('prerequisites')}",
            f"Risks: {card.get('risks')}",
            f"Evidence quote: {quote}",
            f"Excerpt around the evidence:\n{evidence_window(paper.raw_text, quote)}",
            "",
            "Surrounding claims from the same paper:",
        ]
        lines += [
            f"- #{s['claim_id']} {s['name']} [{s['kind']}]: {s['summary']} | technique: {s['technique']}"
            + (f" | relation: {s['relation']}" if s["relation"] else "")
            for s in siblings
        ] or ["- none"]
    return "\n".join(lines), {s["claim_id"] for s in siblings}


# ---- generation ---------------------------------------------------------------------------


def generate_visuals(claim_id: int, llm: Optional[LLMClient] = None, force: bool = False) -> dict[str, Any]:
    with session_scope() as session:
        existing = session.scalar(select(Claim.visuals).where(Claim.id == claim_id))
    if existing and not force and (existing.get("version") or 0) >= VISUALS_VERSION:
        return existing
    material, sibling_ids = visuals_material(claim_id)
    llm = _require_llm(llm)
    payload = llm.generate_json(VISUALS_SYSTEM, material, "claim_visuals", VISUALS_SCHEMA)
    visuals = complete_glossary(clean_visuals(payload, sibling_ids), llm, material)
    visuals = _stamp(visuals, llm)
    with session_scope() as session:
        session.execute(update(Claim).where(Claim.id == claim_id).values(visuals=visuals, visuals_at=datetime.now(UTC)))
    return visuals


def visualize_claims(
    claim_ids: Optional[Iterable[int]] = None,
    paper_ids: Optional[Iterable[str]] = None,
    force: bool = False,
    limit: int = 200,
    workers: int = 3,
    report: Callable = lambda stage, message, data=None: logger.info("[%s] %s", stage, message),
) -> dict[str, int]:
    """Generate visuals for the given claims / papers' claims (default: claims without visuals, testable first)."""
    llm = _require_llm(None)
    with session_scope() as session:
        query = select(Claim.id)
        if claim_ids is not None:
            query = query.where(Claim.id.in_(list(claim_ids)))
        if paper_ids is not None:
            query = query.where(Claim.paper_id.in_(list(paper_ids)))
        if not force:
            query = query.where(Claim.visuals.is_(None))
        ids = session.scalars(query.order_by(Claim.testable.desc(), Claim.id.desc()).limit(limit)).all()
    report("visuals", f"Drawing visual explanations for {len(ids)} claims", {"claim_ids": list(ids)})
    done = _run_all(lambda cid: generate_visuals(cid, llm, force), ids, workers, "claims (visuals)", report)
    return {"claims": done, "requested": len(ids)}
