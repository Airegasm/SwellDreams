import React, { useEffect, useState, useCallback } from 'react';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';

// 🧠 Memory (chat ⚙ menu): what the active character — or the active campaign — remembers about
// this persona: chapter recaps (edit / pin / delete / add a note), recalled moments (search /
// delete), forget this session or everything, and the optional embeddings endpoint.
function MemoryPanel({ onClose }) {
  const [mem, setMem] = useState(null);
  const [q, setQ] = useState('');
  const [entries, setEntries] = useState([]);
  const [note, setNote] = useState('');
  const [embedUrl, setEmbedUrl] = useState('');
  const [embedModel, setEmbedModel] = useState('');
  const [embedMsg, setEmbedMsg] = useState('');
  const [sf, setSf] = useState(null); // { facts, pinned, summary } — this session's Story Facts + summary
  const [newFact, setNewFact] = useState('');
  const loadFacts = useCallback(() => apiFetch(`${API_BASE}/api/story-facts`).then(setSf).catch(() => setSf(null)), []);
  useEffect(() => { loadFacts(); }, [loadFacts]);
  const putFacts = (patch) => apiFetch(`${API_BASE}/api/story-facts`, { method: 'PUT', body: JSON.stringify(patch) }).then(setSf);
  const editFact = (list, i, text) => { const next = [...sf[list]]; if (text.trim()) next[i] = text.trim(); else next.splice(i, 1); putFacts({ [list]: next }); };
  const delFact = (list, i) => putFacts({ [list]: sf[list].filter((_, j) => j !== i) });
  const togglePin = (list, i) => {
    const f = sf[list][i]; const other = list === 'pinned' ? 'facts' : 'pinned';
    putFacts({ [list]: sf[list].filter((_, j) => j !== i), [other]: [...sf[other], f] });
  };
  const addFact = () => newFact.trim() && putFacts({ pinned: [...(sf?.pinned || []), newFact.trim()] }).then(() => setNewFact(''));

  const load = useCallback(() => apiFetch(`${API_BASE}/api/memory`).then(d => {
    setMem(d); setEmbedUrl(d?.embedUrl || ''); setEmbedModel(d?.embedModel || '');
  }).catch(e => setMem({ error: e?.message || 'unavailable' })), []);
  const search = useCallback((text) => apiFetch(`${API_BASE}/api/memory/search?q=${encodeURIComponent(text || '')}`).then(d => setEntries(d?.entries || [])).catch(() => {}), []);
  useEffect(() => { load(); search(''); }, [load, search]);

  const saveChapter = (id, patch) => apiFetch(`${API_BASE}/api/memory/chapter/${id}`, { method: 'PUT', body: JSON.stringify(patch) }).then(load);
  const delChapter = (id) => window.confirm('Delete this memory chapter?') && apiFetch(`${API_BASE}/api/memory/chapter/${id}`, { method: 'DELETE' }).then(load);
  const delEntry = (id) => apiFetch(`${API_BASE}/api/memory/entry/${id}`, { method: 'DELETE' }).then(() => { setEntries(es => es.filter(e => e.id !== id)); load(); });
  const addNote = () => note.trim() && apiFetch(`${API_BASE}/api/memory/chapter`, { method: 'POST', body: JSON.stringify({ text: note, title: 'Note', pinned: true }) }).then(() => { setNote(''); load(); });
  const forget = (scope) => {
    if (!window.confirm(scope === 'all' ? 'Forget EVERYTHING remembered here? This cannot be undone.' : 'Forget everything from the current session?')) return;
    apiFetch(`${API_BASE}/api/memory/forget`, { method: 'POST', body: JSON.stringify({ scope }) }).then(() => { load(); search(q); });
  };
  const saveEmbed = (test) => apiFetch(`${API_BASE}/api/memory/settings`, { method: 'POST', body: JSON.stringify({ embedUrl, embedModel, test }) })
    .then(d => setEmbedMsg(test ? (d?.success ? `✓ works (${d.dims} dimensions)` : `✗ ${d?.error || 'failed'}`) : 'saved'));

  return (
    <div className="pump-setup-overlay" onClick={onClose}>
      <div className="pump-setup-panel mem-panel" onClick={(e) => e.stopPropagation()}>
        <div className="pump-setup-header">
          <strong>🧠 Memory {mem?.scope?.type === 'campaign' ? `— campaign “${mem.scope.name}”` : '— this character'}</strong>
          <button type="button" className="pump-setup-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {sf && (
          <>
            <div className="mem-h">Story Facts (this session)</div>
            <p className="pump-setup-hint">Sent with every reply. Kept current automatically every 2nd reply — fix or delete a wrong one here. 📌 Pinned facts are yours: never rewritten or dropped.</p>
            {['pinned', 'facts'].flatMap(list => (sf[list] || []).map((f, i) => (
              <div key={`${list}-${i}-${f}`} className={`mem-fact ${list === 'pinned' ? 'pinned' : ''}`}>
                <button type="button" className="mem-btn" onClick={() => togglePin(list, i)} title={list === 'pinned' ? 'Unpin (the updater may rewrite it)' : 'Pin (never rewritten or dropped)'}>{list === 'pinned' ? '📌' : '📍'}</button>
                <input type="text" defaultValue={f} onBlur={(e) => e.target.value.trim() !== f && editFact(list, i, e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} />
                <button type="button" className="mem-btn" onClick={() => delFact(list, i)} title="Delete">🗑</button>
              </div>
            )))}
            {!(sf.facts?.length || sf.pinned?.length) && <p className="pump-setup-hint">None yet — they build up after a few replies.</p>}
            <div className="mem-fact">
              <input type="text" value={newFact} onChange={(e) => setNewFact(e.target.value)} placeholder="Add a fact (pinned)…" onKeyDown={(e) => { if (e.key === 'Enter') addFact(); }} />
              <button type="button" className="mem-btn" onClick={addFact} title="Add">＋</button>
            </div>
            <div className="mem-h">Summary of earlier messages</div>
            <textarea rows={4} key={sf.summary} defaultValue={sf.summary} placeholder="Nothing summarized yet — this fills in once older messages leave the window."
              onBlur={(e) => e.target.value !== sf.summary && putFacts({ summary: e.target.value })} />
          </>
        )}
        {mem?.error && <p className="pump-setup-hint">{mem.error}</p>}
        {mem && !mem.error && mem.enabled === false && (
          <p className="pump-setup-hint" style={{ color: 'var(--warning-color, #e0a030)' }}>Memory is <strong>off</strong> for this card — nothing new is remembered or recalled. Turn it on in the character editor (Main tab → “Remember past sessions”), or play it inside a Campaign.</p>
        )}
        {mem && !mem.error && (
          <>
            <p className="pump-setup-hint">Session {mem.currentSession || '—'} · {mem.chapters.length} chapter(s) · {mem.entryCount} remembered moment(s){mem.embedded ? ` · ${mem.embedded} with embeddings` : ''}. The latest chapters ride every reply; a few relevant moments are recalled each turn.</p>

            <div className="mem-h">Chapters</div>
            {!mem.chapters.length && <p className="pump-setup-hint">None yet — a recap is written when a session ends (New Session).</p>}
            {[...mem.chapters].reverse().map(c => (
              <div key={c.id} className={`mem-ch ${c.pinned ? 'pinned' : ''}`}>
                <div className="mem-ch-head">
                  <span>{c.session ? `Session ${c.session}` : 'Note'}{c.title ? ` — ${c.title}` : ''} · {new Date(c.ts).toLocaleDateString()}</span>
                  <span>
                    <button type="button" className="mem-btn" onClick={() => saveChapter(c.id, { pinned: !c.pinned })} title="Pinned chapters are always included">{c.pinned ? '📌' : '📍'}</button>
                    <button type="button" className="mem-btn" onClick={() => delChapter(c.id)} title="Delete">🗑</button>
                  </span>
                </div>
                <textarea rows={3} defaultValue={c.text} onBlur={(e) => e.target.value !== c.text && saveChapter(c.id, { text: e.target.value })} />
              </div>
            ))}
            <div className="mem-row">
              <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a pinned note (e.g. Sam is allergic to latex)" />
              <button type="button" className="pump-setup-nude" onClick={addNote}>Add</button>
            </div>

            <div className="mem-h">Remembered moments</div>
            <div className="mem-row">
              <input type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search(q)} placeholder="Search memories…" />
              <button type="button" className="pump-setup-nude" onClick={() => search(q)}>Search</button>
            </div>
            <div className="mem-entries">
              {entries.map(e => (
                <div key={e.id} className="mem-entry">
                  <span><em>{e.session ? `s${e.session}` : ''} {e.speaker}</em> {e.text.slice(0, 220)}{e.text.length > 220 ? '…' : ''}</span>
                  <button type="button" className="mem-btn" onClick={() => delEntry(e.id)} title="Forget this">✕</button>
                </div>
              ))}
              {!entries.length && <p className="pump-setup-hint">Nothing here.</p>}
            </div>

            <div className="mem-row" style={{ marginTop: 8 }}>
              <button type="button" className="pump-setup-nude" onClick={() => forget('session')}>Forget this session</button>
              <button type="button" className="pump-setup-nude" onClick={() => forget('all')}>Forget everything</button>
            </div>

            <details style={{ marginTop: 10 }}>
              <summary className="mem-h" style={{ cursor: 'pointer' }}>Advanced: semantic search (embeddings)</summary>
              <p className="pump-setup-hint">Optional. Keyword search works with no setup. For meaning-based recall, point this at an OpenAI-compatible embeddings endpoint — e.g. a llama.cpp server started with <code>--embedding</code> and a small embedding model.</p>
              <div className="mem-row">
                <input type="text" value={embedUrl} onChange={(e) => setEmbedUrl(e.target.value)} placeholder="http://ag1:8081" />
                <input type="text" value={embedModel} onChange={(e) => setEmbedModel(e.target.value)} placeholder="model (optional)" style={{ maxWidth: 140 }} />
              </div>
              <div className="mem-row">
                <button type="button" className="pump-setup-nude" onClick={() => saveEmbed(false)}>Save</button>
                <button type="button" className="pump-setup-nude" onClick={() => saveEmbed(true)}>Save &amp; test</button>
                <span className="pump-setup-hint" style={{ margin: 0 }}>{embedMsg}</span>
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}

export default MemoryPanel;
