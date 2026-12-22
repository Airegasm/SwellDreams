/**
 * Zone lore retrieval — long authored text (zone scenario + lore, persona scenarios, room scenarios,
 * character descriptions/personalities) without the hard prompt cut-offs.
 *
 * fit(text, query, budget):
 *   - text fits the budget → returned whole (nothing changes for short fields)
 *   - longer → the opening chunk ALWAYS (it usually sets up everything else), then the chunks that
 *     best match `query` (what is happening right now), in their original order, up to the budget.
 *     Skipped stretches are marked "…" so the model knows the text continues.
 *
 * Matching is BM25 keywords, blended with embeddings when an embedder is configured. Chunk vectors
 * are cached by content hash in one file (zones/_lore-vectors.json), so an unchanged paragraph is
 * embedded once, ever, no matter how many zones or prompts use it.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tokens } = require('../services/memory-store');

const CHUNK = 600;          // target chunk size (chars) — roughly a paragraph
const MAX_CACHE = 50000;    // cached vectors kept (oldest dropped)

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}
// Paragraphs; long paragraphs split on sentence ends; tiny ones merged with the next.
function chunk(text) {
  const paras = String(text || '').split(/\n\s*\n+/).map(p => p.trim()).filter(Boolean);
  const out = [];
  for (const p of paras) {
    if (p.length <= CHUNK * 1.4) { out.push(p); continue; }
    let cur = '';
    for (const s of p.split(/(?<=[.!?…]["”')\]]?)\s+/)) {
      if (cur && cur.length + s.length > CHUNK) { out.push(cur); cur = ''; }
      cur = cur ? `${cur} ${s}` : s;
    }
    if (cur) out.push(cur);
  }
  const merged = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && last.length < CHUNK / 3) merged[merged.length - 1] = `${last}\n\n${c}`; else merged.push(c);
  }
  return merged;
}
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);

module.exports = function createZoneLore({ zonesDir, embed = null }) {
  const cacheFile = path.join(zonesDir, '_lore-vectors.json');
  let vecs = null; // hash → vector
  let dirty = false;
  function loadVecs() {
    if (vecs) return vecs;
    try { vecs = new Map(Object.entries(JSON.parse(fs.readFileSync(cacheFile, 'utf8')))); } catch (e) { vecs = new Map(); }
    return vecs;
  }
  let timer = null;
  function persist() {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!dirty) return;
      dirty = false;
      try {
        const m = loadVecs();
        while (m.size > MAX_CACHE) m.delete(m.keys().next().value);
        fs.mkdirSync(zonesDir, { recursive: true });
        fs.writeFileSync(`${cacheFile}.tmp`, JSON.stringify(Object.fromEntries(m)));
        fs.renameSync(`${cacheFile}.tmp`, cacheFile);
      } catch (e) { console.error('[ZoneLore] cache save failed:', e?.message || e); }
    }, 1000);
    timer.unref?.();
  }
  // Vectors for these chunks. Missing ones are embedded in the BACKGROUND (never stalls a reply):
  // this call returns what's cached now; uncached chunks score by keywords until their vector lands.
  const inflight = new Set();
  function vectorsFor(chunks) {
    if (!embed) return null;
    const m = loadVecs();
    const hs = chunks.map(hash);
    const missing = [...new Set(hs.filter(h => !m.has(h) && !inflight.has(h)))];
    if (missing.length) { missing.forEach(h => inflight.add(h)); embedMissing(chunks, hs, missing).finally(() => missing.forEach(h => inflight.delete(h))); }
    return hs.map(h => m.get(h) || null);
  }
  async function embedMissing(chunks, hs, missing) {
    const m = loadVecs();
    {
      const texts = missing.map(h => chunks[hs.indexOf(h)]);
      try {
        for (let i = 0; i < texts.length; i += 32) {
          const v = await embed(texts.slice(i, i + 32));
          if (!Array.isArray(v)) return null;
          v.forEach((x, j) => { if (Array.isArray(x)) m.set(missing[i + j], x.map(n => Number(n.toFixed(5)))); });
        }
        persist();
      } catch (e) { /* embedder down → keyword only */ }
    }
  }
  // Pre-embed long texts (called when a zone is saved) so play starts with a warm cache.
  function warm(texts) { for (const t of texts) if (String(t || '').length > 600) vectorsFor(chunk(t)); }
  const qCache = new Map(); // query text → vector (one prompt asks several fits with the same query)
  async function queryVec(q) {
    if (!embed) return null;
    if (qCache.has(q)) return qCache.get(q);
    let v = null;
    try { v = (await embed([q.slice(0, 2000)]))?.[0] || null; } catch (e) { v = null; }
    qCache.set(q, v);
    if (qCache.size > 20) qCache.delete(qCache.keys().next().value);
    return v;
  }

  async function fit(text, query, budget) {
    const t = String(text || '').trim();
    if (!t || t.length <= budget) return t;
    const chunks = chunk(t);
    if (chunks.length <= 1) return `${t.slice(0, budget - 1)}…`;
    // Keyword score
    const qt = tokens(query);
    const toks = chunks.map(c => tokens(c));
    const N = chunks.length; const df = new Map();
    toks.forEach(tk => new Set(tk).forEach(w => df.set(w, (df.get(w) || 0) + 1)));
    const avg = toks.reduce((a, tk) => a + tk.length, 0) / N || 1;
    const bm = toks.map(tk => {
      const tf = new Map(); tk.forEach(w => tf.set(w, (tf.get(w) || 0) + 1));
      let sc = 0;
      for (const w of qt) { const f = tf.get(w); if (!f) continue; const idf = Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5)); sc += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * tk.length / avg)); }
      return sc;
    });
    const maxBm = Math.max(...bm, 0) || 1;
    const cv = vectorsFor(chunks);
    const qv = cv && cv.some(Boolean) ? await queryVec(query) : null;
    const score = chunks.map((c, i) => {
      const kw = bm[i] / maxBm;
      const sem = qv && cv?.[i] ? Math.max(0, cosine(qv, cv[i])) : null;
      return sem === null ? kw : 0.4 * kw + 0.6 * sem;
    });
    // Opening chunk always; then best-scoring chunks while they fit.
    const pick = new Set([0]);
    let used = chunks[0].length;
    for (const i of chunks.map((_, i) => i).slice(1).sort((a, b) => score[b] - score[a])) {
      if (used + chunks[i].length + 4 > budget) continue;
      pick.add(i); used += chunks[i].length + 4;
    }
    let out = ''; let prev = -1;
    for (const i of [...pick].sort((a, b) => a - b)) {
      if (prev >= 0) out += i === prev + 1 ? '\n\n' : '\n\n…\n\n';
      out += chunks[i]; prev = i;
    }
    if (prev < chunks.length - 1) out += '\n\n…';
    if (out.length > budget + 200) out = `${out.slice(0, budget)}…`; // opening chunk alone was huge
    return out;
  }

  return { fit, chunk, warm };
};
