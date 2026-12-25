/**
 * Zone memory — long-term, per playthrough, scoped by person, room and interaction.
 *
 * Every memory is one entry:
 *   { id, kind, scope, text, who: [personIds], roomId, ixId, iaId, turn, ts, open?, resolvedTurn?, vec? }
 *   scope: 'room' (default — recalled through the people involved and the room it happened in)
 *          'zone' (matters beyond its room — recalled in every room and folded into the zone chronicle)
 *   kind: 'moment'  — a line of a scene (narration / what the player said), the raw material
 *         'scene'   — a CHAPTER summary: an interaction is a chapter of its room's book (room = book,
 *                     zone = series); carries { chapter, title }
 *         'fact'    — something a person learned that matters later (from the scene tracker)
 *         'promise' — a promise / bet / deal / dare; stays OPEN (rides every relevant prompt) until resolved
 *         'event'   — a big engine moment (a burst, an interaction completed, a rule's story text)
 *
 * Nothing is capped by count in the prompt sense: recall searches ALL of a playthrough's memories
 * (BM25 keywords, blended with embeddings when an embedder is configured) and boosts ones from the
 * same room / interaction, so moving between lots of interchangeable scenes still finds what matters.
 *
 * Storage: one JSON file per playthrough, kept in memory while in use. A few thousand entries score
 * in milliseconds — no database needed. Everything goes through this module, so the store can be
 * swapped later without touching the engine.
 */
const fs = require('fs');
const path = require('path');
const { tokens } = require('../services/memory-store');

const MAX_ENTRIES = 20000; // a hard safety bound only; recall never sends more than a handful
const newId = () => `zm-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

module.exports = function createZoneMemory({ zonesDir, embed = null }) {
  const cache = new Map(); // "zid/sid" → { entries }
  const dir = (zid) => path.join(zonesDir, zid, 'memory');
  const file = (zid, sid) => path.join(dir(zid), `${sid}.json`);
  const key = (save) => `${save.zoneId}/${save.id}`;

  function load(save) {
    const k = key(save);
    if (cache.has(k)) return cache.get(k);
    let data = { entries: [] };
    try { const f = file(save.zoneId, save.id); if (fs.existsSync(f)) data = { entries: [], ...JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch (e) { /* corrupt → start fresh */ }
    // One-time import of the old capped notes (save.memory = { personId: [text…] }).
    if (save.memory && Object.keys(save.memory).length) {
      const byText = new Map();
      for (const [pid, list] of Object.entries(save.memory)) for (const t of list || []) {
        const e = byText.get(t) || { id: newId(), kind: 'scene', text: String(t), who: [], roomId: '', ixId: '', turn: 0, ts: Date.now() };
        if (!e.who.includes(pid)) e.who.push(pid);
        byText.set(t, e);
      }
      data.entries.unshift(...byText.values());
      save.memory = {};
      cache.set(k, data); persist(save);
    }
    cache.set(k, data);
    return data;
  }
  let writeTimer = new Map();
  function persist(save) {
    const k = key(save);
    clearTimeout(writeTimer.get(k));
    if (save._deleted) return; // work still finishing for a deleted playthrough
    // Coalesce bursts of adds (a scene reply adds several) into one write.
    writeTimer.set(k, setTimeout(() => {
      writeTimer.delete(k);
      const data = cache.get(k);
      if (!data) return;
      try {
        fs.mkdirSync(dir(save.zoneId), { recursive: true });
        const f = file(save.zoneId, save.id);
        fs.writeFileSync(`${f}.tmp`, JSON.stringify(data));
        fs.renameSync(`${f}.tmp`, f);
      } catch (e) { console.error('[ZoneMemory] save failed:', e?.message || e); }
    }, 300));
  }
  async function embedPending(save) {
    if (!embed) return;
    const data = load(save);
    const pending = data.entries.filter(e => !e.vec).slice(-64);
    if (!pending.length) return;
    try {
      const vecs = await embed(pending.map(e => e.text));
      if (!Array.isArray(vecs)) return;
      pending.forEach((e, i) => { if (Array.isArray(vecs[i])) e.vec = vecs[i].map(v => Number(v.toFixed(5))); });
      persist(save);
    } catch (e) { /* embedder down — keyword recall still works */ }
  }

  function add(save, entry) {
    const text = String(entry?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const data = load(save);
    // Same text about the same people in the same scene → one memory.
    const dup = data.entries.find(e => e.text === text && e.iaId === (entry.iaId || '') && e.kind === entry.kind);
    if (dup) { for (const w of entry.who || []) if (!dup.who.includes(w)) dup.who.push(w); if (entry.scope === 'zone') dup.scope = 'zone'; persist(save); return dup; }
    const e = { id: newId(), kind: entry.kind || 'fact', scope: entry.scope === 'zone' ? 'zone' : 'room', text: text.slice(0, 1500), who: [...new Set(entry.who || [])], roomId: entry.roomId || '', ixId: entry.ixId || '',
      iaId: entry.iaId || '', ...(entry.msgId ? { msgId: entry.msgId } : {}), turn: Number(save.turn) || 0, ts: Date.now(), ...(entry.chapter ? { chapter: entry.chapter, title: String(entry.title || '').slice(0, 120) } : {}), ...(entry.kind === 'promise' ? { open: true } : {}) };
    data.entries.push(e);
    if (data.entries.length > MAX_ENTRIES) data.entries.splice(0, data.entries.length - MAX_ENTRIES);
    persist(save);
    embedPending(save).catch(() => {});
    return e;
  }

  // Open promises/bets that involve any of these people.
  function openPromises(save, ids) {
    const set = new Set(ids);
    return load(save).entries.filter(e => e.kind === 'promise' && e.open && e.who.some(w => set.has(w)));
  }
  // What a log message left behind. Editing / rerolling / deleting that message keeps memory in step.
  function dropMsg(save, msgId, onlyMoment = false) {
    if (!msgId) return;
    const data = load(save);
    data.entries = data.entries.filter(e => e.msgId !== msgId || (onlyMoment && e.kind !== 'moment'));
    if (!onlyMoment) for (const e of data.entries) if (e.resolvedBy === msgId) { e.open = true; delete e.resolvedTurn; delete e.resolvedBy; }
    persist(save);
  }
  function resolve(save, id, msgId = '') {
    const e = load(save).entries.find(x => x.id === id);
    if (!e || !e.open) return null;
    e.open = false; e.resolvedTurn = Number(save.turn) || 0; if (msgId) e.resolvedBy = msgId;
    persist(save);
    return e;
  }
  function remove(save, id) {
    const data = load(save);
    const n = data.entries.length;
    data.entries = data.entries.filter(e => e.id !== id);
    if (data.entries.length !== n) persist(save);
    return data.entries.length !== n;
  }

  /**
   * Recall: the most relevant memories for `query`, filtered to a person (who) and/or a room.
   * Same room / same interaction get a boost; memories from the live scene (iaId) are skipped —
   * they're already in the prompt.
   */
  async function recall(save, { query, who = null, roomId = null, onlyRoom = false, scope = null, ixId = null, excludeIa = null, kinds = null, limit = 4, minScore = 0.12, skip = null } = {}) {
    const data = load(save);
    const docs = data.entries.filter(e => (!scope || (e.scope || 'room') === scope) && (!who || e.who.includes(who)) && (!onlyRoom || e.roomId === roomId)
      && (!excludeIa || e.iaId !== excludeIa) && (!kinds || kinds.includes(e.kind)) && !(skip && skip.has(e.id)) && !(e.kind === 'promise' && e.open));
    if (!docs.length) return [];
    const qt = tokens(query);
    const N = docs.length;
    const df = new Map();
    const toks = docs.map(d => { const t = tokens(d.text); new Set(t).forEach(w => df.set(w, (df.get(w) || 0) + 1)); return t; });
    const avg = toks.reduce((a, t) => a + t.length, 0) / N || 1;
    const bm = toks.map(t => {
      if (!qt.length) return 0;
      const tf = new Map(); t.forEach(w => tf.set(w, (tf.get(w) || 0) + 1));
      let sc = 0;
      for (const w of qt) {
        const f = tf.get(w); if (!f) continue;
        const idf = Math.log(1 + (N - (df.get(w) || 0) + 0.5) / ((df.get(w) || 0) + 0.5));
        sc += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * t.length / avg));
      }
      return sc;
    });
    const maxBm = Math.max(...bm, 0) || 1;
    let qv = null;
    if (embed && docs.some(d => d.vec)) { try { qv = (await embed([String(query).slice(0, 2000)]))?.[0] || null; } catch (e) { qv = null; } }
    const lastTurn = Math.max(1, Number(save.turn) || 1);
    const scored = docs.map((d, i) => {
      const kw = bm[i] / maxBm;
      const sem = qv && d.vec ? Math.max(0, cosine(qv, d.vec)) : null;
      let s = sem === null ? kw : 0.4 * kw + 0.6 * sem;
      if (roomId && d.roomId === roomId) s += 0.1;
      if (ixId && d.ixId === ixId) s += 0.12;
      if (d.kind === 'scene' || d.kind === 'event' || d.kind === 'fact') s += 0.05; // distilled > raw lines
      s += 0.05 * (d.turn / lastTurn); // a little recency
      return { d, s };
    }).filter(x => x.s >= minScore).sort((a, b) => b.s - a.s);
    const out = []; const seen = new Set();
    for (const x of scored) {
      const k2 = x.d.text.slice(0, 60);
      if (seen.has(k2)) continue;
      seen.add(k2); out.push(x.d);
      if (out.length >= limit) break;
    }
    return out;
  }
  // The newest memories of a kind for a person (continuity, independent of the query).
  function latest(save, { who = null, kinds = ['scene'], limit = 2, excludeIa = null } = {}) {
    return load(save).entries.filter(e => (!who || e.who.includes(who)) && kinds.includes(e.kind) && (!excludeIa || e.iaId !== excludeIa)).slice(-limit);
  }
  function list(save) { return load(save).entries; }
  // Zone-level entries added after index `from` (for the running chronicle).
  function zoneSince(save, fromTs) { return load(save).entries.filter(e => e.scope === 'zone' && e.kind !== 'moment' && e.ts > (fromTs || 0)); }
  function setScope(save, id, scope) { const e = load(save).entries.find(x => x.id === id); if (!e) return null; e.scope = scope === 'zone' ? 'zone' : 'room'; persist(save); return e; }
  function copy(src, dst) { const data = load(src); cache.set(key(dst), { entries: JSON.parse(JSON.stringify(data.entries)) }); persist(dst); }
  function drop(save) {
    cache.delete(key(save));
    try { fs.rmSync(file(save.zoneId, save.id), { force: true }); } catch (e) { /* gone */ }
  }

  return { add, dropMsg, recall, latest, openPromises, resolve, remove, list, copy, drop, zoneSince, setScope };
};
