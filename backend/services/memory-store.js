// Long-term memory — per character + persona, across sessions.
//
// Two kinds of memory, both stored in data/memory/<charId>__<personaId>.json:
//   chapters — short dated recaps ("Session 3: …"), written when a session ends (or added by hand);
//              the newest (and any pinned) ride every prompt as "story so far".
//   entries  — individual past messages (cleaned), searched each reply for moments relevant to what
//              is happening now ("recall").
// Search is keyword BM25 out of the box (no extra model); if an embeddings endpoint is configured,
// entries also get vectors and recall blends in semantic similarity.
const fs = require('fs');
const path = require('path');

const STOP = new Set(('a an and are as at be been but by for from had has have he her hers him his i if in into is it its '
  + 'just me my no not of on or our she so that the their them then there they this to too up us was we were what when '
  + 'which who will with you your yours im youre dont cant its thats very more some any all can could would should into out '
  + 'about over than only also back down off now here how why').split(' '));

function tokens(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9'\s-]/g, ' ').split(/\s+/)
    .map(t => t.replace(/^'+|'+$/g, '')).filter(t => t.length > 2 && !STOP.has(t));
}
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}
const rid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

class MemoryStore {
  constructor(dir) {
    this.dir = dir;
    this.cache = new Map();
    this.embedder = null; // async (texts[]) => vectors[] | null
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* exists */ }
  }

  setEmbedder(fn) { this.embedder = typeof fn === 'function' ? fn : null; }

  _file(charId, personaId) {
    const safe = (s) => String(s || 'none').replace(/[^A-Za-z0-9_-]/g, '_');
    return path.join(this.dir, `${safe(charId)}__${safe(personaId)}.json`);
  }
  load(charId, personaId) {
    const f = this._file(charId, personaId);
    if (this.cache.has(f)) return this.cache.get(f);
    let data = { chapters: [], entries: [], sessions: 0 };
    try { if (fs.existsSync(f)) data = { ...data, ...JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch (e) { /* corrupt → start fresh */ }
    this.cache.set(f, data);
    return data;
  }
  save(charId, personaId) {
    const f = this._file(charId, personaId);
    const data = this.cache.get(f);
    if (!data) return;
    try {
      const tmp = `${f}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, f);
    } catch (e) { console.error('[Memory] save failed:', e?.message || e); }
  }

  // Index past messages: [{ msgId, sender, speaker, text, ts }] (already cleaned by the caller).
  addEntries(charId, personaId, session, items) {
    if (!items?.length) return 0;
    const data = this.load(charId, personaId);
    const have = new Set(data.entries.map(e => e.msgId).filter(Boolean));
    let n = 0;
    for (const it of items) {
      if (!it.text || (it.msgId && have.has(it.msgId))) continue;
      data.entries.push({ id: rid('me'), msgId: it.msgId || null, session, ts: it.ts || Date.now(), speaker: it.speaker || '', text: String(it.text).slice(0, 1200) });
      n++;
    }
    if (data.entries.length > 5000) data.entries.splice(0, data.entries.length - 5000); // bounded
    if (n) { this.save(charId, personaId); this._embedPending(charId, personaId).catch(() => {}); }
    return n;
  }

  addChapter(charId, personaId, { session, text, title = '', meta = null, pinned = false }) {
    const t = String(text || '').trim();
    if (!t) return null;
    const data = this.load(charId, personaId);
    const ch = { id: rid('mc'), session: session ?? null, ts: Date.now(), title: String(title || ''), text: t.slice(0, 4000), pinned: !!pinned, ...(meta ? { meta } : {}) };
    data.chapters.push(ch);
    this.save(charId, personaId);
    return ch;
  }
  updateChapter(charId, personaId, id, patch) {
    const data = this.load(charId, personaId);
    const ch = data.chapters.find(c => c.id === id);
    if (!ch) return null;
    if (patch.text !== undefined) ch.text = String(patch.text).slice(0, 4000);
    if (patch.title !== undefined) ch.title = String(patch.title);
    if (patch.pinned !== undefined) ch.pinned = !!patch.pinned;
    this.save(charId, personaId);
    return ch;
  }
  deleteChapter(charId, personaId, id) {
    const data = this.load(charId, personaId);
    data.chapters = data.chapters.filter(c => c.id !== id);
    this.save(charId, personaId);
  }
  deleteEntry(charId, personaId, id) {
    const data = this.load(charId, personaId);
    data.entries = data.entries.filter(e => e.id !== id);
    this.save(charId, personaId);
  }
  forget(charId, personaId, scope, session) {
    const data = this.load(charId, personaId);
    if (scope === 'all') { data.chapters = []; data.entries = []; data.sessions = 0; }
    else if (scope === 'session') {
      data.chapters = data.chapters.filter(c => c.session !== session);
      data.entries = data.entries.filter(e => e.session !== session);
    }
    this.save(charId, personaId);
  }
  nextSession(charId, personaId) {
    const data = this.load(charId, personaId);
    data.sessions = (data.sessions || 0) + 1;
    this.save(charId, personaId);
    return data.sessions;
  }

  // Does any memory mention this phrase? (for [Remembers:x] / conditions)
  remembers(charId, personaId, phrase) {
    const q = String(phrase || '').trim().toLowerCase();
    if (!q) return false;
    const data = this.load(charId, personaId);
    return data.chapters.some(c => c.text.toLowerCase().includes(q)) || data.entries.some(e => e.text.toLowerCase().includes(q));
  }

  // Recall: top entries for a query. excludeMsgIds = messages still in the live context.
  async search(charId, personaId, query, { limit = 4, excludeMsgIds = null, minScore = 0.15 } = {}) {
    const data = this.load(charId, personaId);
    const docs = data.entries.filter(e => !(excludeMsgIds && e.msgId && excludeMsgIds.has(e.msgId)));
    if (!docs.length) return [];
    const qt = tokens(query);
    // BM25
    const N = docs.length;
    const df = new Map();
    const toks = docs.map(d => { const t = tokens(d.text); new Set(t).forEach(w => df.set(w, (df.get(w) || 0) + 1)); return t; });
    const avg = toks.reduce((a, t) => a + t.length, 0) / N || 1;
    const k1 = 1.2, b = 0.75;
    const bm = toks.map((t) => {
      if (!qt.length) return 0;
      const tf = new Map(); t.forEach(w => tf.set(w, (tf.get(w) || 0) + 1));
      let sc = 0;
      for (const w of qt) {
        const f = tf.get(w); if (!f) continue;
        const idf = Math.log(1 + (N - (df.get(w) || 0) + 0.5) / ((df.get(w) || 0) + 0.5));
        sc += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * t.length / avg));
      }
      return sc;
    });
    const maxBm = Math.max(...bm, 0) || 1;
    // Optional semantic blend
    let qv = null;
    if (this.embedder && docs.some(d => d.vec)) {
      try { qv = (await this.embedder([String(query).slice(0, 2000)]))?.[0] || null; } catch (e) { qv = null; }
    }
    const scored = docs.map((d, i) => {
      const kw = bm[i] / maxBm;
      const sem = qv && d.vec ? Math.max(0, cosine(qv, d.vec)) : null;
      const score = sem === null ? kw : (0.4 * kw + 0.6 * sem);
      return { d, score };
    }).filter(x => x.score >= minScore).sort((a, b2) => b2.score - a.score);
    // Spread across sessions/time a little: skip near-duplicates of the same message text.
    const out = []; const seen = new Set();
    for (const x of scored) {
      const key = x.d.text.slice(0, 60);
      if (seen.has(key)) continue;
      seen.add(key); out.push({ ...x.d, score: Number(x.score.toFixed(3)) });
      if (out.length >= limit) break;
    }
    return out;
  }

  async _embedPending(charId, personaId) {
    if (!this.embedder) return;
    const data = this.load(charId, personaId);
    const pending = data.entries.filter(e => !e.vec).slice(-64);
    if (!pending.length) return;
    try {
      const vecs = await this.embedder(pending.map(e => e.text));
      if (Array.isArray(vecs)) pending.forEach((e, i) => { if (Array.isArray(vecs[i])) e.vec = vecs[i].map(v => Number(v.toFixed(5))); });
      this.save(charId, personaId);
    } catch (e) { /* endpoint down — keyword search still works */ }
  }
}

module.exports = { MemoryStore, tokens };
