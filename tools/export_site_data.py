"""Export the ROS 2 SLAM occupancy grid to a compact lossless JSON file for site/.

Reads ``ros/tb3_course_assets/maps/map.pgm`` and ``ros/tb3_course_assets/maps/map.yaml``
and writes ``site/assets/slam-map.json``. Deterministic and re-runnable with:

    uv run python tools/export_site_data.py
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MAP_DIR = REPO_ROOT / "ros" / "tb3_course_assets" / "maps"
DEFAULT_OUTPUT = REPO_ROOT / "site" / "assets" / "slam-map.json"


def read_pgm_binary(path: Path) -> tuple[int, int, int, bytes]:
    """Parse a binary P5 PGM occupancy grid file."""
    data = path.read_bytes()
    if not data.startswith(b"P5"):
        raise ValueError(f"Expected binary PGM (P5), got {data[:10]!r}")

    idx = 2
    tokens: list[bytes] = []
    while len(tokens) < 3:
        while idx < len(data) and data[idx : idx + 1] in (b" ", b"\t", b"\r", b"\n"):
            idx += 1
        if data[idx : idx + 1] == b"#":
            while idx < len(data) and data[idx : idx + 1] != b"\n":
                idx += 1
            continue
        start = idx
        while idx < len(data) and data[idx : idx + 1] not in (b" ", b"\t", b"\r", b"\n", b"#"):
            idx += 1
        tokens.append(data[start:idx])

    idx += 1
    width, height, maxval = (int(t) for t in tokens)
    pixels = data[idx:]
    if len(pixels) != width * height:
        raise ValueError(f"Expected {width * height} pixels, got {len(pixels)}")
    return width, height, maxval, pixels


def parse_map_yaml(path: Path) -> dict[str, Any]:
    """Parse ROS map_server YAML metadata without external dependencies."""
    meta: dict[str, Any] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or ":" not in stripped:
            continue
        key, raw_val = (part.strip() for part in stripped.split(":", 1))
        if key == "origin":
            parts = [float(p.strip()) for p in raw_val.strip("[]").split(",")]
            if len(parts) != 3:
                raise ValueError(f"Expected 3 origin values, got {parts}")
            meta[key] = parts
        elif key in ("resolution", "occupied_thresh", "free_thresh"):
            meta[key] = float(raw_val)
        elif key == "negate":
            meta[key] = int(raw_val)
        else:
            meta[key] = raw_val

    required = ("image", "mode", "resolution", "origin", "negate", "occupied_thresh", "free_thresh")
    missing = [k for k in required if k not in meta]
    if missing:
        raise ValueError(f"Missing keys in {path}: {missing}")
    return meta


def classify_trinary_pixel(pixel: int, maxval: int, occupied_thresh: float, negate: int) -> str:
    """Classify a ROS map_saver trinary PGM pixel into 'u' (unknown), 'f' (free), or 'o' (occupied).

    In ROS 2 map_saver trinary output, 0 is occupied, 254 (and 255) is free, and 205 is unknown.
    """
    occ = (pixel / maxval) if negate else ((maxval - pixel) / maxval)
    if occ > occupied_thresh:
        return "o"
    if pixel >= maxval - 1 and not negate:
        return "f"
    if pixel <= 1 and negate:
        return "f"
    return "u"


def encode_rle(states: list[str]) -> str:
    """Run-length encode a flat list of single-character cell states ('u', 'f', 'o')."""
    if not states:
        return ""
    parts: list[str] = []
    cur = states[0]
    run = 1
    for state in states[1:]:
        if state == cur:
            run += 1
        else:
            parts.append(cur if run == 1 else f"{cur}{run}")
            cur = state
            run = 1
    parts.append(cur if run == 1 else f"{cur}{run}")
    return "".join(parts)


def decode_rle(encoded: str) -> list[str]:
    """Decode a compact 'u'/'f'/'o' run-length string back to a flat cell state list."""
    states: list[str] = []
    idx = 0
    n = len(encoded)
    while idx < n:
        ch = encoded[idx]
        if ch not in ("u", "f", "o"):
            raise ValueError(f"Unexpected state character {ch!r} at index {idx}")
        idx += 1
        start = idx
        while idx < n and encoded[idx].isdigit():
            idx += 1
        count = int(encoded[start:idx]) if idx > start else 1
        states.extend([ch] * count)
    return states


def build_slam_map_payload(map_dir: Path = DEFAULT_MAP_DIR) -> dict[str, Any]:
    """Build the lossless JSON payload for the SLAM occupancy grid."""
    yaml_path = map_dir / "map.yaml"
    meta = parse_map_yaml(yaml_path)
    pgm_path = map_dir / str(meta["image"])
    width, height, maxval, pixels = read_pgm_binary(pgm_path)
    if maxval != 255:
        raise ValueError(f"Expected maxval 255 in {pgm_path}, got {maxval}")

    occupied_thresh = float(meta["occupied_thresh"])
    negate = int(meta["negate"])
    states = [classify_trinary_pixel(p, maxval, occupied_thresh, negate) for p in pixels]
    rle = encode_rle(states)

    counts = {
        "free": states.count("f"),
        "occupied": states.count("o"),
        "unknown": states.count("u"),
        "total": len(states),
    }
    if counts["free"] + counts["occupied"] + counts["unknown"] != width * height:
        raise AssertionError("Cell counts do not match grid dimensions")

    res = float(meta["resolution"])
    ox, oy, oz = (float(v) for v in meta["origin"])

    return {
        "source_pgm": pgm_path.relative_to(REPO_ROOT).as_posix(),
        "source_yaml": yaml_path.relative_to(REPO_ROOT).as_posix(),
        "mode": str(meta["mode"]),
        "width": width,
        "height": height,
        "resolution_m": res,
        "origin_m": [ox, oy, oz],
        "bounds_m": {
            "x_min": round(ox, 4),
            "x_max": round(ox + width * res, 4),
            "y_min": round(oy, 4),
            "y_max": round(oy + height * res, 4),
        },
        "thresholds": {
            "occupied": occupied_thresh,
            "free": float(meta["free_thresh"]),
            "negate": negate,
        },
        "counts": counts,
        "encoding": "rle_ufo",
        "rle": rle,
    }


def serialize_payload(payload: dict[str, Any]) -> str:
    """Serialize payload to deterministic compact JSON with a trailing newline."""
    return json.dumps(payload, separators=(",", ":")) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Export SLAM occupancy grid data for the static site.")
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="Path to write the JSON data file (default: site/assets/slam-map.json).",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify that the existing output file matches the freshly generated payload.",
    )
    args = parser.parse_args()

    payload = build_slam_map_payload()
    rendered = serialize_payload(payload)

    if args.check:
        if not args.output.exists():
            raise SystemExit(f"Missing output file: {args.output}")
        existing = args.output.read_text(encoding="utf-8")
        if existing != rendered:
            raise SystemExit(f"{args.output} is out of date; run: uv run python tools/export_site_data.py")
        print(f"OK: {args.output} matches {payload['source_pgm']} ({payload['width']}x{payload['height']})")
        return 0

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(rendered, encoding="utf-8")
    print(
        f"Wrote {args.output} ({len(rendered)} bytes): "
        f"{payload['width']}x{payload['height']} cells "
        f"(free={payload['counts']['free']}, occupied={payload['counts']['occupied']}, "
        f"unknown={payload['counts']['unknown']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
