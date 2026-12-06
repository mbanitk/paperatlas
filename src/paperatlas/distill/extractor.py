"""Turn a paper (or patent) into 5–10 technical concepts, each with a testable claim card."""

from __future__ import annotations

import logging
import threading
from typing import Any, Optional

from pydantic import ValidationError

from paperatlas.concepts.extraction.heuristic_extractor import HeuristicConceptExtractor
from paperatlas.concepts.validation.deduplication import deduplicate_concepts
from paperatlas.distill.claims import (
    DISTILLATION_SCHEMA,
    ClaimCard,
    DistilledConcept,
    Distillation,
    Evidence,
)
from paperatlas.llm.client import LLMClient, LLMError

logger = logging.getLogger(__name__)
_EMBED_LOCK = threading.Lock()

SYSTEM_PROMPT = """You are reviewing {document} for an engineering team. Use the document's actual domain \
(e.g. LLM inference, caching, information retrieval or build/test systems).

Extract between {min_concepts} and {max_concepts} distinct technical concepts from the document: \
methods, algorithms, system designs, key empirical findings, evaluation methods and important \
limitations. Prefer concepts an engineer could adopt or test.

For each concept provide:
- name: a short technical name.
- kind: the type of concept.
- summary: 2-4 precise sentences on what it is and how it works.
- key_points: 2-5 terse technical points (mechanism, conditions, trade-offs).
- claim: a claim card describing how an engineer would test the concept in their own system:
  - testable: true only if the document states a measurable effect (latency, TTFT, throughput, \
memory, accuracy, cost, energy, ...) that could be reproduced by changing a system.
  - category: the closest category.
  - technique: 1-2 sentences describing the idea concretely.
  - change_required: the concrete change needed in a system in that domain to adopt it.
  - effects: each measurable effect the document claims. `value` + `unit` describe the CHANGE \
versus the baseline exactly as reported (e.g. 30 and "%" for "30% lower latency", 2.1 and "x" for \
"2.1x higher throughput"); for a change in percentage points (e.g. "error 10% -> 8%") use \
"pp" and put the baseline level in `baseline` (e.g. "10% error, vanilla decoding"); \
`direction` says whether the metric goes up or down; `relative` is true for such changes. If the \
document only reports an absolute level (e.g. "87% accuracy", "11 GB"), set `relative` to false and keep the number as reported. Name the baseline compared against and \
the conditions. Use null when a value is not stated. Never invent or estimate numbers.
  - paper_setup: the setup behind the claim (null where not stated).
  - prerequisites: hard requirements (e.g. "CUDA kernels", "multiple GPUs", "draft model", \
"fine-tuning", "specialized hardware").
  - requires_cuda / requires_multi_gpu / requires_training: true only if the technique cannot work \
without it.
  - effort: low = configuration change, medium = new module of moderate size, high = custom \
kernels, training or architecture changes.
  - risks: quality, stability or compatibility risks.
  - evidence: a verbatim quote (at most 300 characters) from the document supporting the claim, \
and where it appears (section, table or figure).

Write neutral, precise technical language. Do not write marketing copy, social-media posts, hooks, \
emojis or calls to action. Concepts must be distinct; merge near-duplicates."""


PAPER_DOCUMENT = "a research paper or patent"
# Engineering documents (discovery/upstream.py) describe one or a few changes, so they get fewer concepts.
ENGINEERING_DOCUMENTS = {
    "pull_request": "a merged pull request of an open-source project (its description and benchmarks)",
    "release": "the performance-related lines of an open-source project's release notes",
    "blog": "an engineering or research blog post",
}
ENGINEERING_MAX_CONCEPTS = 4


def build_user_prompt(row: dict[str, Any], max_chars: int) -> str:
    header = [
        f"Document type: {row.get('doc_type') or 'paper'}",
        f"Title: {row.get('title') or ''}",
    ]
    if row.get("venue"):
        header.append(f"Venue: {row['venue']}")
    if row.get("publication_year"):
        header.append(f"Year: {row['publication_year']}")
    parts = ["\n".join(header)]
    if row.get("abstract"):
        parts.append(f"Abstract:\n{row['abstract']}")
    if row.get("raw_text"):
        parts.append(f"Full text:\n{row['raw_text']}")
    document = "\n\n".join(parts)
    if len(document) > max_chars:
        document = document[:max_chars] + "\n[truncated]"
    return document


class ClaimExtractor:
    def __init__(
        self,
        client: Optional[LLMClient],
        min_concepts: int = 5,
        max_concepts: int = 10,
        max_chars: int = 60000,
        dedup_threshold: float = 0.85,
        strict: bool = False,
    ) -> None:
        self.client = client
        self.min_concepts = min_concepts
        self.max_concepts = max_concepts
        self.max_chars = max_chars
        self.dedup_threshold = dedup_threshold
        self.strict = strict
        self.heuristic = HeuristicConceptExtractor(max_concepts=max_concepts)

    @property
    def source(self) -> str:
        return "llm" if self.client else "heuristic"

    def extract(self, row: dict[str, Any]) -> list[DistilledConcept]:
        concepts: list[DistilledConcept] = []
        if self.client:
            try:
                concepts = self._extract_llm(row)
            except LLMError as exc:
                if self.strict:
                    raise
                logger.warning("LLM distillation failed for %s: %s", row.get("paper_id"), exc)
        if not concepts:
            if self.strict:
                raise LLMError("No valid concepts in the distillation response")
            concepts = self._extract_heuristic(row)
        with _EMBED_LOCK:
            unique = deduplicate_concepts(
                [{"name": concept.name, "index": index} for index, concept in enumerate(concepts)],
                similarity_threshold=self.dedup_threshold,
            )
        return [concepts[item["index"]] for item in unique][: self.max_concepts]

    def _extract_llm(self, row: dict[str, Any]) -> list[DistilledConcept]:
        document = ENGINEERING_DOCUMENTS.get(row.get("doc_type") or "")
        if document:
            system = SYSTEM_PROMPT.format(
                document=document, min_concepts=1, max_concepts=min(ENGINEERING_MAX_CONCEPTS, self.max_concepts)
            )
        else:
            system = SYSTEM_PROMPT.format(
                document=PAPER_DOCUMENT, min_concepts=self.min_concepts, max_concepts=self.max_concepts
            )
        payload = self.client.generate_json(
            system,
            build_user_prompt(row, self.max_chars),
            "paper_distillation",
            DISTILLATION_SCHEMA,
        )
        return parse_distillation(payload).concepts

    def _extract_heuristic(self, row: dict[str, Any]) -> list[DistilledConcept]:
        candidates = self.heuristic.extract(row.get("title") or "", row.get("abstract"), row.get("raw_text"))
        concepts = []
        for candidate in candidates:
            evidence = (candidate.get("evidence") or candidate["name"])[:300]
            concepts.append(
                DistilledConcept(
                    name=candidate["name"],
                    kind="other",
                    summary=evidence,
                    key_points=[],
                    claim=ClaimCard(
                        testable=False,
                        category="other",
                        technique=candidate["name"],
                        change_required="Unknown (heuristic extraction; rerun with an LLM).",
                        evidence=Evidence(quote=evidence),
                    ),
                )
            )
        return concepts


def parse_distillation(payload: dict[str, Any]) -> Distillation:
    """Validate concepts one by one so a single malformed concept does not drop the paper."""
    concepts = []
    for item in payload.get("concepts") or []:
        try:
            concepts.append(DistilledConcept.model_validate(item))
        except ValidationError as exc:
            logger.warning("Skipping malformed concept %r: %s", item.get("name"), exc.errors()[:2])
    return Distillation(paper_summary=payload.get("paper_summary") or "", concepts=concepts)
