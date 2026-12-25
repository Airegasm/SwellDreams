import React, { useState } from 'react';
import { newId } from './zoneRules';
import WandText from './WandText';
import { Steps, Conditions } from './ZoneRulesTab';

// Written interactions, per room: a named scene with set people, offered in the room's
// "Interactions" list (and as a choice button) while the room's state is in range. It completes by
// capacity checkpoints, a Story Rule step, or Mark done; a one-time one then stops being offered.
// Its description in the list is replaced by the AI's "where it stands now" after each scene.

export default function ZoneInteractionsTab({ zone, world, patch, focus }) {
  const rooms = zone.rooms || [];
  const [roomId, setRoomId] = useState(() => (focus && rooms.some(r => r.id === focus) ? focus : rooms[0]?.id));
  const [selId, setSelId] = useState(null);
  const room = rooms.find(r => r.id === roomId) || rooms[0];
  if (!room) return <p className="section-hint">Make a room first.</p>;
  const list = room.interactions || [];
  const sel = list.find(x => x.id === selId) || null;
  const setRoom = (p) => patch({ rooms: rooms.map(r => (r.id === room.id ? { ...r, ...p } : r)) });
  const setList = (next) => setRoom({ interactions: next });
  const setIx = (p) => setList(list.map(x => (x.id === sel.id ? { ...x, ...p } : x)));
  const peopleHere = (zone.chars || []).filter(c => c.kind === 'char');
  const add = () => {
    const x = { id: newId('ix'), name: 'New interaction', short: '', description: '', completeWhen: [], members: [], once: true, minState: null, maxState: null, onComplete: [] };
    setList([...list, x]); setSelId(x.id);
  };
  const stateLabel = (x) => (x.minState == null && x.maxState == null ? 'any state'
    : x.minState != null && x.maxState != null ? (x.minState === x.maxState ? `state ${x.minState}` : `state ${x.minState}–${x.maxState}`)
      : x.minState != null ? `state ≥ ${x.minState}` : `state ≤ ${x.maxState}`);

  return (
    <div className="zr">
      <div className="zr-side">
        <select value={room.id} onChange={(e) => { setRoomId(e.target.value); setSelId(null); }} style={{ width: '100%' }}>
          {rooms.map(r => <option key={r.id} value={r.id}>{r.name} ({(r.interactions || []).length})</option>)}
        </select>
        <label className="zn-inline" title="The room's state number when a playthrough starts. Rules can change it ('Set room state'); interactions can be limited to certain states.">
          Starting state <input type="number" value={room.stateStart ?? 0} onChange={(e) => setRoom({ stateStart: Number(e.target.value) || 0 })} style={{ width: 70 }} />
        </label>
        <button type="button" className="btn btn-primary" style={{ width: '100%' }} onClick={add}>+ New interaction</button>
        {!list.length && <p className="section-hint">None yet. Without written interactions, people here show up as automatic groups.</p>}
        {list.map(x => (
          <button key={x.id} type="button" className={`zn-item ${x.id === selId ? 'sel' : ''}`} onClick={() => setSelId(x.id)}>
            <span>{x.name}<br /><em>{x.members.map(m => zone.chars.find(c => c.id === m)?.name).filter(Boolean).join(', ') || 'nobody'} · {stateLabel(x)}{x.once ? ' · once' : ''}</em></span>
          </button>
        ))}
      </div>
      <div className="zn-editor">
        {!sel ? <p className="section-hint" style={{ padding: 12 }}>Pick an interaction or make one. In play, the room lists every interaction on offer with a button to start it.</p> : (
          <div className="zr-ed">
            <div className="zn-row">
              <input type="text" value={sel.name} onChange={(e) => setIx({ name: e.target.value })} style={{ flex: 1, fontWeight: 600 }} title="Name" />
              <label className="zn-inline" title="The choice button the player clicks to start it">Button
                <input type="text" value={sel.short || ''} maxLength={40} placeholder={sel.name} onChange={(e) => setIx({ short: e.target.value })} style={{ width: 160 }} />
              </label>
              <button type="button" className="btn btn-sm btn-danger" onClick={() => { if (window.confirm(`Delete “${sel.name}”?`)) { setList(list.filter(x => x.id !== sel.id)); setSelId(null); } }}>Delete</button>
            </div>
            <div className="zr-block when">
              <div className="zr-tag">Who's in it</div>
              <div className="zn-chips">
                {peopleHere.map(c => (
                  <label key={c.id} className={`zn-chip ${sel.members.includes(c.id) ? 'on' : ''}`} title={c.roomId !== room.id ? `starts in ${rooms.find(r => r.id === c.roomId)?.name}` : ''}>
                    <input type="checkbox" checked={sel.members.includes(c.id)} onChange={(e) => setIx({ members: e.target.checked ? [...sel.members, c.id] : sel.members.filter(m => m !== c.id) })} />
                    {c.name}{c.roomId !== room.id ? ' *' : ''}
                  </label>
                ))}
              </div>
              <p className="section-hint">Offered while at least one of them is in {room.name} and able to meet. * = starts in another room.</p>
            </div>
            <div className="zr-block">
              <div className="zr-tag">In the list</div>
              <WandText value={sel.description} onChange={(v) => setIx({ description: v })} rows={2}
                field={`listing description for the interaction "${sel.name}" in ${room.name}`} guide="One or two sentences, present tense, what the player sees going on that they could step into. Use names."
                context={() => ({ Zone: zone.name, Room: room.name, 'Room scenario': room.subScenario, People: sel.members.map(m => { const c = zone.chars.find(x => x.id === m); return c ? `${c.name} — ${c.activity || ''}` : ''; }).join('; ') })}
                placeholder="What the player sees, e.g. “Luna is strapping Ivy onto the exam table.” Updated by the AI after each scene." />
            </div>
            <div className="zr-block only">
              <div className="zr-tag">Only offered if <span className="section-hint" style={{ textTransform: 'none', fontWeight: 400 }}>— all must be true (optional)</span></div>
              <Conditions list={sel.only || []} onChange={(only) => setIx({ only })} zone={zone} world={world} />
            </div>
            <div className="zr-block">
              <div className="zr-tag">Reads differently when… <span className="section-hint" style={{ textTransform: 'none', fontWeight: 400 }}>— first match wins</span></div>
              {(sel.variants || []).map((v, i) => {
                const setV = (p) => setIx({ variants: sel.variants.map((x, j) => (j === i ? { ...x, ...p } : x)) });
                return (
                  <div key={i} className="zr-branch">
                    <div className="zn-row">
                      <b style={{ flex: 1 }}>Variant {i + 1}</b>
                      <button type="button" className="zn-x" style={{ color: 'inherit' }} disabled={!i} onClick={() => { const n = [...sel.variants]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; setIx({ variants: n }); }} title="Check earlier">↑</button>
                      <button type="button" className="zn-x" onClick={() => setIx({ variants: sel.variants.filter((x, j) => j !== i) })}>×</button>
                    </div>
                    <Conditions list={v.only || []} onChange={(only) => setV({ only })} zone={zone} world={world} />
                    <label className="zn-inline">Button <input type="text" maxLength={40} value={v.short || ''} placeholder={sel.short || sel.name} onChange={(e) => setV({ short: e.target.value })} style={{ width: 180 }} /></label>
                    <WandText value={v.description} onChange={(d) => setV({ description: d })} rows={2}
                      field={`listing description for "${sel.name}" in ${room.name}, under these conditions: ${(v.only || []).map(c => JSON.stringify(c)).join(', ')}`} guide="One or two sentences, present tense, what the player sees going on given those conditions (e.g. how the others react to how full the player is)."
                      context={() => ({ Zone: zone.name, Room: room.name, 'Normal description': sel.description, People: sel.members.map(m => zone.chars.find(x => x.id === m)?.name).join(', ') })}
                      placeholder="How it reads in the list when these conditions hold (blank = normal text)" />
                  </div>
                );
              })}
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setIx({ variants: [...(sel.variants || []), { only: [{ type: 'capacity', who: 'persona', op: 'gte', value: 100 }], short: '', description: '' }] })}>+ Variant</button>
              <p className="section-hint">E.g. “persona capacity is at least 100%” → “Luna pats the table: ‘You look ready to pop — lie down.’” Without a match, the list shows the AI's last update, or the normal text.</p>
            </div>
            <div className="zr-block do">
              <div className="zr-tag">Completes when</div>
              {(sel.completeWhen || []).map((c, i) => (
                <div key={i} className="zr-grid zr-cond">
                  <select value={c.who} onChange={(e) => setIx({ completeWhen: sel.completeWhen.map((x, j) => (j === i ? { ...x, who: e.target.value } : x)) })}>
                    <option value="persona">The persona being played</option>
                    {sel.members.map(m => <option key={m} value={m}>{zone.chars.find(x => x.id === m)?.name}</option>)}
                  </select>
                  <span>reaches</span>
                  <input type="number" min="1" max="300" value={c.percent} onChange={(e) => setIx({ completeWhen: sel.completeWhen.map((x, j) => (j === i ? { ...x, percent: Number(e.target.value) || 100 } : x)) })} />
                  <span>%</span>
                  <button type="button" className="zn-x" onClick={() => setIx({ completeWhen: sel.completeWhen.filter((x, j) => j !== i) })}>×</button>
                </div>
              ))}
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setIx({ completeWhen: [...(sel.completeWhen || []), { who: sel.members[0] || 'persona', percent: 120 }] })}>+ Capacity checkpoint</button>
              <p className="section-hint">Any one checkpoint completes it. For anything else (a choice, an item fitted, a turn), use a Campaign Rule with the step “Complete an interaction”. There's also a ✔ Mark done button in the scene.</p>
              <div className="zr-grid">
                <label className="zn-inline">Offered once completed?
                  <select value={sel.once === false ? 'again' : 'once'} onChange={(e) => setIx({ once: e.target.value === 'once' })}>
                    <option value="once">No — gone once done</option><option value="again">Yes — repeatable</option>
                  </select>
                </label>
                <label className="zn-inline" title="Blank = no limit">Room state from <input type="number" value={sel.minState ?? ''} onChange={(e) => setIx({ minState: e.target.value === '' ? null : Number(e.target.value) })} style={{ width: 60 }} /></label>
                <label className="zn-inline" title="Blank = no limit">to <input type="number" value={sel.maxState ?? ''} onChange={(e) => setIx({ maxState: e.target.value === '' ? null : Number(e.target.value) })} style={{ width: 60 }} /></label>
              </div>
            </div>
            <div className="zr-block do">
              <div className="zr-tag">When completed, do</div>
              <Steps steps={sel.onComplete || []} onChange={(d) => setIx({ onComplete: d })} zone={zone} world={world} rules={zone.rules || []} />
              <p className="section-hint">E.g. “Set room state → 2” to open the next interactions, give an item, move someone.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
