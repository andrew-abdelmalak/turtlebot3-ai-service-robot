"""Read paper/AI_Robotics_Planning.tex into plain-text search passages.

Reading the LaTeX source keeps each passage inside its section, labels it the
way the PDF does ("II. System Architecture", "III-A. Architecture Overview"),
and skips the author/affiliation block, figures, equations, and references.
A table becomes one passage of its own. scripts/build_search_index.py places
each passage on its PDF page and verifies its words against the PDF text.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEX = ROOT / "paper" / "AI_Robotics_Planning.tex"
PASSAGE_WORDS = 90  # a passage ends at the first sentence end past this
MIN_TAIL_WORDS = 30  # a shorter last piece joins the passage before it
DROP = ("figure", "figure*", "equation", "align", "tikzpicture", "IEEEkeywords")
ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"]
SYMBOLS = {
    r"\times": "×",
    r"\alpha": "α",
    r"\lambda": "λ",
    r"\sigma": "σ",
    r"\zeta": "ζ",
    r"\tau": "τ",
    r"\mu": "µ",
    r"\pi": "π",
    r"\approx": "≈",
    r"\propto": "∝",
    r"\cdot": "·",
    r"\rightarrow": "→",
    r"\to": "→",
    r"\downarrow": "↓",
    r"\uparrow": "↑",
    r"\sim": "~",
    r"\in": "∈",
    r"\pm": "±",
    r"\le": "≤",
    r"\ge": "≥",
    r"\circ": "°",
    r"\neg": "¬",
    r"\sin": "sin",
}
SUPERSCRIPTS = str.maketrans("0123456789+-", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻")


def body(src: str) -> str:
    """The text from the abstract to the bibliography, without comments."""
    src = re.sub(r"(?<!\\)%.*", "", src)
    end_marker = r"\begin{thebibliography}"
    if end_marker not in src:
        end_marker = r"\bibliographystyle"
    return src[src.index(r"\begin{abstract}") : src.index(end_marker)]


def numbering(src: str) -> dict[str, str]:
    """What each \\ref prints: figures and equations 1, 2, ...; tables and sections I, II, ..."""
    labels: dict[str, str] = {}
    counts = {"fig": 0, "tab": 0, "eq": 0, "sec": 0}
    last = "sec"
    pattern = r"\\begin\{(figure\*?|table|equation|align)\}|\\section\{|\\label\{([^}]+)\}"
    for m in re.finditer(pattern, src):
        env = m.group(1)
        if env:
            last = {
                "figure": "fig",
                "figure*": "fig",
                "table": "tab",
                "equation": "eq",
                "align": "eq",
            }[env]
            counts[last] += 1
        elif m.group(0).startswith(r"\section"):
            last = "sec"
            counts[last] += 1
        else:
            n = counts[last]
            labels[m.group(2)] = ROMAN[n] if last in ("tab", "sec") else str(n)
    return labels


def citation_numbers(src: str) -> dict[str, int]:
    """Reference numbers: manual \\bibitem order when present, else first-cited order."""
    bibitems = re.findall(r"\\bibitem\{([^}]+)\}", src)
    if bibitems:
        return {key.strip(): idx for idx, key in enumerate(bibitems, start=1)}
    order: dict[str, int] = {}
    for keys in re.findall(r"\\cite\{([^}]+)\}", src):
        for key in keys.split(","):
            order.setdefault(key.strip(), len(order) + 1)
    return order


def _format_math(m: re.Match[str]) -> str:
    s = m.group(1)
    s = s.replace(r"\si{\ohm}", "Ω")
    s = re.sub(r"\\dot\{([^}]*)\}", r"\1̇", s)
    s = re.sub(r"\\bar\{([^}]*)\}", r"\1", s)
    s = re.sub(r"\\text\{([^}]*)\}", r"\1", s)
    s = re.sub(r"\\math(?:cal|bf|rm)\{([^}]*)\}", r"\1", s)
    for k, v in SYMBOLS.items():
        s = s.replace(k, v)
    s = s.replace(r"\,", " ").replace(r"\;", " ")
    s = s.replace("{,}", ",")
    s = s.replace("^°", "°")
    s = re.sub(r"\^\{([0-9+-]+)\}", lambda x: x.group(1).translate(SUPERSCRIPTS), s)
    s = re.sub(r"\^([0-9])", lambda x: x.group(1).translate(SUPERSCRIPTS), s)
    s = re.sub(r"_\{([^}]*)\}(?=[A-Za-z])", r"_\1 ", s)
    s = re.sub(r"_\{([^}]*)\}", r"_\1", s)
    return s.replace("{", "").replace("}", "")


def inline(text: str, labels: dict[str, str], cites: dict[str, int]) -> str:
    """LaTeX markup to the words the PDF shows. Unknown commands stop the build."""
    text = text.replace(r"\$", "\x00DOLLAR\x00")
    text = text.replace(r"\si{\ohm}", "Ω")
    text = re.sub(r"\\allowbreak\s*", "", text)
    text = re.sub(
        r"\\cite\{([^}]+)\}",
        lambda m: "[" + "], [".join(str(cites[k.strip()]) for k in m.group(1).split(",")) + "]",
        text,
    )
    text = re.sub(r"\\eqref\{([^}]+)\}", lambda m: f"({labels[m.group(1)]})", text)
    text = re.sub(r"\\ref\{([^}]+)\}", lambda m: labels[m.group(1)], text)
    text = re.sub(r"\\label\{[^}]*\}", "", text)
    text = re.sub(r"\$([^$]+)\$", _format_math, text)
    while True:
        updated = re.sub(r"\\(?:textbf|emph|textit|texttt)\{([^{}]*)\}", r"\1", text)
        if updated == text:
            break
        text = updated
    text = text.replace("{,}", ",")
    text = text.replace(r"\_", "_")
    text = text.replace(r"\%", "%").replace(r"\,", " ").replace(r"\;", " ")
    text = text.replace(r"\ ", " ").replace("~", " ")
    text = text.replace("``", '"').replace("''", '"')
    text = text.replace("---", ": ").replace("--", "–")
    text = text.replace("\x00DOLLAR\x00", "$")
    if re.search(r"\\[A-Za-z]", text):
        raise ValueError(f"unhandled LaTeX command in: {text[:120]}")
    return " ".join(text.split())


def table_text(env: str, labels: dict[str, str], cites: dict[str, int]) -> tuple[str, list[str]]:
    """A table as one sentence per row, plus its cells for the PDF check."""
    cap_match = re.search(r"\\caption\{([^}]*)\}", env)
    lab_match = re.search(r"\\label\{([^}]+)\}", env)
    if cap_match is None or lab_match is None:
        raise ValueError("table is missing \\caption or \\label")
    caption = inline(cap_match.group(1), labels, cites)
    number = labels[lab_match.group(1)]
    top = env.index(r"\toprule") + len(r"\toprule")
    mid = env.index(r"\midrule")
    bottom = env.index(r"\bottomrule")
    head = [inline(c, labels, cites) for c in env[top:mid].split(r"\\")[0].split("&")]
    rows, cells = [], [*head]
    for raw in env[mid + len(r"\midrule") : bottom].split(r"\\"):
        line = raw.replace(r"\midrule", "")
        if r"\multicolumn" in line:  # a group label row, not data
            continue
        row = [inline(c, labels, cites) for c in line.split("&")]
        if len(row) < 2:
            continue
        cells += row
        pairs = ", ".join(f"{v} {h.lower()}" for h, v in zip(head[1:], row[1:], strict=True))
        rows.append(f"{row[0]}: {pairs}.")
    return f"Table {number}, {caption.lower()}. " + " ".join(rows), cells


def blocks(src: str):
    """Yield (section label, kind, text, table cells) in reading order."""
    labels, cites = numbering(src), citation_numbers(src)
    text = body(src)
    for env in DROP:
        text = re.sub(
            rf"\\begin\{{{re.escape(env)}\}}.*?\\end\{{{re.escape(env)}\}}",
            "\n\n",
            text,
            flags=re.DOTALL,
        )
    section, sec_n, sub_n, pos = "Abstract", 0, 0, 0
    token = re.compile(
        r"\\section\*?\{([^}]*)\}|\\subsection\{([^}]*)\}|\\begin\{table\}.*?\\end\{table\}",
        re.DOTALL,
    )
    for m in [*token.finditer(text), None]:
        chunk = text[pos : m.start() if m else len(text)]
        for raw in re.split(r"\n\s*\n", chunk):
            numbered = r"\begin{enumerate}" in raw
            para = re.sub(r"\\(begin|end)\{(abstract|enumerate|itemize)\}(?:\[[^\]]*\])?", "", raw)
            parts = re.split(r"\\item\s*", para)
            for idx, item in enumerate(parts):
                words = inline(item, labels, cites)
                if not words:
                    continue
                if numbered and idx > 0:
                    words = f"{idx}) {words}"
                if len(words.split()) <= 4 and words.endswith(":"):
                    continue
                yield section, "text", words, None
        if m is None:
            return
        pos = m.end()
        if m.group(1) is not None:
            if m.group(0).startswith(r"\section*"):
                section = inline(m.group(1), labels, cites)
            else:
                sec_n, sub_n = sec_n + 1, 0
                section = f"{ROMAN[sec_n]}. {inline(m.group(1), labels, cites)}"
        elif m.group(2) is not None:
            sub_n += 1
            section = f"{ROMAN[sec_n]}-{chr(64 + sub_n)}. {inline(m.group(2), labels, cites)}"
        else:
            words, cells = table_text(m.group(0), labels, cites)
            yield section, "table", words, cells


def passages(src: str | None = None) -> list[dict]:
    """Passages of about PASSAGE_WORDS words, cut at sentence ends, never across sections."""
    src = src if src is not None else TEX.read_text(encoding="utf-8")
    out: list[dict] = []
    current: list[str] = []
    current_section = None

    def flush() -> None:
        nonlocal current
        if not current:
            return
        last = out[-1] if out else None
        if last and len(current) < MIN_TAIL_WORDS and last["section"] == current_section and "cells" not in last:
            last["text"] += " " + " ".join(current)
        else:
            out.append({"section": current_section, "text": " ".join(current)})
        current = []

    for section, kind, text, cells in blocks(src):
        if section != current_section:
            flush()
            current_section = section
        if kind == "table":
            flush()
            out.append({"section": section, "text": text, "cells": cells})
            continue
        for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z(\[])", text):
            current += sentence.split()
            if len(current) >= PASSAGE_WORDS:
                flush()
    flush()
    return out


if __name__ == "__main__":
    for p in passages():
        print(f"[{p['section']}] {len(p['text'].split())}w {p['text'][:100]}")
