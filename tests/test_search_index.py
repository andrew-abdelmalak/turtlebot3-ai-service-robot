"""Quality of "Ask the paper": the top three passages must hold the answer on the right page."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]

pytest.importorskip("onnxruntime")
sys.path.insert(0, str(REPO / "scripts"))
from build_search_index import Embedder, embed_text, load_vectors, rank  # noqa: E402

# (question, PDF pages that answer it, regex the answering passage must match)
QUESTIONS: list[tuple[str, set[int], str]] = [
    ("Which search algorithm and heuristic does the PDDL planner use?", {1, 2}, r"A\*\s+search.*LM-Cut"),
    ("What robot platform and arm are operated in Gazebo?", {1, 3}, r"TurtleBot3.*OpenManipulator"),
    ("How many rooms are in the apartment world model?", {1}, r"six\s+rooms"),
    ("What are the Gazebo coordinates of the Kitchen?", {1}, r"Kitchen:\s*8\.5.*-1\.5"),
    ("What are the coordinates of the Storage room?", {1}, r"Storage:\s*-4\.5.*-1\.5"),
    ("How many objects are tracked in the Python Knowledge Base?", {1}, r"Ten\s+objects"),
    ("What are the preconditions and effects of the Pick action?", {1}, r"Pick\(o,\s*r\).*handempty"),
    ("Which PDDL predicates represent the symbolic state?", {1}, r"robot-at\(r\).*connected\(r1,r2\)"),
    ("How does executor.py launch ROS 2 nodes?", {2}, r"Python\s+subprocesses"),
    (
        "Which ROS 2 action interfaces control the OpenManipulator arm and gripper?",
        {2},
        r"/arm_controller/.*gripper_controller/",
    ),
    (
        "What custom Gazebo world and SLAM map files does the repository provide?",
        {2},
        r"my_house\.world.*map\.yaml",
    ),
    ("What are the three phases of the manipulation sequence?", {2}, r"Approach.*Actuate.*Retract"),
    (
        "How many move actions and rooms are traversed for the goal at cup storage?",
        {3},
        r"5\s+rooms.*6\s+move",
    ),
    (
        "Why is the Knowledge Base updated only after physical execution confirms success?",
        {1, 3},
        r"plan[- ]reality\s+divergence|plan\s+divergence",
    ),
    ("Why was a 0.30 m navigation arrival tolerance chosen?", {2, 3}, r"oscillat"),
    (
        "What are the main limitations of the current system?",
        {3},
        r"visual\s+object\s+detection.*re-planning",
    ),
]
MIN_HIT_RATE = 0.75


@pytest.fixture(scope="module")
def setup():
    index = json.loads((REPO / "site" / "search-index.json").read_text(encoding="utf-8"))
    return index, load_vectors(index), Embedder()


def test_index_shape(setup) -> None:
    index, vectors, _ = setup
    assert vectors.shape == (len(index["passages"]), 384)
    assert {p["doc"] for p in index["passages"]} == {"AI_Robotics_Planning.pdf"}


def test_index_matches_the_model(setup) -> None:
    """A stale or hand-edited index fails: stored vectors must match fresh embeddings."""
    index, vectors, embed = setup
    for i in (0, len(index["passages"]) // 2, len(index["passages"]) - 1):
        p = index["passages"][i]
        fresh = embed([embed_text(p)])[0]
        assert float(fresh @ vectors[i]) > 0.97, p["section"]


def test_hit_at_3(setup) -> None:
    index, vectors, embed = setup
    items = index["passages"]
    queries = embed([q for q, _, _ in QUESTIONS])
    misses = []
    for (question, pages, needle), query in zip(QUESTIONS, queries, strict=True):
        top = [items[i] for i in rank(question, query, items, vectors)[:3]]
        hit = any(p["page"] in pages and re.search(needle, p["text"], re.IGNORECASE) for p in top)
        if not hit:
            misses.append(question)
    rate = 1 - len(misses) / len(QUESTIONS)
    print(f"hit@3 = {rate:.3f} ({len(QUESTIONS) - len(misses)}/{len(QUESTIONS)}); missed: {misses}")
    assert rate >= MIN_HIT_RATE, misses
