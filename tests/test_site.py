"""Tests verifying static site assets, chart data files, SLAM map export fidelity, and Ask the paper."""

from __future__ import annotations

import json
import re
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import pytest

from scripts import fetch_vendor
from tools.export_site_data import (
    build_slam_map_payload,
    classify_trinary_pixel,
    decode_rle,
    read_pgm_binary,
    serialize_payload,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
SITE_DIR = REPO_ROOT / "site"
MAPS_DIR = REPO_ROOT / "ros" / "tb3_course_assets" / "maps"


def test_site_index_has_no_removed_slam_png_and_all_local_refs_exist() -> None:
    """Verify slam-walls.png is removed and every local asset referenced by site/index.html exists."""
    html = (SITE_DIR / "index.html").read_text(encoding="utf-8")
    assert "slam-walls.png" not in html
    assert not (SITE_DIR / "assets" / "slam-walls.png").exists()

    for attr in ("src", "href"):
        for match in re.finditer(rf'{attr}="([^"]+)"', html):
            target = match.group(1)
            if target.startswith(("http://", "https://")):
                assert not (target.lower().endswith(".pdf") and "/blob/" in target), (
                    f"PDF must be served via PDF.js viewer, not GitHub blob: {target}"
                )
                continue
            if target.startswith(("#", "mailto:")):
                continue

            parsed = urlsplit(target)
            if parsed.path == "pdfjs/web/viewer.html":
                file_args = parse_qs(parsed.query).get("file", [])
                assert len(file_args) == 1, f"Expected ?file= on PDF.js link: {target}"
                pdf_target = (SITE_DIR / "pdfjs" / "web" / file_args[0]).resolve()
                expected_docs_pdf = (REPO_ROOT / "docs" / pdf_target.name).resolve()
                assert expected_docs_pdf.is_file(), f"PDF target for {attr}={target!r} not found at {expected_docs_pdf}"
                continue

            assert (SITE_DIR / parsed.path).exists(), f"Missing local site reference: {target}"


def test_site_data_files_exist_and_parse() -> None:
    """Verify every JSON data file used by the site exists and parses cleanly."""
    plans_path = SITE_DIR / "data" / "plans.json"
    slam_path = SITE_DIR / "assets" / "slam-map.json"
    assert plans_path.exists()
    assert slam_path.exists()

    plans = json.loads(plans_path.read_text(encoding="utf-8"))
    assert len(plans["plans"]) >= 1
    assert plans["world"]["map"]["width"] == 318
    assert plans["world"]["map"]["height"] == 228

    slam = json.loads(slam_path.read_text(encoding="utf-8"))
    assert slam["encoding"] == "rle_ufo"
    assert slam["width"] == 318
    assert slam["height"] == 228
    assert slam["resolution_m"] == 0.05
    assert slam["origin_m"] == [-5.9, -5.13, 0.0]


def test_slam_map_json_matches_export_script_and_pgm() -> None:
    """Verify site/assets/slam-map.json matches tools/export_site_data.py and map.pgm pixel-for-pixel."""
    slam_path = SITE_DIR / "assets" / "slam-map.json"
    expected_payload = build_slam_map_payload(MAPS_DIR)
    assert slam_path.read_text(encoding="utf-8") == serialize_payload(expected_payload)

    width, height, maxval, pixels = read_pgm_binary(MAPS_DIR / "map.pgm")
    decoded = decode_rle(expected_payload["rle"])
    assert len(decoded) == width * height

    expected_states = [
        classify_trinary_pixel(
            p,
            maxval,
            expected_payload["thresholds"]["occupied"],
            expected_payload["thresholds"]["negate"],
        )
        for p in pixels
    ]
    assert decoded == expected_states
    assert expected_payload["counts"] == {
        "free": 38178,
        "occupied": 3094,
        "unknown": 31232,
        "total": 72504,
    }


def test_ask_the_paper_assets_and_markup() -> None:
    """Verify Ask the paper markup, self-hosted vendor manifest, search index, and no em dashes."""
    html = (SITE_DIR / "index.html").read_text(encoding="utf-8")
    assert "\u2014" not in html, "Found em dash (U+2014) in site/index.html"
    for needle in (
        'href="#ask"',
        'id="ask"',
        'id="ask-form"',
        'id="ask-input"',
        'id="ask-status"',
        'id="ask-results"',
        'src="ask.js"',
        "pdfjs/web/viewer.html?file=../../docs/AI_Robotics_Planning.pdf",
    ):
        assert needle in html, f"Expected {needle!r} in site/index.html"

    css = (SITE_DIR / "style.css").read_text(encoding="utf-8")
    assert "\u2014" not in css, "Found em dash (U+2014) in site/style.css"

    ask_js = (SITE_DIR / "ask.js").read_text(encoding="utf-8")
    assert "\u2014" not in ask_js, "Found em dash (U+2014) in site/ask.js"
    assert "cdn.jsdelivr.net" not in ask_js
    assert "unpkg.com" not in ask_js
    assert "./vendor/transformers/transformers.min.js" in ask_js

    index_raw = (SITE_DIR / "search-index.json").read_text(encoding="utf-8")
    assert "\u2014" not in index_raw, "Found em dash (U+2014) in site/search-index.json"
    index = json.loads(index_raw)
    assert index["model"] == "Xenova/all-MiniLM-L6-v2"
    assert index["dtype"] == "q8"
    assert len(index["passages"]) > 0

    vendor = json.loads((REPO_ROOT / "scripts" / "vendor.json").read_text(encoding="utf-8"))
    deps = json.loads((REPO_ROOT / "package.json").read_text(encoding="utf-8"))["dependencies"]
    versions = {entry["package"]: entry["version"] for entry in vendor["files"]}
    assert deps.items() <= versions.items(), "Run python3 scripts/fetch_vendor.py --update"
    paths = {entry["path"] for entry in vendor["files"]}
    assert {
        "transformers/transformers.min.js",
        "ort/ort-wasm-simd-threaded.asyncify.mjs",
        "ort/ort-wasm-simd-threaded.asyncify.wasm",
    } <= paths
    for entry in vendor["files"]:
        assert re.fullmatch(r"[0-9a-f]{64}", entry["sha256"]), f"Bad sha256 for {entry['path']}"


def test_vendor_rejects_stale_digest(tmp_path: Path) -> None:
    """Do not publish a library whose bytes differ from the approved manifest."""
    with (
        patch.object(fetch_vendor, "package", return_value=(None, {})),
        patch.object(fetch_vendor, "_read", return_value=b"unexpected content"),
        pytest.raises(SystemExit, match="sha256 does not match"),
    ):
        fetch_vendor.fetch(tmp_path)
    assert not list(tmp_path.iterdir())
