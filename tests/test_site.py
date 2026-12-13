"""Tests verifying static site assets, chart data files, and SLAM map export fidelity."""

from __future__ import annotations

import json
import re
from pathlib import Path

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
            if target.startswith(("http://", "https://", "#", "mailto:")):
                continue
            assert (SITE_DIR / target).exists(), f"Missing local site reference: {target}"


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
