import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useError } from '../../context/ErrorContext';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import './CampaignsTab.css';

// Campaigns — characters grouped into one continuing story. Playing any of them uses the campaign's
// shared memory (chapter recaps + recalled moments across sessions and characters), and the current
// chapter's goal steers each session. ▶ Play picks the character and starts a new session.
const rid = () => `ch-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function CampaignsTab() {
  const { characters, api, settings } = useApp();
  const { showSuccess, showError } = useError();
  const navigate = useNavigate();
  const [list, setList] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [selId, setSelId] = useState(null);
  const [genCount, setGenCount] = useState(5);
  const [genGuide, setGenGuide] = useState('');
  const [generating, setGenerating] = useState(false);
  const saveTimer = useRef(null);

  const load = useCallback(() => apiFetch(`${API_BASE}/api/campaigns`).then(d => {
    setList(d?.campaigns || []); setActiveId(d?.activeCampaignId || null);
  }).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);

  const sel = list.find(c => c.id === selId) || null;
  const persist = (c) => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => apiFetch(`${API_BASE}/api/campaigns/${c.id}`, { method: 'PUT', body: JSON.stringify(c) }).catch(() => showError('Could not save campaign')), 400);
  };
  const patch = (p) => { const c = { ...sel, ...p }; setList(l => l.map(x => (x.id === c.id ? c : x))); persist(c); };

  const create = async () => {
    const c = await apiFetch(`${API_BASE}/api/campaigns`, { method: 'POST', body: JSON.stringify({ name: 'New campaign' }) });
    setList(l => [...l, c]); setSelId(c.id);
  };
  const remove = async () => {
    if (!sel || !window.confirm(`Delete campaign “${sel.name}”? (Its memory files stay on disk until you forget them.)`)) return;
    await apiFetch(`${API_BASE}/api/campaigns/${sel.id}`, { method: 'DELETE' });
    setSelId(null); load();
  };
  const setActive = async (id) => {
    await apiFetch(`${API_BASE}/api/campaigns/active`, { method: 'POST', body: JSON.stringify({ id }) });
    setActiveId(id);
  };
  const play = async (charId) => {
    try {
      await setActive(sel.id);
      if (settings?.activeCharacterId !== charId) await api.updateSettings({ activeCharacterId: charId });
      await api.resetSession();
      showSuccess(`Playing “${sel.name}” as ${(characters || []).find(c => c.id === charId)?.name || 'character'}`);
      navigate('/');
    } catch (e) { showError(`Could not start: ${e?.message || e}`); }
  };
  const generate = async () => {
    if (!sel) return;
    if ((sel.plan || []).length && !window.confirm('Replace the current chapter plan with a generated one?')) return;
    setGenerating(true);
    try {
      const d = await apiFetch(`${API_BASE}/api/campaigns/${sel.id}/generate-chapters`, { method: 'POST', body: JSON.stringify({ count: genCount, guidance: genGuide }) });
      if (d?.plan) patch({ plan: d.plan, currentChapter: 0 });
    } catch (e) { showError(`Chapter generator: ${e?.message || e}`); }
    finally { setGenerating(false); }
  };

  const chars = (characters || []).filter(c => !c?.instructor?.enabled);
  const plan = sel?.plan || [];
  const setPlan = (p) => patch({ plan: p });
  const cur = sel?.currentChapter || 0;

  return (
    <div className="camp">
      <div className="camp-list">
        <button type="button" className="btn btn-primary" style={{ width: '100%' }} onClick={create}>+ New Campaign</button>
        {!list.length && <p className="section-hint">No campaigns yet. A campaign groups characters into one continuing story with shared memory across sessions.</p>}
        {list.map(c => (
          <button key={c.id} type="button" className={`camp-item ${c.id === selId ? 'sel' : ''}`} onClick={() => setSelId(c.id)}>
            <span>{c.name}</span>
            {c.id === activeId && <em className="camp-badge">active</em>}
          </button>
        ))}
      </div>

      <div className="camp-editor">
        {!sel && <p className="section-hint" style={{ padding: 12 }}>Pick a campaign or create one.</p>}
        {sel && (
          <>
            <div className="camp-row">
              <input type="text" value={sel.name} onChange={(e) => patch({ name: e.target.value })} style={{ flex: 1, minWidth: 0, fontWeight: 600 }} />
              {sel.id === activeId
                ? <button type="button" className="btn btn-sm btn-secondary" onClick={() => setActive(null)}>Deactivate</button>
                : <button type="button" className="btn btn-sm btn-secondary" onClick={() => setActive(sel.id)}>Make active</button>}
              <button type="button" className="btn btn-sm btn-danger" onClick={remove}>Delete</button>
            </div>

            <div className="form-group">
              <label>Premise</label>
              <textarea rows={3} value={sel.premise || ''} onChange={(e) => patch({ premise: e.target.value })}
                placeholder="What's the overall story? e.g. Sam has moved in with three roommates who've discovered a shared hobby…" />
            </div>

            <div className="form-group">
              <label>Characters</label>
              <div className="camp-chars">
                {chars.map(c => {
                  const on = (sel.characterIds || []).includes(c.id);
                  return (
                    <div key={c.id} className={`camp-char ${on ? 'on' : ''}`}>
                      <label className="camp-check">
                        <input type="checkbox" checked={on} onChange={(e) => patch({ characterIds: e.target.checked ? [...(sel.characterIds || []), c.id] : (sel.characterIds || []).filter(x => x !== c.id) })} />
                        {c.name}
                      </label>
                      {on && <button type="button" className="btn btn-sm btn-primary" onClick={() => play(c.id)} title="Make this campaign active, switch to this character and start a new session">▶ Play</button>}
                    </div>
                  );
                })}
                {!chars.length && <p className="section-hint">No characters yet.</p>}
              </div>
            </div>

            <div className="form-group camp-opts">
              <label className="camp-check"><input type="checkbox" checked={sel.recapOnStart !== false} onChange={(e) => patch({ recapOnStart: e.target.checked })} /> Recap last time at the start of each session</label>
              <label className="camp-check"><input type="checkbox" checked={!!sel.carryCapacity} onChange={(e) => patch({ carryCapacity: e.target.checked })} /> Carry capacity over from the last session</label>
              <label className="camp-check"><input type="checkbox" checked={!!sel.carryScene} onChange={(e) => patch({ carryScene: e.target.checked })} /> Carry the player's scene state (outfit, restraint…) over</label>
            </div>

            <h4 style={{ margin: '14px 0 4px' }}>Chapters <span className="section-hint">— the current chapter's goal steers every session; it advances when a session's recap says the goal was reached</span></h4>
            {plan.map((ch, i) => (
              <div key={ch.id} className={`camp-chapter ${i === cur ? 'cur' : i < cur ? 'done' : ''}`}>
                <div className="camp-row">
                  <span className="camp-num">{i < cur ? '✓' : i === cur ? '▶' : i + 1}</span>
                  <input type="text" value={ch.title} onChange={(e) => setPlan(plan.map(x => (x.id === ch.id ? { ...x, title: e.target.value } : x)))} placeholder="Chapter title" style={{ flex: 1, minWidth: 0 }} />
                  {i !== cur && <button type="button" className="btn btn-sm btn-secondary" onClick={() => patch({ currentChapter: i })} title="Make this the current chapter">Set current</button>}
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setPlan(plan.filter(x => x.id !== ch.id))}>−</button>
                </div>
                <textarea rows={2} value={ch.goal} onChange={(e) => setPlan(plan.map(x => (x.id === ch.id ? { ...x, goal: e.target.value } : x)))} placeholder="Goal — what should happen by the end of this chapter, and who drives it" />
              </div>
            ))}
            {cur >= plan.length && plan.length > 0 && <p className="section-hint">✓ All chapters complete — the campaign continues freely (add more chapters to keep steering).</p>}
            <div className="camp-row" style={{ marginTop: 6 }}>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setPlan([...plan, { id: rid(), title: '', goal: '' }])}>+ Chapter</button>
              <span style={{ flex: 1 }} />
              <input type="number" min="2" max="10" value={genCount} onChange={(e) => setGenCount(parseInt(e.target.value, 10) || 5)} style={{ width: 56 }} title="How many chapters" />
              <button type="button" className="btn btn-sm btn-primary" onClick={generate} disabled={generating}>{generating ? 'Generating…' : '✨ Chapter Generator'}</button>
            </div>
            <input type="text" value={genGuide} onChange={(e) => setGenGuide(e.target.value)} placeholder="Optional guidance for the generator (tone, ending, who leads…)" style={{ marginTop: 4, width: '100%' }} />
            <p className="section-hint" style={{ marginTop: 10 }}>Memory for an active campaign is in chat → ⚙ → 🧠 Memory (chapter recaps, recalled moments, forget).</p>
          </>
        )}
      </div>
    </div>
  );
}

export default CampaignsTab;
