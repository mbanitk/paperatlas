"""Small, keyless bibliographic searches for application-scoped research intake."""

from __future__ import annotations

import re
from datetime import date
from html import unescape

from paperatlas.concepts.extraction.models import PaperMetadata
from paperatlas.discovery.sources.base import HttpSource, clean_text


class CrossrefSource(HttpSource):
    name = "crossref"

    def _search(self, query: str, since: date | None, limit: int) -> list[PaperMetadata]:
        params = {"query.bibliographic": query, "rows": min(limit, 100),
                  "select": "DOI,title,abstract,published,URL,container-title,is-referenced-by-count"}
        if since:
            params["filter"] = f"from-pub-date:{since.isoformat()}"
        items = self._request("GET", "https://api.crossref.org/works", params=params).json()["message"]["items"]
        papers = []
        for item in items:
            titles = item.get("title") or []
            if not titles or not item.get("DOI"):
                continue
            parts = ((item.get("published") or {}).get("date-parts") or [[]])[0]
            published = date(*parts) if len(parts) == 3 else None
            papers.append(PaperMetadata(
                title=unescape(titles[0]), doi=item["DOI"], source=self.name, url=item.get("URL"),
                abstract=clean_text(unescape(re.sub(r"<[^>]*>", " ", item.get("abstract") or ""))),
                publication_date=published, publication_year=parts[0] if parts else None,
                venue=(item.get("container-title") or [None])[0], citation_count=item.get("is-referenced-by-count"),
            ))
        return papers
