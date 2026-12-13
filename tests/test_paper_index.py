"""The paper's search passages come from its LaTeX source; the committed index must match."""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "scripts"))
import paper_latex  # noqa: E402


def test_paper_passages_match_the_latex() -> None:
    """A stale index fails: rebuild with scripts/build_search_index.py after editing the paper."""
    index = json.loads((REPO / "site" / "search-index.json").read_text(encoding="utf-8"))
    stored = [(p["section"], p["text"]) for p in index["passages"]]
    assert stored == [(p["section"], p["text"]) for p in paper_latex.passages()]


def test_every_section_is_labelled_like_the_pdf() -> None:
    sections = {p["section"] for p in paper_latex.passages()}
    assert {
        "Abstract",
        "I. Introduction",
        "II-A. World Model",
        "II-B. PDDL Domain Specification",
        "II-C. Planning Engine",
        "III-A. Architecture Overview",
        "III-B. Launch Configuration",
        "IV-A. Navigation Performance",
        "IV-B. Manipulation Sequence",
        "IV-C. End-to-End Task Completion",
        "V. Discussion",
        "VI. Conclusion",
    } <= sections


def test_index_excludes_authors_affiliations_and_references() -> None:
    index = json.loads((REPO / "site" / "search-index.json").read_text(encoding="utf-8"))
    joined = " ".join(p["text"] for p in index["passages"])
    for forbidden in (
        "Andrew Khalil",
        "Daniel George",
        "David Louis",
        "Samir Sameh",
        "Youssef Youssry",
        "German University in Cairo",
        "Ghallab",
        "Kaelbling",
        "Helmert",
        "Macenski",
        "@",
    ):
        assert forbidden not in joined, f"Unexpected excluded text in index: {forbidden!r}"
