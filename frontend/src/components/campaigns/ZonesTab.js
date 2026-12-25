import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useError } from '../../context/ErrorContext';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import { newId, validTargets, equipPoints, unequip } from './zoneRules';
import { ATTITUDES, EMOTIONS } from '../../constants/stateValues';
import ZoneRulesTab from './ZoneRulesTab';
import ZoneInteractionsTab from './ZoneInteractionsTab';
import WandText from './WandText';
import { checkMinorCues } from '../../utils/minorCheck';
import './Zones.css';

// Zones — MUD-style campaigns: a zone scenario, rooms (sub-scenario, exits, furniture, items on the
// ground), and characters/personas copied in from the library with their own inventory + equipment.
// Only items on the zone's equip list (chosen from the World) can appear here. Autosaves.
const img = (src) => (src && src.startsWith('/') ? `${API_BASE}${src}` : src);

function ZonesTab() {
  const { characters, personas } = useApp();
  const { showError } = useError();
  const [list, setList] = useState([]);
  const [world, setWorld] = useState({ slots: [], items: [] });
  const [zone, setZone] = useState(null);
  const [status, setStatus] = useState('');
  const timer = useRef(null);
  const pending = useRef(null);

  const [missing, setMissing] = useState([]); // built-in campaigns that were deleted
  const loadList = useCallback(() => {
    apiFetch(`${API_BASE}/api/zones/builtin`).then(d => setMissing((d?.campaigns || []).filter(c => !c.installed))).catch(() => {});
    return apiFetch(`${API_BASE}/api/zones`).then(d => setList(d?.zones || [])).catch(() => {});
  }, []);
  useEffect(() => {
    loadList();
    apiFetch(`${API_BASE}/api/world`).then(setWorld).catch(() => {});
  }, [loadList]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const z = pending.current; pending.current = null;
    if (!z) return;
    try { await apiFetch(`${API_BASE}/api/zones/${z.id}`, { method: 'PUT', body: JSON.stringify(z) }); setStatus('saved'); }
    catch (e) { setStatus(''); showError('Could not save zone'); }
  }, [showError]);
  useEffect(() => () => { flush(); }, [flush]);

  const save = (z) => {
    setZone(z); setStatus('saving'); pending.current = z;
    setList(l => l.map(x => (x.id === z.id ? { ...x, name: z.name } : x)));
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  };
  const open = async (id) => {
    await flush();
    try { setZone(await apiFetch(`${API_BASE}/api/zones/${id}`)); } catch (e) { showError('Could not load zone'); }
  };
  const create = async () => {
    await flush();
    const z = await apiFetch(`${API_BASE}/api/zones`, { method: 'POST', body: JSON.stringify({ name: 'New zone' }) });
    setZone(z); loadList();
  };
  const addBack = async (id) => {
    await flush();
    try { setZone(await apiFetch(`${API_BASE}/api/zones/builtin/${id}`, { method: 'POST' })); apiFetch(`${API_BASE}/api/world`).then(setWorld).catch(() => {}); loadList(); }
    catch (e) { showError(e?.message || 'Could not add it back'); }
  };
  const remove = async () => {
    if (!window.confirm(`Delete zone “${zone.name}” and everything in it?`)) return;
    pending.current = null; clearTimeout(timer.current);
    await apiFetch(`${API_BASE}/api/zones/${zone.id}`, { method: 'DELETE' });
    setZone(null); loadList();
  };
  const createPerson = async (kind) => {
    await flush();
    try { const d = await apiFetch(`${API_BASE}/api/zones/${zone.id}/people`, { method: 'POST', body: JSON.stringify({ kind }) }); setZone(d.zone); loadList(); }
    catch (e) { showError(`Could not add: ${e?.message || e}`); }
  };
  const importChar = async (kind, sourceId) => {
    if (!sourceId) return;
    await flush();
    try {
      const d = await apiFetch(`${API_BASE}/api/zones/${zone.id}/import`, { method: 'POST', body: JSON.stringify({ kind, sourceId }) });
      setZone(d.zone); loadList();
    } catch (e) { showError(`Could not add: ${e?.message || e}`); }
  };

  const itemName = (id) => world.items.find(i => i.id === id)?.name || '(missing item)';
  const slotName = (id) => world.slots.find(s => s.id === id)?.name || id;

  return (
    <div className="zn">
      <div className="zn-col">
        <button type="button" className="btn btn-primary" style={{ width: '100%' }} onClick={create}>+ New zone</button>
        {!list.length && <p className="section-hint">No zones yet. A zone is a place to play: rooms, the people in them, and the gear lying around.</p>}
        <div className="zn-list">
          {list.map(z => (
            <button key={z.id} type="button" className={`zn-item ${z.id === zone?.id ? 'sel' : ''}`} onClick={() => open(z.id)}>
              <span>{z.name}</span><em>{z.rooms} rooms · {z.chars} people</em>
            </button>
          ))}
        </div>
        {missing.length > 0 && (
          <div className="zn-list" style={{ marginTop: 12 }}>
            <p className="section-hint">Built-in campaigns you removed:</p>
            {missing.map(c => <button key={c.id} type="button" className="btn btn-sm btn-secondary" onClick={() => addBack(c.id)}>+ {c.name}</button>)}
          </div>
        )}
      </div>

      <div className="zn-editor">
        {!zone && <p className="section-hint" style={{ padding: 12 }}>Pick a zone or create one.</p>}
        {zone && <ZoneEditor zone={zone} save={save} remove={remove} status={status} world={world}
          toWorldFurniture={async (f) => {
            // Copy a room's own piece into World furniture, and return the new World id.
            const fresh = await apiFetch(`${API_BASE}/api/world`);
            const wf = { id: newId('wf'), name: f.name, description: f.description || '' };
            const saved = await apiFetch(`${API_BASE}/api/world`, { method: 'PUT', body: JSON.stringify({ ...fresh, furniture: [...(fresh.furniture || []), wf] }) });
            setWorld(saved?.slots ? saved : { ...fresh, furniture: [...(fresh.furniture || []), wf] });
            return wf.id;
          }}
          characters={(characters || []).filter(c => !c?.instructor?.enabled)} personas={personas || []}
          importChar={importChar} createPerson={createPerson} itemName={itemName} slotName={slotName} />}
      </div>
    </div>
  );
}

function Section({ title, hint, children, defaultOpen = true }) {
  return (
    <details className="zn-sec" open={defaultOpen}>
      <summary>{title}{hint ? <span className="section-hint"> — {hint}</span> : null}</summary>
      <div className="zn-sec-body">{children}</div>
    </details>
  );
}

function ZoneEditor({ zone, save, remove, status, world, toWorldFurniture, characters, personas, importChar, createPerson, itemName, slotName }) {
  const [tab, setTab] = useState(() => localStorage.getItem('zoneEditorTab') || 'zone');
  const [focus, setFocus] = useState('all');
  useEffect(() => { localStorage.setItem('zoneEditorTab', tab); }, [tab]);
  const showRules = (key) => { setFocus(key); setTab('rules'); };
  const ruleCount = (key) => (zone.rules || []).filter(r => (r.scope?.type === 'zone' ? 'zone' : `${r.scope?.type}:${r.scope?.id}`) === key).length;
  const patch = (p) => save({ ...zone, ...p });
  const rooms = zone.rooms || [];
  const chars = zone.chars || [];
  const master = world.items.map(i => i.id); // every World item can be placed
  const setRoom = (id, p) => patch({ rooms: rooms.map(r => (r.id === id ? { ...r, ...p } : r)) });
  const setChar = (id, c) => patch({ chars: chars.map(x => (x.id === id ? c : x)) });

  const addRoom = () => {
    const r = { id: newId('room'), name: `Room ${rooms.length + 1}`, subScenario: '', exits: [], furniture: [], groundItems: [] };
    patch({ rooms: [...rooms, r] });
  };
  const delRoom = (r) => {
    if (rooms.length <= 1) return;
    const here = chars.filter(c => c.roomId === r.id).length;
    if (!window.confirm(`Delete room “${r.name}”?${here ? ` ${here} people in it move to the start room.` : ''}`)) return;
    const rest = rooms.filter(x => x.id !== r.id).map(x => ({ ...x, exits: x.exits.filter(e => e.to !== r.id) }));
    const start = zone.startRoomId === r.id ? rest[0].id : zone.startRoomId;
    patch({ rooms: rest, startRoomId: start, chars: chars.map(c => (c.roomId === r.id ? { ...c, roomId: start } : c)) });
  };
  const addReturn = (from, exit) => {
    const to = rooms.find(r => r.id === exit.to);
    if (!to) return;
    setRoom(to.id, { exits: [...to.exits, { id: newId('exit'), label: `Back to ${from.name}`, to: from.id }] });
  };

  return (
    <>
      <div className="zn-row">
        <input type="text" value={zone.name} onChange={(e) => patch({ name: e.target.value })} style={{ flex: 1, fontWeight: 600 }} />
        <span className="zn-status">{status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved ✓' : ''}</span>
        <button type="button" className="btn btn-sm btn-danger" onClick={remove}>Delete</button>
      </div>

      <Playthroughs zone={zone} />
      <div className="zn-tabs zn-subtabs">
        {[['zone', 'Zone & Rooms'], ['people', `People (${chars.length})`], ['interactions', `Interactions (${rooms.reduce((n, r) => n + (r.interactions || []).length, 0)})`], ['rules', `Campaign Rules (${(zone.rules || []).length})`]].map(([id, label]) => (
          <button key={id} type="button" className={`zn-tab ${tab === id ? 'active' : ''}`} onClick={() => { setTab(id); setFocus('all'); }}>{label}</button>
        ))}
      </div>

      {tab === 'zone' && (<>
      <Section title="Zone">
        <div className="form-group">
          <label>Scenario</label>
          <WandText rows={4} value={zone.scenario} onChange={(v) => patch({ scenario: v })} maxTokens={500}
            field="zone scenario (the shared setting/premise the AI narrator always sees)" guide="2-5 sentences, third person: the place, the premise, the tone and any house rules. Do not list the characters — each gets their own card."
            context={() => ({ Zone: zone.name, Intro: zone.intro, Rooms: rooms.map(r => r.name).join(', '), People: chars.map(c => c.name).join(', ') })}
            placeholder="The setting everyone in this zone shares. Replaces each card's own scenario." />
        </div>
        <div className="form-group">
          <label>Lore <span className="zn-hint" style={{ fontWeight: 400 }}>— as long as you like</span></label>
          <textarea rows={6} value={zone.lore || ''} onChange={(e) => patch({ lore: e.target.value })}
            placeholder={'History, places, factions, how things work here, recurring people, rumours…\n\nSeparate topics with blank lines. Each scene, the AI gets the parts that matter right then — not the whole thing.'} />
          <div className="zn-hint" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
            <span style={{ flex: 1 }}>{(zone.lore || '').length.toLocaleString()} characters{(zone.lore || '').length > 3000 ? ' · the relevant parts are picked for each scene' : ''}</span>
            <label className="btn btn-sm btn-secondary" style={{ margin: 0, cursor: 'pointer' }}>Load from file…
              <input type="file" accept=".txt,.md,text/plain,text/markdown" style={{ display: 'none' }} onChange={(e) => {
                const f = e.target.files?.[0]; e.target.value = '';
                if (!f) return;
                f.text().then(t => patch({ lore: (zone.lore ? `${zone.lore}\n\n` : '') + t.trim() }));
              }} />
            </label>
          </div>
        </div>
        <div className="form-group">
          <label>Intro message</label>
          <WandText rows={3} value={zone.intro} onChange={(v) => patch({ intro: v })} maxTokens={400}
            field="intro message (shown to the player when a new playthrough starts)" guide="Second person to [Player], present tense, 2-4 sentences that set the scene and invite them in."
            context={() => ({ Zone: zone.name, 'Zone scenario': zone.scenario, 'Starting room': rooms.find(r => r.id === zone.startRoomId)?.name || rooms[0]?.name })}
            placeholder="Plays when a new playthrough starts. A persona's own intro replaces this when you start as them." />
        </div>
        {(zone.chars || []).filter(c => c.kind === 'persona').length > 1 && (
          <div className="form-group">
            <label>Default starting persona</label>
            <select value={zone.startPersonaId || ''} onChange={(e) => patch({ startPersonaId: e.target.value })}>
              <option value="">First persona</option>
              {(zone.chars || []).filter(c => c.kind === 'persona').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <span className="section-hint"> Preselected when you start a playthrough; you can pick another then. [Player] is always whoever you're playing right now.</span>
          </div>
        )}
        <div className="form-group zn-grid">
          <label className="zn-check" title="In scenes, the AI may have a character really do one thing per reply: fit an item, start/stop a pump, work a manual pump, squeeze. Aimed at your persona, pumps drive your real pump."><input type="checkbox" checked={!!zone.npcActions} onChange={(e) => patch({ npcActions: e.target.checked })} /> Characters act on their own</label>
          <label className="zn-check" title="After each scene reply, a short AI read keeps everyone's pose, furniture, state, feelings, clothing, restraints, what they're doing and what they'll remember in step with the story. Items, pumps and fullness stay engine-only."><input type="checkbox" checked={zone.autoTrack !== false} onChange={(e) => patch({ autoTrack: e.target.checked })} /> Track scene changes</label>
          <label>People wander (% chance per turn)
            <input type="number" min="0" max="100" value={zone.wanderChance ?? 0} onChange={(e) => patch({ wanderChance: Number(e.target.value) || 0 })} />
          </label>
          <label>Burst at points (above 100%)
            <input type="number" min="0.5" step="0.5" value={zone.burst?.points ?? 5} onChange={(e) => patch({ burst: { ...zone.burst, points: Number(e.target.value) || 5 } })} />
          </label>
          <label>…or at capacity %
            <input type="number" min="100" step="5" value={zone.burst?.capPercent ?? 130} onChange={(e) => patch({ burst: { ...zone.burst, capPercent: Number(e.target.value) || 130 } })} />
          </label>
        </div>
      </Section>

      <Section title={`Rooms (${rooms.length})`}>
        {rooms.map(r => (
          <div key={r.id} className={`zn-card ${r.id === zone.startRoomId ? 'start' : ''}`}>
            <div className="zn-row">
              <input type="text" value={r.name} onChange={(e) => setRoom(r.id, { name: e.target.value })} style={{ flex: 1, fontWeight: 600 }} />
              {r.id === zone.startRoomId
                ? <em className="zn-badge">start</em>
                : <button type="button" className="btn btn-sm btn-secondary" onClick={() => patch({ startRoomId: r.id })}>Make start</button>}
              <label className="zn-inline" title="The room's state number at the start of a playthrough (rules change it; interactions can depend on it)">State <input type="number" value={r.stateStart ?? 0} onChange={(e) => setRoom(r.id, { stateStart: Number(e.target.value) || 0 })} style={{ width: 55 }} /></label>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => { setFocus(r.id); setTab('interactions'); }} title="Written interactions in this room">Interactions ({(r.interactions || []).length})</button>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => showRules(`room:${r.id}`)} title="Rules for this room">Rules ({ruleCount(`room:${r.id}`)})</button>
              <button type="button" className="btn btn-sm btn-danger" disabled={rooms.length <= 1} onClick={() => delRoom(r)}>−</button>
            </div>
            {(() => {
              const roomCtx = (skip) => ({ Zone: zone.name, 'Zone scenario': zone.scenario, Room: r.name, ...(skip !== 'sub' ? { 'Room scenario': r.subScenario } : {}), ...(skip !== 'welcome' ? { 'Welcome (first visit)': r.welcome } : {}), ...(skip !== 'desc' ? { 'Description (every visit)': r.description } : {}),
                Furniture: r.furniture.map(f => f.name + (f.description ? ` (${f.description})` : '')).join(', '), 'People here': chars.filter(c => c.roomId === r.id).map(c => c.name).join(', '), Exits: r.exits.map(x => x.label).join(', ') });
              return (<>
                <WandText value={r.subScenario} onChange={(v) => setRoom(r.id, { subScenario: v })} field={`room scenario for "${r.name}" (what the AI narrator knows about this room)`} guide="1-3 sentences, third person: what the room is, how it looks/sounds/smells, what it's for." context={() => roomCtx('sub')} placeholder="Room scenario — what this place is like (added on top of the zone scenario)" />
                <WandText value={r.welcome} onChange={(v) => setRoom(r.id, { welcome: v })} field={`first-visit welcome for "${r.name}" (shown once, the first time the player walks in)`} guide="Second person to [Player], present tense, 1-3 sentences: a first impression or small moment of arrival." context={() => roomCtx('welcome')} placeholder="Welcome — shown the FIRST time [Player] walks in" />
                <WandText value={r.description} onChange={(v) => setRoom(r.id, { description: v })} field={`room description for "${r.name}" (shown every time the player walks in)`} guide="Second person, present tense, 1-2 short sentences: what you see on entering. Nothing that only makes sense once." context={() => roomCtx('desc')} placeholder="Description — shown EVERY time [Player] walks in (after the welcome on the first visit)" />
              </>);
            })()}

            <div className="zn-sub">Exits</div>
            {r.exits.map(x => {
              const back = rooms.find(t => t.id === x.to)?.exits.some(e => e.to === r.id);
              return (
                <div key={x.id} className="zn-row">
                  <input type="text" value={x.label} placeholder="Label (e.g. Upstairs)" onChange={(e) => setRoom(r.id, { exits: r.exits.map(y => (y.id === x.id ? { ...y, label: e.target.value } : y)) })} style={{ flex: 1 }} />
                  <span>→</span>
                  <select value={x.to} onChange={(e) => setRoom(r.id, { exits: r.exits.map(y => (y.id === x.id ? { ...y, to: e.target.value } : y)) })}>
                    {rooms.filter(t => t.id !== r.id).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  {!back && <button type="button" className="btn btn-sm btn-secondary" onClick={() => addReturn(r, x)} title="Add the exit back">↔</button>}
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setRoom(r.id, { exits: r.exits.filter(y => y.id !== x.id) })}>−</button>
                </div>
              );
            })}
            {rooms.length > 1 && <button type="button" className="btn btn-sm btn-secondary" onClick={() => {
              const to = rooms.find(t => t.id !== r.id);
              setRoom(r.id, { exits: [...r.exits, { id: newId('exit'), label: to.name, to: to.id }] });
            }}>+ Exit</button>}

            <div className="zn-sub">Furniture</div>
            {r.furniture.map(f => {
              const wf = f.furnId && (world.furniture || []).find(x => x.id === f.furnId);
              const setF = (p) => setRoom(r.id, { furniture: r.furniture.map(y => (y.id === f.id ? { ...y, ...p } : y)) });
              return wf ? (
                <div key={f.id} className="zn-row">
                  <span title="From World furniture — edit it in World → Furniture (changes show in every room)" style={{ width: 160 }}>🔗 <b>{wf.name}</b></span>
                  <span className="section-hint" style={{ flex: 1 }}>{wf.description}</span>
                  <button type="button" className="btn btn-sm btn-secondary" title="Make a local copy you can edit just for this room" onClick={() => setF({ furnId: undefined, name: wf.name, description: wf.description })}>Unlink</button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setRoom(r.id, { furniture: r.furniture.filter(y => y.id !== f.id) })}>−</button>
                </div>
              ) : (
                <div key={f.id} className="zn-row">
                  <input type="text" value={f.name} onChange={(e) => setF({ name: e.target.value })} style={{ width: 160 }} />
                  <input type="text" value={f.description} placeholder="Description" onChange={(e) => setF({ description: e.target.value })} style={{ flex: 1 }} />
                  <button type="button" className="btn btn-sm btn-secondary" title="Add to World furniture so any room can use it (this one becomes linked)"
                    onClick={async () => { try { const id = await toWorldFurniture(f); setF({ furnId: id }); } catch (e) { alert(`Could not save to World: ${e.message}`); } }}>→ World</button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setRoom(r.id, { furniture: r.furniture.filter(y => y.id !== f.id) })}>−</button>
                </div>
              );
            })}
            <div className="zn-row">
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setRoom(r.id, { furniture: [...r.furniture, { id: newId('furn'), name: 'Furniture', description: '' }] })}>+ Furniture</button>
              {(world.furniture || []).length > 0 && (
                <select className="zn-add" value="" onChange={(e) => { const wf = world.furniture.find(x => x.id === e.target.value); if (wf) setRoom(r.id, { furniture: [...r.furniture, { id: newId('furn'), furnId: wf.id, name: wf.name, description: wf.description }] }); }}>
                  <option value="">+ From World furniture…</option>
                  {world.furniture.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              )}
            </div>

            <div className="zn-sub">On the ground</div>
            <div className="zn-chips">
              {r.groundItems.map(g => (
                <span key={g.id} className="zn-chip on" title={itemName(g.itemId)}>
                  <NameIn inst={g} itemName={itemName} onName={(name) => setRoom(r.id, { groundItems: r.groundItems.map(y => (y.id === g.id ? { ...y, name } : y)) })} />
                  <button type="button" className="zn-x" onClick={() => setRoom(r.id, { groundItems: r.groundItems.filter(y => y.id !== g.id) })}>×</button>
                </span>
              ))}
              <AddItem master={master} itemName={itemName} onAdd={(itemId) => setRoom(r.id, { groundItems: [...r.groundItems, { id: newId('inst'), itemId }] })} />
            </div>
            <div className="zn-sub">People who start here</div>
            <div className="zn-chips">
              {chars.filter(c => c.roomId === r.id).map(c => (
                <span key={c.id} className={`zn-chip on ${c.enabled === false ? 'zr-off' : ''}`} title={c.kind === 'persona' ? 'persona' : 'character'}>{c.kind === 'persona' ? '🎭 ' : ''}{c.name}</span>
              ))}
              {!chars.some(c => c.roomId === r.id) && <span className="section-hint">nobody</span>}
              {chars.some(c => c.roomId !== r.id) && (
                <select className="zn-add" value="" title="Move someone's starting room to here"
                  onChange={(e) => e.target.value && patch({ chars: chars.map(x => (x.id === e.target.value ? { ...x, roomId: r.id, poseOn: '' } : x)) })}>
                  <option value="">+ Put someone here…</option>
                  {chars.filter(c => c.roomId !== r.id).map(c => <option key={c.id} value={c.id}>{c.name} (now in {rooms.find(x => x.id === c.roomId)?.name || '?'})</option>)}
                </select>
              )}
            </div>
          </div>
        ))}
        <button type="button" className="btn btn-sm btn-secondary" onClick={addRoom}>+ Room</button>
      </Section>
      </>)}

      {tab === 'people' && (<>
      <Section title={`People (${chars.length})`} hint="each person's settings here are their STARTING state for new playthroughs; library copies never change the original">
        <div className="zn-row">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => createPerson('char')}>+ New character</button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => createPerson('persona')}>+ New persona</button>
          <select value="" onChange={(e) => importChar('char', e.target.value)}>
            <option value="">+ Add character…</option>
            {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value="" onChange={(e) => importChar('persona', e.target.value)}>
            <option value="">+ Add persona…</option>
            {personas.map(p => <option key={p.id} value={p.id}>{p.displayName}</option>)}
          </select>
        </div>
        {chars.map(c => (
          <ZoneChar key={c.id} c={c} rooms={rooms} people={chars} zoneBurst={zone.burst} world={world} master={master} itemName={itemName} slotName={slotName}
            zoneInfo={{ Zone: zone.name, 'Zone scenario': zone.scenario }}
            onRules={() => showRules(`person:${c.id}`)} ruleCount={ruleCount(`person:${c.id}`)}
            onChange={(nc) => setChar(c.id, nc)} onRemove={() => patch({ chars: chars.filter(x => x.id !== c.id) })} />
        ))}
      </Section>
      </>)}
      {tab === 'interactions' && <ZoneInteractionsTab key={focus} zone={zone} world={world} patch={patch} focus={focus} />}
      {tab === 'rules' && <ZoneRulesTab key={focus} zone={zone} world={world} patch={patch} focus={focus} />}
    </>
  );
}

// Playthroughs (save states): each is an independent run of this zone from its starting setup.
function Playthroughs({ zone }) {
  const navigate = useNavigate();
  const { showError } = useError();
  const [saves, setSaves] = useState(null);
  const base = `${API_BASE}/api/zones/${zone.id}/saves`;
  const load = useCallback(() => apiFetch(base).then(d => setSaves(d?.saves || [])).catch(() => setSaves([])), [base]);
  useEffect(() => { load(); }, [load]);
  const play = (sid) => navigate(`/zone-play/${zone.id}/${sid}`);
  const personas = (zone.chars || []).filter(c => c.kind === 'persona' && c.enabled !== false);
  const defaultP = (personas.find(c => c.id === zone.startPersonaId) || personas[0])?.id || '';
  const { personas: library, settings } = useApp();
  // Start as: one of your own personas, or somebody written for this campaign. An author's chosen
  // starter comes first, then your active persona.
  const activeLib = (library || []).find(p => p.id === settings?.activePersonaId) || (library || [])[0];
  const firstPick = zone.startPersonaId && defaultP ? `z:${defaultP}` : activeLib ? `l:${activeLib.id}` : defaultP ? `z:${defaultP}` : '';
  const [draft, setDraft] = useState(null); // { name, as } while starting a new one
  const create = async () => {
    try { const sv = await apiFetch(base, { method: 'POST', body: JSON.stringify({ name: draft.name, ...(draft.as.startsWith('l:') ? { libraryId: draft.as.slice(2) } : { personaId: draft.as.slice(2) }) }) }); setDraft(null); play(sv.id); } catch (e) { showError(e.message); }
  };
  const copy = async (s) => { await apiFetch(base, { method: 'POST', body: JSON.stringify({ copyOf: s.id }) }); load(); };
  const rename = async (s) => {
    const name = window.prompt('Rename playthrough', s.name);
    if (!name) return;
    await apiFetch(`${base}/${s.id}`, { method: 'PATCH', body: JSON.stringify({ name }) }); load();
  };
  const del = async (s) => { if (window.confirm(`Delete playthrough “${s.name}”?`)) { await apiFetch(`${base}/${s.id}`, { method: 'DELETE' }); load(); } };
  return (
    <Section title={`Playthroughs (${saves?.length ?? '…'})`} hint="save states — each starts from the setup below">
      {(saves || []).map(s => (
        <div key={s.id} className="zn-row zn-save">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => play(s.id)}>▶ Play</button>
          <span style={{ flex: 1, minWidth: 0 }}>{s.name} <span className="section-hint">— turn {s.turn}, {new Date(s.updatedAt).toLocaleString()}</span></span>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => rename(s)}>Rename</button>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => copy(s)} title="Branch: copy this save as it is now">Copy</button>
          <button type="button" className="btn btn-sm btn-danger" onClick={() => del(s)}>−</button>
        </div>
      ))}
      {draft ? (
        <div className="zn-row zn-save">
          <input type="text" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} style={{ flex: 1 }} autoFocus />
          <label className="zn-inline">Play as
            <select value={draft.as} onChange={(e) => setDraft({ ...draft, as: e.target.value })}>
              {(library || []).length > 0 && <optgroup label="Your personas">{library.map(p => <option key={p.id} value={`l:${p.id}`}>{p.displayName}</option>)}</optgroup>}
              {personas.length > 0 && <optgroup label="Written for this campaign">{personas.map(p => <option key={p.id} value={`z:${p.id}`}>{p.name}</option>)}</optgroup>}
            </select>
          </label>
          <button type="button" className="btn btn-sm btn-primary" onClick={create}>▶ Start</button>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => setDraft(null)}>Cancel</button>
        </div>
      ) : (
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setDraft({ name: `Playthrough ${(saves?.length || 0) + 1}`, as: firstPick })}>+ New playthrough</button>
      )}
    </Section>
  );
}

function AddItem({ master, itemName, onAdd, label = '+ Item…' }) {
  if (!master.length) return <span className="section-hint">(add items in the World tab first)</span>;
  return (
    <select className="zn-add" value="" onChange={(e) => e.target.value && onAdd(e.target.value)}>
      <option value="">{label}</option>
      {master.map(id => <option key={id} value={id}>{itemName(id)}</option>)}
    </select>
  );
}

function ZoneChar({ c, rooms, people = [], zoneBurst, zoneInfo, onRules, ruleCount, world, master, itemName, slotName, onChange, onRemove }) {
  const set = (p) => onChange({ ...c, ...p });
  const instName = (id) => itemName(c.equipped.find(e => e.id === id)?.itemId);
  const targetLabel = (t) => (t.slot ? slotName(t.slot) : `on ${instName(t.item)}`);
  const equip = (inst, key) => {
    const t = validTargets(world, c.equipped, inst.itemId)[Number(key)];
    if (!t) return;
    set({ inventory: c.inventory.filter(x => x.id !== inst.id), equipped: [...c.equipped, { ...inst, on: t }] });
  };
  const pts = equipPoints(world, c.equipped);

  // Equipment tree: body slots in World order, then whatever hangs off each item.
  const children = (id) => c.equipped.filter(e => e.on?.item === id);
  const renderInst = (e, depth) => (
    <React.Fragment key={e.id}>
      <div className="zn-eq" style={{ paddingLeft: 8 + depth * 18 }}>
        <span>{depth ? '└ ' : ''}</span>
        <NameIn inst={e} itemName={itemName} onName={(name) => set({ equipped: c.equipped.map(x => (x.id === e.id ? { ...x, name } : x)) })} />
        {world.items.find(i => i.id === e.itemId)?.pumpKind === 'manual' && (
          <select value={e.heldBy || ''} title="Who has the bulb/pump in hand at the start (they work it)" onChange={(ev) => set({ equipped: c.equipped.map(x => (x.id === e.id ? { ...x, heldBy: ev.target.value || undefined } : x)) })}>
            <option value="">nobody holding</option>
            {people.filter(p => p.roomId === c.roomId).map(p => <option key={p.id} value={p.id}>held by {p.id === c.id ? 'themself' : p.name}</option>)}
          </select>
        )}
        <button type="button" className="zn-x" title="Unequip (and anything attached to it)" onClick={() => onChange(unequip(c, e.id))}>×</button>
      </div>
      {children(e.id).map(ch => renderInst(ch, depth + 1))}
    </React.Fragment>
  );
  const roots = world.slots.flatMap(s => c.equipped.filter(e => e.on?.slot === s.id).map(e => ({ s, e })));

  return (
    <div className={`zn-card ${c.enabled === false ? 'off' : ''}`}>
      <div className="zn-row">
        <label className="zn-check" title="Disabled people don't exist in play"><input type="checkbox" checked={c.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} /></label>
        {c.avatar ? <img className="zn-av" src={img(c.avatar)} alt="" /> : <span className="zn-av" />}
        <input type="text" value={c.name} onChange={(e) => set({ name: e.target.value })} style={{ flex: 1, fontWeight: 600, minWidth: 100 }} />
        <em className="zn-badge">{c.kind === 'persona' ? 'persona' : 'character'}</em>
        <select value={c.gender} onChange={(e) => set({ gender: e.target.value })} title="Gender">
          <option value="">—</option><option value="female">Female</option><option value="male">Male</option><option value="nonbinary">Nonbinary</option>
        </select>
        <span className="zn-badge" title="Starting room — change it in Zone & Rooms (“Put someone here”)">📍 {rooms.find(r => r.id === c.roomId)?.name || '?'}</span>
        <button type="button" className="btn btn-sm btn-secondary" onClick={onRules} title="Rules about this person (capacity checkpoints etc.)">Rules ({ruleCount})</button>
        <button type="button" className="btn btn-sm btn-danger" onClick={() => window.confirm(`Remove ${c.name} from this zone?`) && onRemove()}>−</button>
      </div>
      <div className="zn-row">
        <label className="zn-inline" title="How full they are when a playthrough starts">Starts at % <input type="number" min="0" max="200" value={c.capacity} onChange={(e) => set({ capacity: Number(e.target.value) || 0 })} style={{ width: 70 }} /></label>
        <label className="zn-inline" title={c.kind === 'persona' ? 'cc at 100%. Blank = your Pump Settings volume' : 'cc at 100%. Blank = 8000cc'}>Full (100%) = cc <input type="number" min="0" step="100" value={c.volume || ''} placeholder={c.kind === 'persona' ? 'yours' : '8000'} onChange={(e) => set({ volume: Number(e.target.value) || 0 })} style={{ width: 80 }} /></label>
        <input type="text" value={c.activity} onChange={(e) => set({ activity: e.target.value })} placeholder="Starting activity — what they're busy with (e.g. sorting syringes, flirting with Ivy, reading a magazine)" title="What they're doing. Where they are, their pose and furniture, and asleep/awake are set separately, so leave those out." style={{ flex: 1 }} />
        <span className={`zn-pts ${pts ? 'hot' : ''}`} title="Burst risk points from equipment (counts above 100%)">{pts} pt</span>
      </div>
      <OwnStates c={c} set={set} />
      <div className="zn-row">
        <select value={c.status || 'awake'} onChange={(e) => set({ status: e.target.value })} title="Starting state">
          {(world.states || []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          {(c.states || []).length > 0 && <optgroup label={`${c.name}'s own`}>{c.states.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
        </select>
        <select value={c.pose || 'standing'} onChange={(e) => set({ pose: e.target.value })} title="Starting pose">
          {(world.poses || []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select value={c.poseOn || ''} onChange={(e) => set({ poseOn: e.target.value })} title="On furniture">
          <option value="">on the floor</option>
          {(rooms.find(r => r.id === c.roomId)?.furniture || []).map(f => <option key={f.id} value={f.id}>on the {f.name}</option>)}
        </select>
        {c.kind === 'persona' && <label className="zn-inline" title="Decides which options you're offered in play. Receiving: the others fit the gear and work the pumps. You can still type anything.">Role
          <select value={c.role || ''} onChange={(e) => set({ role: e.target.value })}>
            <option value="">is inflated by others</option>
            <option value="gives">inflates others</option>
            <option value="both">both</option>
          </select>
        </label>}
        {c.kind === 'char' && <label className="zn-check" title="When the zone lets characters act on their own, this person may"><input type="checkbox" checked={c.initiative !== false} onChange={(e) => set({ initiative: e.target.checked })} /> Takes initiative</label>}
        {c.kind === 'char' && <label className="zn-check" title="Who may call this person in from another room during a scene, and send them back. Characters only do it when the zone lets them act on their own">Can be called in by <select value={c.callBy || ''} onChange={(e) => set({ callBy: e.target.value })}>
          <option value="">nobody</option><option value="anyone">anyone</option><option value="player">the player only</option>
          {people.filter(x => x.kind === 'char' && x.id !== c.id).map(x => <option key={x.id} value={x.id}>{x.name} only</option>)}
        </select></label>}
        <label className="zn-check" title="Starts unable to speak (can be unmuted in play)"><input type="checkbox" checked={!!c.muted} onChange={(e) => set({ muted: e.target.checked })} /> Starts muted</label>
        <label className="zn-inline" title={`Personal burst modifier: shifts both thresholds. Bursts above ${100 + (Number(c.burstMod) || 0)}% with ${zoneBurst?.points ?? 5} points, or at ${(zoneBurst?.capPercent ?? 130) + (Number(c.burstMod) || 0)}%.`}>
          Burst ±% <input type="number" min="-50" max="50" value={c.burstMod || 0} onChange={(e) => set({ burstMod: Number(e.target.value) || 0 })} style={{ width: 64 }} />
        </label>
      </div>
      <div className="zn-row">
        <select value={c.emotion || ''} onChange={(e) => set({ emotion: e.target.value })} title="Starting emotion">
          <option value="">Emotion —</option>
          {EMOTIONS.map(em => <option key={em.key} value={em.key}>{em.emoji ? `${em.emoji} ` : ''}{em.label || em.key}</option>)}
        </select>
        <input type="text" value={c.outfit || ''} onChange={(e) => set({ outfit: e.target.value })} placeholder="Outfit (e.g. a hospital gown)" style={{ flex: 1, minWidth: 140 }} />
        <input type="text" value={c.restraint || ''} onChange={(e) => set({ restraint: e.target.value })} placeholder="Restraint (blank = free)" style={{ flex: 1, minWidth: 140 }} />
        {c.kind !== 'persona' && <select value={c.attitude || ''} onChange={(e) => set({ attitude: e.target.value })} title="Starting attitude towards the player. It shifts as the story goes">
          <option value="">Attitude —</option>
          {ATTITUDES.map(a => <option key={a} value={a}>{a}</option>)}
        </select>}
        <select value={c.painTolerance || ''} onChange={(e) => set({ painTolerance: e.target.value })} title="How well they take pain as they fill">
          <option value="">Pain tolerance {c.kind === 'persona' ? 'from persona' : 'normal'}</option>
          {[['very_low', 'very low'], ['low', 'low'], ['high', 'high'], ['very_high', 'very high']].map(([v, l]) => <option key={v} value={v}>Pain tolerance {l}</option>)}
        </select>
      </div>
      {(() => { const m = checkMinorCues([c.name, c.description, c.personality, c.scenario, c.intro]);
        return m.level === 'block' ? <p className="zn-adult-warn">“{m.match}” describes someone under 18. Everyone must be an adult: this zone can't be played until that's changed.</p> : null; })()}
      <details className="zn-more" open={!c.sourceId && !c.description}>
        <summary>Description &amp; personality</summary>
        {(() => {
          const pc = (skip) => ({ ...zoneInfo, Name: c.name, Kind: c.kind === 'persona' ? 'persona (played by the user)' : 'character', Gender: c.gender, Room: rooms.find(r => r.id === c.roomId)?.name, Activity: c.activity, ...(skip !== 'd' ? { Description: c.description } : {}), ...(skip !== 'p' ? { Personality: c.personality } : {}) });
          return (<>
            <WandText rows={4} value={c.description} onChange={(v) => set({ description: v })} maxTokens={500} field={`description of ${c.name}`} guide="Third person: appearance, body, notable features, and who they are in this place. A short paragraph." context={() => pc('d')} placeholder="Description" />
            <WandText value={c.personality} onChange={(v) => set({ personality: v })} field={`personality of ${c.name}`} guide="A few comma-separated traits or one or two sentences: temperament, how they treat others, what they want." context={() => pc('p')} placeholder="Personality" />
          </>);
        })()}
      </details>
      {c.kind === 'persona' && (
        <details className="zn-more" open={!!(c.scenario || c.intro)}>
          <summary>Playing as {c.name}</summary>
          <WandText rows={3} value={c.scenario} onChange={(v) => set({ scenario: v })} field={`extra scenario while playing as ${c.name}`} guide="1-3 sentences, third person, using [Player]: why they are here, what they know, their goal." context={() => ({ ...zoneInfo, Name: c.name, Description: c.description, 'Own intro': c.intro })} placeholder={`Added to the zone scenario while you play ${c.name} (why they're here, what they know, their goal). Optional.`} />
          <WandText rows={3} value={c.intro} onChange={(v) => set({ intro: v })} maxTokens={400} field={`intro message for a playthrough started as ${c.name}`} guide="Second person to [Player], present tense, 2-4 sentences that set the scene from their side." context={() => ({ ...zoneInfo, Name: c.name, Description: c.description, 'Their scenario': c.scenario, Room: rooms.find(r => r.id === c.roomId)?.name })} placeholder="Own intro — replaces the zone intro when a playthrough starts as them. Optional." />
        </details>
      )}

      <div className="zn-loadout">
        <div>
          <div className="zn-sub">Equipped</div>
          {!roots.length && <p className="section-hint">Nothing equipped.</p>}
          {roots.map(({ s, e }) => (
            <div key={e.id}>
              <div className="zn-slot">{s.name}</div>
              {renderInst(e, 0)}
            </div>
          ))}
        </div>
        <div>
          <div className="zn-sub">Inventory</div>
          {c.inventory.map(inst => {
            const targets = validTargets(world, c.equipped, inst.itemId);
            return (
              <div key={inst.id} className="zn-eq">
                <NameIn inst={inst} itemName={itemName} onName={(name) => set({ inventory: c.inventory.map(x => (x.id === inst.id ? { ...x, name } : x)) })} />
                <select value="" disabled={!targets.length} onChange={(e) => equip(inst, e.target.value)} title={targets.length ? 'Equip' : 'Nowhere free to put it'}>
                  <option value="">{targets.length ? 'Equip…' : 'no free spot'}</option>
                  {targets.map((t, i) => <option key={i} value={i}>{targetLabel(t)}</option>)}
                </select>
                <button type="button" className="zn-x" title="Remove" onClick={() => set({ inventory: c.inventory.filter(x => x.id !== inst.id) })}>×</button>
              </div>
            );
          })}
          <AddItem master={master} itemName={itemName} onAdd={(itemId) => set({ inventory: [...c.inventory, { id: newId('inst'), itemId }] })} />
        </div>
      </div>
    </div>
  );
}

export default ZonesTab;

// States only this person can be in (alongside the World list). Same flags as World states.
function OwnStates({ c, set }) {
  const [open, setOpen] = useState(false);
  const list = c.states || [];
  const upd = (i, p) => set({ states: list.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  return (
    <div className="zn-own">
      <button type="button" className="zn-linkbtn" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Own states ({list.length})</button>
      {open && (
        <div className="zn-own-list">
          {list.map((s, i) => (
            <div key={s.id} className="zn-row">
              <input type="text" value={s.name} onChange={(e) => upd(i, { name: e.target.value })} style={{ flex: 1 }} />
              <label className="zn-check" title="Can move, pick up, use things"><input type="checkbox" checked={!!s.canAct} onChange={(e) => upd(i, { canAct: e.target.checked })} /> Acts</label>
              <label className="zn-check" title="Shows up in groups you can start a scene with"><input type="checkbox" checked={s.meet !== false} onChange={(e) => upd(i, { meet: e.target.checked })} /> In scenes</label>
              <button type="button" className="zn-x" onClick={() => set({ states: list.filter((x, j) => j !== i), ...(c.status === s.id ? { status: 'awake' } : {}) })}>×</button>
            </div>
          ))}
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => set({ states: [...list, { id: newId('own'), name: 'New state', canAct: false, meet: true }] })}>+ State</button>
          <span className="section-hint"> Only {c.name} can be in these. Shared states live in World → States.</span>
        </div>
      )}
    </div>
  );
}

// An item's own name ("Helium Tank 1"); blank shows the World item's name.
function NameIn({ inst, itemName, onName }) {
  return (
    <input type="text" className="zn-iname" value={inst.name || ''} placeholder={itemName(inst.itemId)} title={`${itemName(inst.itemId)} — give this one its own name (optional)`}
      onChange={(e) => onName(e.target.value)} size={Math.max(8, Math.min(22, (inst.name || itemName(inst.itemId) || '').length + 1))} />
  );
}
