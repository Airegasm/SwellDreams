import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import { convertStoryCheckpointsToBeats } from '../../utils/checkpointConverter';
import { BEAT_TEMPLATES, EVENT_TEMPLATES } from '../../utils/factoryTemplates';
import ScopeTreeSection from './ScopeTreeSection';
import './StoryBeatsEvents.css';

// Beats & Events — the redesigned checkpoint system.
//   EVENTS = saved, reusable "what happens": a steer (temporary story direction), a Direction Pick
//            (N options; random / the character decides / the player decides in the Choice Bar),
//            and/or actions (a tree). Fired by beats, the "⚡ Fire Event" trigger, buttons, choices.
//   BEATS  = "when", on a capacity timeline per body: an AT beat fires once when that body's capacity
//            crosses a point; a WHILE beat steers the story the whole time capacity is inside a range.
// Beat Sets are swappable (Set Beat Set trigger). Classic checkpoints are converted automatically.

const rid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const TL_MAX = 110; // timeline shows 0–110% so over-inflation beats are visible


function StoryBeatsEvents({ story, updateStory, bodies, cardName = 'card', rowProps = {} }) {
  const { sendWsMessage } = useApp();
  const events = story?.events || [];
  const beatSets = story?.beatSets || [];
  const [selEventId, setSelEventId] = useState(null);
  const [selSetId, setSelSetId] = useState(null);
  const [selBeatId, setSelBeatId] = useState(null);
  const [firedMsg, setFiredMsg] = useState('');
  const [subTab, setSubTab] = useState('events'); // 'events' | 'beats' | 'devices'
  const [prevBody, setPrevBody] = useState('player'); // preview scrubber: whose lane
  const [prevPct, setPrevPct] = useState(null);       // null = preview off

  // ---------------- Story Devices (shared library; each story ticks which are available) ----------------
  const [devLib, setDevLib] = useState([]);
  const [selDevId, setSelDevId] = useState(null);
  const saveTimer = useRef(null);
  useEffect(() => { apiFetch(`${API_BASE}/api/story-devices`).then(d => setDevLib(d?.devices || [])).catch(() => {}); }, []);
  const setLib = (list) => {
    setDevLib(list);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      apiFetch(`${API_BASE}/api/story-devices`, { method: 'PUT', body: JSON.stringify({ devices: list }) }).catch(() => {});
    }, 500);
  };
  const selDev = devLib.find(d => d.id === selDevId) || null;
  const patchDev = (patch) => setLib(devLib.map(d => (d.id === selDev.id ? { ...d, ...patch } : d)));
  const storyDevIds = story?.storyDeviceIds || [];
  const toggleStoryDev = (id, on) => updateStory('storyDeviceIds', on ? [...new Set([...storyDevIds, id])] : storyDevIds.filter(x => x !== id));
  const storyDevices = devLib.filter(d => storyDevIds.includes(d.id));

  // ---------------- Events ----------------
  const selEvent = events.find(e => e.id === selEventId) || events[0] || null;
  const setEvents = (list) => updateStory('events', list);
  const patchEvent = (patch) => setEvents(events.map(e => (e.id === selEvent.id ? { ...e, ...patch } : e)));
  const addEvent = () => {
    const ev = { id: rid('ev'), name: `Event ${events.length + 1}`, steer: { text: '', replies: 3 }, direction: { pick: 'off', replies: 3, options: [] } };
    setEvents([...events, ev]); setSelEventId(ev.id);
  };
  const deleteEvent = () => {
    if (!selEvent || !window.confirm(`Delete event "${selEvent.name}"?`)) return;
    const rest = events.filter(e => e.id !== selEvent.id);
    setEvents(rest); setSelEventId(rest[0]?.id || null);
  };
  const dir = selEvent?.direction || { pick: 'off', replies: 3, options: [] };
  const setDir = (patch) => patchEvent({ direction: { ...dir, ...patch } });
  const setOpt = (id, patch) => setDir({ options: (dir.options || []).map(o => (o.id === id ? { ...o, ...patch } : o)) });

  // ---------------- Beats ----------------
  const selSet = beatSets.find(b => b.id === selSetId) || beatSets.find(b => b.id === story?.defaultBeatSetId) || beatSets[0] || null;
  const setSets = (list) => updateStory('beatSets', list);
  const patchSet = (patch) => setSets(beatSets.map(b => (b.id === selSet.id ? { ...b, ...patch } : b)));
  const beats = selSet?.beats || [];
  const setBeats = (list) => patchSet({ beats: list });
  const selBeat = beats.find(b => b.id === selBeatId) || null;
  const patchBeat = (patch) => setBeats(beats.map(b => (b.id === selBeat.id ? { ...b, ...patch } : b)));
  const addSet = () => {
    const s = { id: rid('bs'), name: beatSets.length ? `Beat Set ${beatSets.length + 1}` : 'Main', beats: [] };
    setSets([...beatSets, s]); setSelSetId(s.id);
    if (!beatSets.length) updateStory('defaultBeatSetId', s.id);
  };
  const deleteSet = () => {
    if (!selSet || !window.confirm(`Delete beat set "${selSet.name}" and its beats?`)) return;
    const rest = beatSets.filter(b => b.id !== selSet.id);
    setSets(rest); setSelSetId(rest[0]?.id || null);
    if (story?.defaultBeatSetId === selSet.id) updateStory('defaultBeatSetId', rest[0]?.id || null);
  };
  const addBeat = (body = 'player', mode = 'at', at = 50) => {
    const b = mode === 'at'
      ? { id: rid('bt'), label: '', body, mode, at, chance: 100, repeat: false, steer: '', steerReplies: 3, eventId: '', when: '' }
      : { id: rid('bt'), label: '', body, mode, from: Math.max(0, at - 10), to: Math.min(100, at + 10), steer: '', when: '' };
    setBeats([...beats, b]); setSelBeatId(b.id);
  };
  const deleteBeat = () => { if (!selBeat) return; setBeats(beats.filter(b => b.id !== selBeat.id)); setSelBeatId(null); };
  // ---- Drag on the timeline: ◆ moves its %, a ▬ bar shifts (or resizes from either end), and
  // dropping on another lane retargets the beat to that person. Live preview; saved on release. ----
  const [drag, setDrag] = useState(null);
  const startDrag = (e, b, mode) => {
    if (e.button !== undefined && e.button !== 0) return; // right-click is delete
    e.stopPropagation();
    const track = e.currentTarget.closest('.sbe-lane-track');
    if (!track) return;
    setSelBeatId(b.id);
    setDrag({ id: b.id, mode, x0: e.clientX, y0: e.clientY, width: track.getBoundingClientRect().width || 1, body0: b.body || 'player', body: b.body || 'player',
      at: b.at ?? 0, from: b.from ?? 0, to: b.to ?? 100, o: { at: b.at ?? 0, from: b.from ?? 0, to: b.to ?? 100 }, moved: false });
  };
  const moveDrag = (e) => {
    if (!drag) return;
    const d = Math.round(((e.clientX - drag.x0) / drag.width) * TL_MAX);
    const clamp = (v) => Math.max(0, Math.min(TL_MAX, v));
    const next = { ...drag, moved: drag.moved || Math.abs(e.clientX - drag.x0) > 3 || Math.abs(e.clientY - drag.y0) > 6 };
    if (drag.mode === 'at') next.at = clamp(drag.o.at + d);
    else if (drag.mode === 'move') { const len = drag.o.to - drag.o.from; next.from = clamp(Math.min(drag.o.from + d, TL_MAX - len)); next.to = next.from + len; }
    else if (drag.mode === 'from') next.from = Math.min(clamp(drag.o.from + d), drag.o.to - 1);
    else if (drag.mode === 'to') next.to = Math.max(clamp(drag.o.to + d), drag.o.from + 1);
    const lane = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.sbe-lane');
    if (lane?.dataset?.body && drag.mode !== 'from' && drag.mode !== 'to') next.body = lane.dataset.body;
    setDrag(next);
  };
  // A beat moved to another person: its gauge, the person named in its wording, and its own
  // actions'/triggers' targets follow (shared Events are left alone — they may serve other beats).
  const retarget = (b, from, to) => {
    if (from === to) return b;
    const fromB = bodies.find(x => x.key === from); const toB = bodies.find(x => x.key === to);
    const toFull = to === 'player' ? '[Player]' : (toB?.name || '');
    const toFirst = to === 'player' ? '[Player]' : (toFull.split(' ')[0] || toFull);
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pairs = [];
    if (from === 'player') { pairs.push(['[Player]', toFull]); if (fromB?.name && fromB.name !== 'Player') pairs.push([fromB.name, toFull]); }
    else if (fromB?.name) { pairs.push([fromB.name, toFull]); const f = fromB.name.split(' ')[0]; if (f && f !== fromB.name) pairs.push([f, toFirst]); }
    const swapText = (t) => {
      if (!t || !toFull) return t;
      let r = String(t);
      for (const [a, z] of pairs) r = a.startsWith('[') ? r.split(a).join(z) : r.replace(new RegExp(`\\b${esc(a)}\\b`, 'g'), z);
      return r;
    };
    const KEYS = ['who', 'target', 'targetMember', 'on', 'body', 'member'];
    const swapKeys = (o) => {
      if (Array.isArray(o)) return o.map(swapKeys);
      if (!o || typeof o !== 'object') return typeof o === 'string' ? swapText(o) : o;
      const out = {};
      for (const [k, v] of Object.entries(o)) out[k] = KEYS.includes(k) && v === from ? to : (k === 'id' || k === 'ref' || k === 'eventId' ? v : swapKeys(v));
      return out;
    };
    return { ...b, body: to, label: swapText(b.label), steer: swapText(b.steer), steerEnd: swapText(b.steerEnd),
      ...(b.sequence ? { sequence: swapKeys(b.sequence) } : {}), ...(b.actions?.inline ? { actions: swapKeys(b.actions) } : {}) };
  };
  const endDrag = () => {
    if (!drag) return;
    const d = drag; setDrag(null);
    if (!d.moved) return;
    setBeats(beats.map(x => {
      if (x.id !== d.id) return x;
      const pos = d.mode === 'at' ? { at: d.at } : { from: d.from, to: d.to };
      return retarget({ ...x, ...pos }, d.body0, d.body);
    }));
  };
  // Track the drag on the WINDOW: dropping onto another lane re-creates the marker under that lane,
  // so element-level move/up handlers would lose the release.
  useEffect(() => {
    if (!drag) return undefined;
    const mv = (e) => moveDrag(e);
    const up = () => endDrag();
    const cancel = () => setDrag(null);
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); };
  }); // re-bound every render so the handlers see the latest drag/beats
  // Where a beat draws right now (its drag preview while dragging).
  const view = (b) => (drag && drag.id === b.id ? { ...b, body: drag.body, at: drag.at, from: drag.from, to: drag.to } : b);

  // Right-click (long-press on touch) a beat on the timeline or in the list → delete it.
  const ctxDeleteBeat = (e, b) => {
    e.preventDefault(); e.stopPropagation();
    if (!window.confirm(`Delete beat "${b.label || (b.mode === 'while' ? `${b.from}–${b.to}%` : `${b.at}%`)}"?`)) return;
    setBeats(beats.filter(x => x.id !== b.id));
    if (selBeatId === b.id) setSelBeatId(null);
  };

  // Convert this story's checkpoints into Beats — losslessly. Every profile × range set becomes a beat
  // set: steer text → ▬ While beats; sequential trigger blocks → ◆ At beats that run the ORIGINAL
  // trigger list (same Fire%/gates/» behaviour); random blocks + Range Scripts → While beats that
  // roll/run each reply. Profiles are flagged migratedToBeats so the old engine stops running their
  // range content; the old data is kept as a backup (Undo restores it).
  const convertOld = () => {
    if (story?.checkpointsMigrated) { window.alert('This story is already converted (use Undo conversion to go back).'); return; }
    const patch = convertStoryCheckpointsToBeats(story);
    if (!patch) { window.alert('Nothing to convert — this story has no checkpoint steer text, triggers or range scripts.'); return; }
    if (!window.confirm(`Convert ${patch._newSetCount} checkpoint set(s) into Beats? The old checkpoints stop running for this story but are kept as a backup (Undo conversion restores them).`)) return;
    const { _newSetCount, ...rest } = patch;
    for (const [k, v] of Object.entries(rest)) updateStory(k, v);
    setSelSetId(rest.defaultBeatSetId);
    setSubTab('beats');
  };
  const undoConvert = () => {
    if (!window.confirm('Undo the conversion? Converted beat sets are removed and the old checkpoints run again.')) return;
    updateStory('beatSets', beatSets.filter(b => !b.fromRangeSet));
    updateStory('checkpointProfiles', (story?.checkpointProfiles || []).map(p => { const { migratedToBeats, ...rest } = p; return rest; }));
    updateStory('characterCheckpointsMigrated', false);
    updateStory('checkpointsMigrated', false);
    setSelSetId(null);
  };

  const bodyName = (key) => bodies.find(b => b.key === key)?.name || (key === 'player' ? 'Player' : key);
  const eventName = (id) => events.find(e => e.id === id)?.name || '';
  const beatSummary = (b) => {
    const pct = b.mode === 'while' ? `${b.from ?? 0}–${b.to ?? 100}%` : `${b.at ?? 0}%`;
    const what = [b.steer ? `“${String(b.steer).slice(0, 40)}${String(b.steer).length > 40 ? '…' : ''}”` : '', b.eventId ? `⚡ ${eventName(b.eventId) || '(missing event)'}` : ''].filter(Boolean).join(' · ');
    return `${b.mode === 'while' ? '▬' : '◆'} ${pct}${b.label ? ` — ${b.label}` : ''}${what ? ` · ${what}` : ''}`;
  };

  const fireNow = (id) => {
    sendWsMessage('fire_event_now', { eventId: id });
    setFiredMsg('fired in the live session ✓'); setTimeout(() => setFiredMsg(''), 2500);
  };

  return (
    <div className="sbe">
      <div className="sbe-subtabs">
        <button type="button" className={subTab === 'events' ? 'on' : ''} onClick={() => setSubTab('events')}>⚡ Events{events.length ? ` (${events.length})` : ''}</button>
        <button type="button" className={subTab === 'beats' ? 'on' : ''} onClick={() => setSubTab('beats')}>◆ Beats{beats.length ? ` (${beats.length})` : ''}</button>
        <button type="button" className={subTab === 'devices' ? 'on' : ''} onClick={() => setSubTab('devices')}>🧰 Story Devices{storyDevIds.length ? ` (${storyDevIds.length})` : ''}</button>
      </div>

      {subTab === 'events' && (<>
      {/* ============================ EVENTS ============================ */}
      <h4 className="sbe-h">Events <span className="section-hint">— what happens</span></h4>
      <p className="section-hint" style={{ marginTop: 0 }}>Save it once, fire it from anywhere: a beat, the “⚡ Fire Event” trigger action (by name), a button or a choice.</p>
      <div className="sbe-bar">
        <select value={selEvent?.id || ''} onChange={(e) => setSelEventId(e.target.value)} disabled={!events.length}>
          {!events.length && <option value="">No events yet</option>}
          {events.map(e => <option key={e.id} value={e.id}>{e.name || '(unnamed)'}</option>)}
        </select>
        <button type="button" className="btn btn-sm btn-secondary" onClick={addEvent}>+ Event</button>
        <select value="" onChange={(e) => {
          const t = EVENT_TEMPLATES.find(x => x.id === e.target.value); if (!t) return;
          const ev = t.make(); setEvents([...events, ev]); setSelEventId(ev.id);
        }} title="Add a ready-made event (editable copy)">
          <option value="">+ From template…</option>
          {EVENT_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {selEvent && <button type="button" className="btn btn-sm btn-secondary" onClick={() => fireNow(selEvent.id)} title="Run this event in the live chat session now (testing)">⚡ Fire now</button>}
        {selEvent && <button type="button" className="btn btn-sm btn-danger" onClick={deleteEvent}>Delete</button>}
        {firedMsg && <em className="section-hint">{firedMsg}</em>}
      </div>

      {selEvent && (
        <div className="sbe-card">
          <div className="form-group">
            <label>Name</label>
            <input type="text" value={selEvent.name || ''} onChange={(e) => patchEvent({ name: e.target.value })} placeholder="e.g. Mia takes over" />
          </div>

          <div className="form-group">
            <label>Steer <span className="section-hint">— a direction the story follows for a few replies (optional)</span></label>
            <textarea rows={2} value={selEvent.steer?.text || ''} onChange={(e) => patchEvent({ steer: { ...(selEvent.steer || {}), text: e.target.value } })}
              placeholder="e.g. [Char] gets impatient and starts teasing [Player] about how slowly this is going." />
            <div className="sbe-inline">for <input type="number" min="1" max="50" value={selEvent.steer?.replies ?? 3}
              onChange={(e) => patchEvent({ steer: { ...(selEvent.steer || {}), replies: Math.max(1, parseInt(e.target.value, 10) || 1) } })} /> replies</div>
            {String(selEvent.steer?.text || '').trim() && (<>
              <input type="text" value={selEvent.steer?.endText || ''} onChange={(e) => patchEvent({ steer: { ...(selEvent.steer || {}), endText: e.target.value } })}
                placeholder="When it ends… (optional guidance for the reply after)" style={{ marginTop: 4 }} />
              <textarea rows={2} value={selEvent.steer?.roundNotes || ''} onChange={(e) => patchEvent({ steer: { ...(selEvent.steer || {}), roundNotes: e.target.value } })}
                placeholder="Round by round (optional, one line per round — the last repeats)" style={{ marginTop: 4 }} />
            </>)}
          </div>

          <div className="form-group">
            <label>Direction Pick <span className="section-hint">— offer a few ways the story can go; one becomes the steer</span></label>
            <div className="sbe-inline">
              <select value={dir.pick || 'off'} onChange={(e) => setDir({ pick: e.target.value })}>
                <option value="off">Off</option>
                <option value="random">🎲 Random</option>
                <option value="char">🧠 The character decides (AI picks what fits the scene)</option>
                <option value="player">👆 The player decides (Choice Bar)</option>
              </select>
              {dir.pick === 'char' && (<>by <select value={dir.by || 'base'} onChange={(e) => setDir({ by: e.target.value })} title="Who makes the pick (the AI picks in their voice)">
                {bodies.filter(b => b.key !== 'player').map(b => <option key={b.key} value={b.key}>{b.name}</option>)}
              </select></>)}
              {(dir.pick === 'char' || dir.pick === 'random') && (<>pick <input type="number" min="1" max="10" value={dir.count ?? 1}
                onChange={(e) => setDir({ count: Math.max(1, parseInt(e.target.value, 10) || 1) })} title="How many options to pick" /></>)}
              {dir.pick && dir.pick !== 'off' && (<>for <input type="number" min="1" max="50" value={dir.replies ?? 3}
                onChange={(e) => setDir({ replies: Math.max(1, parseInt(e.target.value, 10) || 1) })} /> replies</>)}
            </div>
            {dir.pick === 'player' && (
              <label className="inline-check" style={{ marginTop: 4 }} title="Mandatory: the choice bar has no ✕ — the story waits for a pick (use when the choice changes the story)">
                <input type="checkbox" checked={!!dir.mandatory} onChange={(e) => setDir({ mandatory: e.target.checked })} /> Mandatory (no dismiss)
              </label>
            )}
            {dir.pick && dir.pick !== 'off' && <p className="section-hint" style={{ margin: '2px 0 0' }}>Follow-ups can react to this pick: <code>[LastPick]</code>, <code>[LastPickBy]</code>, <code>[EventPick:{selEvent.name || 'this event'}]</code> — and option conditions like <code>LastPick contains "Teases"</code>.</p>}
            {dir.pick && dir.pick !== 'off' && (
              <div className="sbe-opts">
                {(dir.options || []).map(o => (
                  <div key={o.id} className="sbe-opt">
                    <input type="text" value={o.short || ''} onChange={(e) => setOpt(o.id, { short: e.target.value })} placeholder="Short name (button)" className="sbe-opt-short" />
                    <input type="text" value={o.text || ''} onChange={(e) => setOpt(o.id, { text: e.target.value })} placeholder="What happens — the steer text" className="sbe-opt-text" />
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => setDir({ options: dir.options.filter(x => x.id !== o.id) })}>−</button>
                    <div className="sbe-opt-more">
                      <input type="text" value={o.when || ''} onChange={(e) => setOpt(o.id, { when: e.target.value })}
                        placeholder={'only if… e.g. LastPick contains "Teases"'} title="Offer this option only when the condition holds ([If] syntax, no brackets)" />
                      <select value={o.thenEventId || ''} onChange={(e) => setOpt(o.id, { thenEventId: e.target.value })} title="If this option is picked, fire another event next (e.g. another member reacts)">
                        <option value="">then: —</option>
                        {events.filter(e => e.id !== selEvent.id).map(e => <option key={e.id} value={e.id}>then ⚡ {e.name}</option>)}
                      </select>
                    </div>
                  </div>
                ))}
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => setDir({ options: [...(dir.options || []), { id: rid('op'), short: '', text: '' }] })}>+ Option</button>
              </div>
            )}
          </div>

          <div className="form-group">
            <label>Use a story device <span className="section-hint">— pick one of this story's devices and use it for a few rounds</span></label>
            {(() => {
              const dp = selEvent.devicePick || { pick: 'off', on: 'player', by: '', replies: 3, deviceIds: [] };
              const setDp = (patch) => patchEvent({ devicePick: { ...dp, ...patch } });
              return (
                <>
                  <div className="sbe-inline" style={{ flexWrap: 'wrap' }}>
                    <select value={dp.pick || 'off'} onChange={(e) => setDp({ pick: e.target.value })}>
                      <option value="off">Off</option>
                      <option value="random">🎲 Any item</option>
                      <option value="char">🧠 The character decides</option>
                      <option value="player">👆 The player decides</option>
                    </select>
                    {dp.pick && dp.pick !== 'off' && (<>
                      on <select value={dp.on || 'player'} onChange={(e) => setDp({ on: e.target.value })}>
                        {bodies.map(b => <option key={b.key} value={b.key}>{b.name}</option>)}
                      </select>
                      by <select value={dp.by || ''} onChange={(e) => setDp({ by: e.target.value })} title="Who uses it on them — the story shows that person doing it">
                        <option value="">Story decides</option>
                        {bodies.map(b => <option key={b.key} value={b.key === 'player' ? '[Player]' : b.name}>{b.name}</option>)}
                        {dp.by && dp.by !== '[Player]' && !bodies.some(b => b.name === dp.by) && <option value={dp.by}>{dp.by}</option>}
                      </select>
                      for <input type="number" min="0" max="50" value={dp.replies ?? 3} onChange={(e) => setDp({ replies: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                        title="0 = until removed" /> rounds <span className="section-hint">(0 = until removed)</span>
                    </>)}
                  </div>
                  {dp.pick && dp.pick !== 'off' && (
                    <div className="sbe-inline" style={{ flexWrap: 'wrap', gap: 14 }}>
                      <label className="inline-check" title="Happens on its own now and then — only when one of the items fits what was just said; the story works it in over the next reply or two">
                        <input type="checkbox" checked={!!dp.random} onChange={(e) => setDp({ random: e.target.checked, ...(e.target.checked ? {} : { recurring: false }) })} /> Random
                      </label>
                      <label className="inline-check" style={{ opacity: dp.random ? 1 : 0.45 }} title="Can happen again later in the session (after the item comes off), not just once">
                        <input type="checkbox" disabled={!dp.random} checked={!!dp.random && !!dp.recurring} onChange={(e) => setDp({ recurring: e.target.checked })} /> Recurring
                      </label>
                    </div>
                  )}
                  {dp.pick && dp.pick !== 'off' && (<>
                    <input type="text" value={dp.endText || ''} onChange={(e) => setDp({ endText: e.target.value })} placeholder="When it comes off… (optional — overrides the device's own)" style={{ marginTop: 4 }} />
                    <textarea rows={2} value={dp.roundNotes || ''} onChange={(e) => setDp({ roundNotes: e.target.value })} placeholder="Round by round (optional — overrides the device's own)" style={{ marginTop: 4 }} />
                  </>)}
                  {dp.pick && dp.pick !== 'off' && (
                    storyDevices.length ? (
                      <div className="sbe-inline" style={{ flexWrap: 'wrap' }}>
                        <span className="section-hint">From:</span>
                        {storyDevices.map(d => {
                          const only = dp.deviceIds || [];
                          const on = !only.length || only.includes(d.id);
                          return (
                            <label key={d.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                              <input type="checkbox" checked={on} onChange={(e) => {
                                const base = only.length ? only : storyDevices.map(x => x.id);
                                const next = e.target.checked ? [...new Set([...base, d.id])] : base.filter(x => x !== d.id);
                                setDp({ deviceIds: next.length === storyDevices.length ? [] : next });
                              }} /> {d.name}
                            </label>
                          );
                        })}
                      </div>
                    ) : <p className="section-hint">No devices available in this story yet — add/tick some in the 🧰 Story Devices tab.</p>
                  )}
                </>
              );
            })()}
          </div>

          <div className="form-group">
            <label>Then fire event <span className="section-hint">— after this event finishes (after the player's pick, if they're choosing)</span></label>
            <select value={selEvent.thenEventId || ''} onChange={(e) => patchEvent({ thenEventId: e.target.value })}>
              <option value="">— none —</option>
              {events.filter(e => e.id !== selEvent.id).map(e => <option key={e.id} value={e.id}>⚡ {e.name}</option>)}
            </select>
          </div>

          <div className="form-group">
            <ScopeTreeSection label="Actions" hint="optional — messages, pump control, choices, scene-state changes… runs when the event fires"
              refValue={selEvent.actions || {}} onChange={(ref) => patchEvent({ actions: ref })}
              defaultName={selEvent.name || 'Event'} source={`from card: ${cardName}`} rowProps={rowProps} />
          </div>
        </div>
      )}

      </>)}

      {subTab === 'beats' && (<>
      {/* ============================ BEATS ============================ */}
      <h4 className="sbe-h" style={{ marginTop: 18 }}>Beats <span className="section-hint">— when it happens</span></h4>
      <p className="section-hint" style={{ marginTop: 0 }}>◆ <strong>At</strong> beats fire once when that person's capacity reaches a point. ▬ <strong>While</strong> beats steer the story the whole time capacity is inside a range.</p>
      <div className="sbe-bar">
        <select value={selSet?.id || ''} onChange={(e) => { setSelSetId(e.target.value); setSelBeatId(null); }} disabled={!beatSets.length}>
          {!beatSets.length && <option value="">No beat sets yet</option>}
          {beatSets.map(b => <option key={b.id} value={b.id}>{b.name}{b.id === story?.defaultBeatSetId ? ' (default)' : ''}</option>)}
        </select>
        {selSet && <input type="text" value={selSet.name || ''} onChange={(e) => patchSet({ name: e.target.value })} style={{ flex: 1, minWidth: 90 }} />}
        <button type="button" className="btn btn-sm btn-secondary" onClick={addSet}>+ Set</button>
        <select value="" onChange={(e) => {
          const t = BEAT_TEMPLATES.find(x => x.id === e.target.value); if (!t) return;
          const set = { id: `bs-${Date.now().toString(36)}`, name: t.name, beats: t.make() };
          setSets([...beatSets, set]); setSelSetId(set.id);
          if (!beatSets.length) updateStory('defaultBeatSetId', set.id);
        }} title="Add a ready-made beat set (editable copy)">
          <option value="">+ From template…</option>
          {BEAT_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {selSet && <button type="button" className="btn btn-sm btn-secondary" disabled={selSet.id === story?.defaultBeatSetId} onClick={() => updateStory('defaultBeatSetId', selSet.id)}>Set Default</button>}
        {selSet && <button type="button" className="btn btn-sm btn-danger" onClick={deleteSet}>Delete</button>}
      </div>

      {selSet && (
        <>
          {/* Timeline — one lane per person. Click empty lane space to add an At beat there. */}
          <div className="sbe-timeline">
            <div className="sbe-scale">{[0, 25, 50, 75, 100].map(p => <span key={p} style={{ left: `${(p / TL_MAX) * 100}%` }}>{p}%</span>)}</div>
            {bodies.map(body => (
              <div key={body.key} className={`sbe-lane ${drag?.moved && drag.body === body.key && drag.body !== drag.body0 ? 'drop' : ''}`} data-body={body.key}>
                <div className="sbe-lane-name" title={body.name}>{body.name}</div>
                <div className="sbe-lane-track" title="Click to add an At beat here"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    const pct = Math.max(0, Math.min(TL_MAX, Math.round((((e.clientX - r.left) / r.width) * TL_MAX) / 5) * 5));
                    addBeat(body.key, 'at', pct);
                  }}>
                  {beats.map(view).filter(b => (b.body || 'player') === body.key && b.mode === 'while').map(b => (
                    <div key={b.id} className={`sbe-seg ${selBeatId === b.id ? 'sel' : ''}`} title={`${beatSummary(b)}\n(drag to move — onto another person to retarget · right-click to delete)`}
                      style={{ left: `${(Math.min(TL_MAX, b.from ?? 0) / TL_MAX) * 100}%`, width: `${Math.max(1, (Math.min(TL_MAX, b.to ?? 100) - Math.min(TL_MAX, b.from ?? 0)) / TL_MAX * 100)}%` }}
                      onClick={(e) => { e.stopPropagation(); setSelBeatId(b.id); }} onContextMenu={(e) => ctxDeleteBeat(e, beats.find(x => x.id === b.id) || b)}
                      onPointerDown={(e) => startDrag(e, beats.find(x => x.id === b.id) || b, 'move')}>
                      <span className="sbe-seg-h left" onPointerDown={(e) => startDrag(e, beats.find(x => x.id === b.id) || b, 'from')} />
                      <span className="sbe-seg-h right" onPointerDown={(e) => startDrag(e, beats.find(x => x.id === b.id) || b, 'to')} />
                      {drag?.id === b.id && drag.moved && <span className="sbe-drag-tip">{b.from}–{b.to}%</span>}
                    </div>
                  ))}
                  {beats.map(view).filter(b => (b.body || 'player') === body.key && b.mode !== 'while').map(b => (
                    <div key={b.id} className={`sbe-mark ${selBeatId === b.id ? 'sel' : ''}`} title={`${beatSummary(b)}\n(drag to move — onto another person to retarget · right-click to delete)`}
                      style={{ left: `${(Math.min(TL_MAX, b.at ?? 0) / TL_MAX) * 100}%` }}
                      onClick={(e) => { e.stopPropagation(); setSelBeatId(b.id); }} onContextMenu={(e) => ctxDeleteBeat(e, beats.find(x => x.id === b.id) || b)}
                      onPointerDown={(e) => startDrag(e, beats.find(x => x.id === b.id) || b, 'at')}>◆{drag?.id === b.id && drag.moved && <span className="sbe-drag-tip">{b.at}%</span>}</div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Preview scrubber: what's steering at a given %, and which At beats would have fired by then. */}
          <div className="sbe-preview">
            <span className="section-hint">Preview</span>
            <select value={prevBody} onChange={(e) => setPrevBody(e.target.value)}>
              {bodies.map(b => <option key={b.key} value={b.key}>{b.name}</option>)}
            </select>
            <input type="range" min="0" max="110" value={prevPct ?? 0} onChange={(e) => setPrevPct(parseInt(e.target.value, 10))} style={{ flex: 1, minWidth: 120 }} />
            <span style={{ minWidth: 42, textAlign: 'right' }}>{prevPct == null ? 'off' : `${prevPct}%`}</span>
            {prevPct != null && <button type="button" className="btn btn-sm btn-secondary" onClick={() => setPrevPct(null)}>Hide</button>}
          </div>
          {prevPct != null && (() => {
            const lane = beats.filter(b => (b.body || 'player') === prevBody);
            const steering = lane.filter(b => b.mode === 'while' && prevPct >= (Number(b.from) || 0) && prevPct <= (b.to === '' || b.to == null ? 1000 : Number(b.to)));
            const fired = lane.filter(b => b.mode !== 'while' && (Number(b.at) || 0) <= prevPct).sort((a, b) => (a.at || 0) - (b.at || 0));
            return (
              <div className="sbe-card sbe-preview-out">
                <div><strong>Steering at {prevPct}%</strong>{!steering.length && <span className="section-hint"> — nothing</span>}</div>
                {steering.map(b => <div key={b.id} className="sbe-prev-line" onClick={() => setSelBeatId(b.id)}>▬ {b.label || `${b.from}–${b.to}%`}{b.steer ? `: ${String(b.steer).slice(0, 140)}${String(b.steer).length > 140 ? '…' : ''}` : ''}{b.actions ? ' · runs actions each reply' : ''}{b.when ? ` · only if ${b.when}` : ''}</div>)}
                <div style={{ marginTop: 6 }}><strong>Would have fired by {prevPct}%</strong>{!fired.length && <span className="section-hint"> — nothing</span>}</div>
                {fired.map(b => <div key={b.id} className="sbe-prev-line" onClick={() => setSelBeatId(b.id)}>◆ {b.at}% {b.label || ''}{b.eventId ? ` → ⚡ ${eventName(b.eventId)}` : ''}{b.sequence?.length ? ` · ${b.sequence.length} trigger(s)` : ''}{b.chance != null && Number(b.chance) < 100 ? ` · ${b.chance}% chance` : ''}{b.when ? ` · only if ${b.when}` : ''}</div>)}
                <p className="section-hint" style={{ margin: '6px 0 0' }}>Conditions (“only if”) and chances are shown, not evaluated. To try one for real, use ⚡ Fire now on its event.</p>
              </div>
            );
          })()}

          <div className="sbe-bar">
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => addBeat(bodies[0]?.key || 'player', 'at', 50)}>+ At beat</button>
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => addBeat(bodies[0]?.key || 'player', 'while', 50)}>+ While beat</button>
          </div>

          {/* List view (also the mobile-friendly view) — sorted by % within each person. */}
          <div className="sbe-list">
            {bodies.map(body => {
              const mine = beats.filter(b => (b.body || 'player') === body.key)
                .sort((a, b) => (a.mode === 'while' ? a.from : a.at) - (b.mode === 'while' ? b.from : b.at));
              if (!mine.length) return null;
              return (
                <div key={body.key}>
                  <div className="sbe-list-h">{body.name}</div>
                  {mine.map(b => (
                    <button key={b.id} type="button" className={`sbe-list-row ${selBeatId === b.id ? 'sel' : ''}`} onClick={() => setSelBeatId(b.id)} onContextMenu={(e) => ctxDeleteBeat(e, b)} title="Right-click to delete">{beatSummary(b)}</button>
                  ))}
                </div>
              );
            })}
            {!beats.length && <p className="section-hint">No beats yet — click a lane above or use + At / + While.</p>}
          </div>

          {selBeat && (
            <div className="sbe-card">
              <div className="sbe-inline" style={{ flexWrap: 'wrap' }}>
                <select value={selBeat.body || 'player'} onChange={(e) => patchBeat({ body: e.target.value })} title="Whose capacity">
                  {bodies.map(b => <option key={b.key} value={b.key}>{b.name}</option>)}
                </select>
                <select value={selBeat.mode || 'at'} onChange={(e) => patchBeat(e.target.value === 'while'
                  ? { mode: 'while', from: Math.max(0, (selBeat.at ?? 50) - 10), to: Math.min(100, (selBeat.at ?? 50) + 10) }
                  : { mode: 'at', at: selBeat.from ?? 50 })}>
                  <option value="at">◆ At (fires once)</option>
                  <option value="while">▬ While (steers in a range)</option>
                </select>
                {selBeat.mode === 'while' ? (<>
                  <input type="number" min="0" max="200" value={selBeat.from ?? 0} onChange={(e) => patchBeat({ from: parseInt(e.target.value, 10) || 0 })} />–
                  <input type="number" min="0" max="200" value={selBeat.to ?? 100} onChange={(e) => patchBeat({ to: parseInt(e.target.value, 10) || 0 })} />%
                </>) : (<>
                  at <input type="number" min="0" max="200" value={selBeat.at ?? 0} onChange={(e) => patchBeat({ at: parseInt(e.target.value, 10) || 0 })} />%
                </>)}
              </div>
              <div className="form-group">
                <label>Label <span className="section-hint">(optional, for you)</span></label>
                <input type="text" value={selBeat.label || ''} onChange={(e) => patchBeat({ label: e.target.value })} placeholder="e.g. Mia notices" />
              </div>
              <div className="form-group">
                <label>Steer <span className="section-hint">{selBeat.mode === 'while' ? '— sent every reply while in range' : '— a direction for the next few replies'}</span></label>
                <textarea rows={2} value={selBeat.steer || ''} onChange={(e) => patchBeat({ steer: e.target.value })}
                  placeholder={selBeat.mode === 'while' ? 'e.g. [Char] is getting nervous and keeps checking on [Player].' : 'e.g. [Char] notices how round [Player] has become and comments on it.'} />
                {selBeat.mode !== 'while' && (
                  <div className="sbe-inline">for <input type="number" min="1" max="50" value={selBeat.steerReplies ?? 3}
                    onChange={(e) => patchBeat({ steerReplies: Math.max(1, parseInt(e.target.value, 10) || 1) })} /> replies</div>
                )}
              </div>
              {selBeat.mode !== 'while' && String(selBeat.steer || '').trim() && (
                <div className="form-group">
                  <input type="text" value={selBeat.steerEnd || ''} onChange={(e) => patchBeat({ steerEnd: e.target.value })} placeholder="When the steer ends… (optional guidance for the reply after)" />
                  <textarea rows={2} value={selBeat.steerRounds || ''} onChange={(e) => patchBeat({ steerRounds: e.target.value })} placeholder="Round by round (optional, one line per round)" style={{ marginTop: 4 }} />
                </div>
              )}
              {Array.isArray(selBeat.sequence) && selBeat.sequence.length > 0 && (
                <p className="section-hint">Runs {selBeat.sequence.length} converted checkpoint trigger(s) in order (same Fire% / gates as before). <button type="button" className="btn btn-sm btn-link" style={{ padding: 0 }} onClick={() => { if (window.confirm('Remove the converted triggers from this beat?')) patchBeat({ sequence: [] }); }}>remove</button></p>
              )}
              {Array.isArray(selBeat.randomBlocks) && selBeat.randomBlocks.length > 0 && (
                <p className="section-hint">Rolls {selBeat.randomBlocks.length} converted random block(s) each reply while in range. <button type="button" className="btn btn-sm btn-link" style={{ padding: 0 }} onClick={() => { if (window.confirm('Remove the converted random blocks?')) patchBeat({ randomBlocks: [] }); }}>remove</button></p>
              )}
              <div className="form-group">
                <ScopeTreeSection defaultOnce={selBeat.mode === 'while'} label={selBeat.mode === 'while' ? 'Actions each reply (while in range)' : 'Actions'}
                  hint={selBeat.mode === 'while' ? 'like the old Range Script — runs every reply inside the range' : 'run once when the beat fires'}
                  refValue={selBeat.actions || {}} onChange={(ref) => patchBeat({ actions: ref })}
                  defaultName={selBeat.label || 'Beat'} source={`from card: ${cardName}`} rowProps={rowProps} />
              </div>
              {selBeat.mode !== 'while' && (
                <div className="form-group">
                  <label>Fire event</label>
                  <select value={selBeat.eventId || ''} onChange={(e) => patchBeat({ eventId: e.target.value })}>
                    <option value="">— none —</option>
                    {events.map(e => <option key={e.id} value={e.id}>⚡ {e.name}</option>)}
                  </select>
                </div>
              )}
              <div className="form-group">
                <label>Only if <span className="section-hint">(optional condition, [If] syntax without brackets)</span></label>
                <input type="text" value={selBeat.when || ''} onChange={(e) => patchBeat({ when: e.target.value })}
                  placeholder={'e.g. CharEmotion:Mia = "defiant" and not CharRestraint:Mia'} />
              </div>
              {selBeat.mode !== 'while' && (
                <div className="sbe-inline">
                  Chance <input type="number" min="0" max="100" value={selBeat.chance ?? 100} onChange={(e) => patchBeat({ chance: Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0)) })} />%
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 12 }}>
                    <input type="checkbox" checked={!!selBeat.repeat} onChange={(e) => patchBeat({ repeat: e.target.checked })} />
                    Re-arm if capacity drops back below
                  </label>
                </div>
              )}
              <div className="sbe-bar" style={{ marginTop: 8 }}>
                <button type="button" className="btn btn-sm btn-danger" onClick={deleteBeat}>Delete beat</button>
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => setSelBeatId(null)}>Done</button>
              </div>
            </div>
          )}
        </>
      )}
      </>)}

      {subTab === 'devices' && (<>
        {/* ============================ STORY DEVICES ============================ */}
        <h4 className="sbe-h">Story Devices <span className="section-hint">— props used on someone (not pumps)</span></h4>
        <p className="section-hint" style={{ marginTop: 0 }}>A shared library across all cards — gags, cuffs, a timer, a camera… Tick the ones <strong>available in this story</strong>; an event's “Use a story device” then picks one for a few rounds.</p>
        <div className="sbe-bar">
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => {
            const d = { id: rid('dev'), name: `Device ${devLib.length + 1}`, description: '', usage: '' };
            setLib([...devLib, d]); setSelDevId(d.id);
          }}>+ Device</button>
        </div>
        {!devLib.length && <p className="section-hint">No devices yet.</p>}
        {devLib.map(d => (
          <div key={d.id} className={`sbe-dev-row ${selDevId === d.id ? 'sel' : ''}`}>
            <label title="Available in this story">
              <input type="checkbox" checked={storyDevIds.includes(d.id)} onChange={(e) => toggleStoryDev(d.id, e.target.checked)} />
            </label>
            <button type="button" className="sbe-list-row" style={{ flex: 1 }} onClick={() => setSelDevId(selDevId === d.id ? null : d.id)}>
              {d.name}{d.description ? <span className="section-hint"> — {d.description.slice(0, 60)}{d.description.length > 60 ? '…' : ''}</span> : null}
            </button>
          </div>
        ))}
        {selDev && (
          <div className="sbe-card">
            <div className="form-group"><label>Name</label>
              <input type="text" value={selDev.name} onChange={(e) => patchDev({ name: e.target.value })} placeholder="e.g. Ball gag" /></div>
            <div className="form-group"><label>Description <span className="section-hint">— what it is / looks like</span></label>
              <textarea rows={2} value={selDev.description || ''} onChange={(e) => patchDev({ description: e.target.value })} placeholder="e.g. a red rubber ball on a leather strap" /></div>
            <div className="form-group"><label>How it's used on someone</label>
              <textarea rows={2} value={selDev.usage || ''} onChange={(e) => patchDev({ usage: e.target.value })} placeholder="e.g. buckled behind the head; muffles speech to moans" /></div>
            <div className="form-group"><label>Round by round <span className="section-hint">— optional, one line per round while it's on (the last repeats)</span></label>
              <textarea rows={3} value={selDev.roundNotes || ''} onChange={(e) => patchDev({ roundNotes: e.target.value })} placeholder={'e.g.\ndrool starts to gather\nwords turn to muffled moans\njaw aches; they stop trying to talk'} /></div>
            <div className="form-group"><label>When it comes off</label>
              <input type="text" value={selDev.endText || ''} onChange={(e) => patchDev({ endText: e.target.value })} placeholder="e.g. the gag is unbuckled; they gasp and wipe their chin" /></div>
            <div className="sbe-bar">
              <button type="button" className="btn btn-sm btn-danger" onClick={() => {
                if (!window.confirm(`Delete “${selDev.name}” from the shared library (all cards)?`)) return;
                setLib(devLib.filter(d => d.id !== selDev.id)); setSelDevId(null);
                if (storyDevIds.includes(selDev.id)) toggleStoryDev(selDev.id, false);
              }}>Delete from library</button>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setSelDevId(null)}>Done</button>
            </div>
          </div>
        )}
      </>)}
    </div>
  );
}

export default StoryBeatsEvents;
