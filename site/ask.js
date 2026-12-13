// "Ask the paper": semantic search over the TurtleBot3 AI service robot paper,
// run in the browser.
//
// search-index.json holds the paper cut into short passages, each with a
// vector from the all-MiniLM-L6-v2 model (built by
// scripts/build_search_index.py). A question gets a vector from the same
// model here, through transformers.js, and passages rank by meaning plus a
// share of keyword match. The model starts loading in the background once
// the page has settled (or when the question box gets focus); results show
// at once from keywords alone, then re-rank when the model has loaded. The
// ranking mirrors rank() in scripts/build_search_index.py; keep them in step.

// transformers.js and its ONNX runtime are served by the site itself;
// scripts/vendor.json pins their versions and SHA-256 hashes.
const TRANSFORMERS = "./vendor/transformers/transformers.min.js";
const ORT = (file) =>
  new URL(`vendor/ort/ort-wasm-simd-threaded.asyncify.${file}`, import.meta.url).href;
const KEYWORD_WEIGHT = 0.3;
const STOPWORDS = new Set(
  (
    "a an the of to and or is are was were how what why which does do did you" +
    " it this that in on for from with by be as at"
  ).split(" "),
);

const form = document.getElementById("ask-form");
const input = document.getElementById("ask-input");
const status = document.getElementById("ask-status");
const results = document.getElementById("ask-results");

let index = null; // The parsed index (a promise while it loads), with token lists for keyword scoring.
let embed = null; // Promise of a function from question to vector.
let modelReady = false;
let latest = 0; // Drop answers to questions the visitor has since replaced.
let asked = false; // Progress shows only once the visitor has asked something.

const words = (text) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => !STOPWORDS.has(w));

async function loadIndex() {
  const res = await fetch("search-index.json");
  if (!res.ok) throw new Error(`search-index.json: HTTP ${res.status}`);
  const data = await res.json();
  const bytes = Uint8Array.from(atob(data.vectors), (c) => c.charCodeAt(0));
  if (bytes.length !== data.passages.length * data.dim) {
    throw new Error("search-index.json: vectors do not match passages");
  }
  const docs = data.passages.map((p) => words(`${p.title} ${p.text}`));
  return {
    ...data,
    vectors: new Int8Array(bytes.buffer),
    docs,
    avgLen: docs.reduce((n, d) => n + d.length, 0) / docs.length,
  };
}

function loadModel(model) {
  const files = new Map();
  let shown = -10;
  const progress = (p) => {
    if (p.status !== "progress" || !p.total) return;
    files.set(p.file, [p.loaded, p.total]);
    let loaded = 0;
    let total = 0;
    for (const [l, t] of files.values()) {
      loaded += l;
      total += t;
    }
    // The model is about 23 MB and its runtime about 6 MB more. The status
    // line is announced to screen readers, so update it in 10% steps only.
    const pct = Math.floor((100 * loaded) / total);
    if (!asked || pct < shown + 10) return;
    shown = pct;
    setStatus(
      `Loading the language model (about 23 MB, once): ${pct}%. Until then, results match keywords.`,
    );
  };
  return import(TRANSFORMERS)
    .then(({ pipeline, env }) => {
      env.backends.onnx.wasm.wasmPaths = { mjs: ORT("mjs"), wasm: ORT("wasm") };
      return pipeline("feature-extraction", model.model, {
        revision: model.revision,
        dtype: model.dtype,
        progress_callback: progress,
      });
    })
    .then((extract) => {
      modelReady = true;
      return async (question) =>
        (await extract(question, { pooling: "mean", normalize: true })).data;
    });
}

function keywordScores(question) {
  const { docs, avgLen } = index;
  const terms = [...new Set(words(question))];
  const df = new Map(terms.map((t) => [t, docs.filter((d) => d.includes(t)).length]));
  return docs.map((doc) => {
    const norm = 1.2 * (0.25 + (0.75 * doc.length) / avgLen);
    let score = 0;
    for (const t of terms) {
      const tf = doc.filter((w) => w === t).length;
      if (!tf) continue;
      const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += (idf * tf * 2.2) / (tf + norm);
    }
    return score;
  });
}

function rank(question, query) {
  const keywords = keywordScores(question);
  const top = Math.max(...keywords);
  const kw = keywords.map((k) => (top > 0 ? k / top : 0));
  let scores = kw;
  if (query) {
    const { vectors, dim } = index;
    const meaning = kw.map((_, i) => {
      let dot = 0;
      for (let j = 0; j < dim; j++) dot += vectors[i * dim + j] * query[j];
      return dot / 127;
    });
    const best = Math.max(...meaning);
    scores = meaning.map((m, i) => (1 - KEYWORD_WEIGHT) * m + KEYWORD_WEIGHT * kw[i] * best);
  }
  // Array sort is stable, so ties keep passage order, as in the build script.
  return scores
    .map((s, i) => [s, i])
    .sort((a, b) => b[0] - a[0])
    .filter(([s]) => query || s > 0)
    .slice(0, 3)
    .map(([, i]) => index.passages[i]);
}

function setStatus(text) {
  status.textContent = text;
}

// Open the passage in the PDF.js viewer at its page, with up to 14 of its
// words highlighted. Only words of letters, apostrophes, and hyphens count:
// at digits or symbols the cleaned index text can differ from the PDF's own.
function viewerPhrase(text) {
  const clean = (w) => /^[A-Za-z][A-Za-z'’-]*[,.;:]?$/.test(w);
  const runs = [[]];
  for (const w of text.split(" ")) {
    if (clean(w)) runs.at(-1).push(w);
    else if (runs.at(-1).length) runs.push([]);
  }
  const run =
    runs.find((r) => r.length >= 4) ?? runs.reduce((a, b) => (b.length > a.length ? b : a));
  const stop = run.findIndex((w, i) => i >= 3 && w.endsWith("."));
  const picked = run.slice(0, stop >= 0 ? Math.min(stop + 1, 14) : 14);
  return (picked.join(" ") || text.split(" ")[0]).replace(/[,.;:]$/, "");
}

function viewerLink(p) {
  const search = encodeURIComponent(p.find || viewerPhrase(p.text));
  return `pdfjs/web/viewer.html?file=../../docs/${encodeURIComponent(p.doc)}#page=${Number(p.page)}&search=${search}&phrase=true`;
}

let shownKey = "";

function show(passages) {
  // Re-ranking often keeps the same three passages; leave them, and any
  // keyboard focus on their links, in place.
  const key = passages.map((p) => `${p.doc}:${p.page}:${p.text.slice(0, 40)}`).join("|");
  if (key === shownKey) return;
  shownKey = key;
  results.replaceChildren(
    ...passages.map((p) => {
      const li = document.createElement("li");
      const page = `page ${p.page}`;
      const where = document.createElement("p");
      where.className = "ask-where";
      where.textContent = [p.section, page].filter(Boolean).join(" · ");
      const text = document.createElement("p");
      text.className = "ask-text";
      text.textContent = p.text;
      const link = document.createElement("a");
      link.className = "ask-link";
      link.href = viewerLink(p);
      link.textContent = `Open ${page} of the PDF`;
      li.append(where, text, link);
      return li;
    }),
  );
}

// Keep the last search for this tab, so Back from the PDF viewer brings it
// back even when the browser reloads the page.
const SAVED = "ask-the-paper-tb3:v1";
function remember(question, passages, final) {
  try {
    const keep = passages.map(({ doc, title, section, page, text, find }) => ({
      doc,
      title,
      section,
      page,
      text,
      find,
    }));
    sessionStorage.setItem(
      SAVED,
      JSON.stringify({ question, passages: keep, final, status: status.textContent }),
    );
  } catch {
    // Storage can be full or blocked; the search still works without it.
  }
}

function restore() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(SAVED));
  } catch {
    return;
  }
  if (!saved?.question || !Array.isArray(saved.passages) || !saved.passages.length) return;
  input.value = saved.question;
  show(saved.passages);
  setStatus(saved.status || "");
  if (!saved.final) ask(saved.question);
}

async function ask(question) {
  question = question.trim();
  if (!question) return;
  const id = ++latest;
  asked = true;
  index ??= loadIndex();
  try {
    index = await index;
  } catch (err) {
    console.error(err);
    index = null; // The next question tries again.
    setStatus("The search index did not load. Check your connection, or open the paper PDF.");
    return;
  }
  if (id !== latest) return;

  let quick = [];
  const model = (embed ??= loadModel(index));
  if (!modelReady) {
    quick = rank(question, null);
    show(quick);
    setStatus(
      quick.length
        ? "Keyword matches while the language model loads."
        : "No keyword matches. The language model is loading.",
    );
    remember(question, quick, false);
  }
  let query;
  try {
    query = await (await model)(question);
  } catch (err) {
    console.error(err);
    if (embed === model && !modelReady) embed = null; // A failed load is retried; a loaded model is kept.
    if (id !== latest) return;
    setStatus(
      quick.length
        ? "The language model did not load, so these are keyword matches only."
        : "The language model did not load, and no passage matches those words. Try other words.",
    );
    return;
  }
  if (id !== latest) return;
  const passages = rank(question, query);
  show(passages);
  setStatus(`The three passages closest in meaning to "${question}".`);
  remember(question, passages, true);
}

// Load the index and the model in the background after the page has settled,
// so the first question gets meaning-based results promptly without competing
// with initial paint or fonts. Focusing the question box starts it at once.
// With Save-Data on or on 2G/3G, only a submitted question starts it.
let preloading = false;
function preload() {
  if (preloading) return;
  preloading = true;
  index ??= loadIndex();
  const loading = index;
  let model = null;
  loading
    .then((data) => {
      if (index === loading) index = data;
      model = embed ??= loadModel(data);
      return model;
    })
    .catch((err) => {
      console.error(err);
      if (index === loading) index = null;
      if (model && embed === model) embed = null;
    });
}

function schedulePreload() {
  if ("requestIdleCallback" in window) {
    window.requestIdleCallback(preload, { timeout: 2500 });
  } else {
    window.setTimeout(preload, 1500);
  }
}

const net = navigator.connection;
if (!(net && (net.saveData || /[23]g/.test(net.effectiveType)))) {
  if (document.readyState === "complete") schedulePreload();
  else window.addEventListener("load", schedulePreload, { once: true });
  input.addEventListener("focus", preload, { once: true });
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  ask(input.value);
});

document.querySelectorAll("[data-ask]").forEach((button) => {
  button.addEventListener("click", () => {
    input.value = button.textContent;
    ask(input.value);
  });
});

restore();
