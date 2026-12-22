import WandText from './WandText';
const ITEM_KINDS = [['pump', 'Pump'], ['connector', 'Connector (nozzle, catheter…)'], ['restraint', 'Restraint'], ['clothing', 'Clothing'], ['toy', 'Toy'], ['tool', 'Tool'], ['other', 'Other']];
const KIND_ICON = { pump: '⛽', connector: '🔌', restraint: '⛓', clothing: '👗', toy: '🎀', tool: '🔧', other: '' };
import React, { useEffect, useRef, useState } from 'react';
import { useError } from '../../context/ErrorContext';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import { newId } from './zoneRules';
import { refreshPumpDevices } from '../../utils/pumpOptions';
import './Zones.css';

// World — the global equip slots and reusable items every zone draws from. Items attach to body
// slots and/or to other items (electric pump → retention nozzle → anal). Autosaves.
function WorldTab() {
  const { showError } = useError();
  const [world, setWorld] = useState(null);
  const [selId, setSelId] = useState(null);
  const [status, setStatus] = useState('');
  const timer = useRef(null);

  useEffect(() => {
    apiFetch(`${API_BASE}/api/world`).then(setWorld).catch(() => showError('Could not load the World'));
  }, []);

  const save = (w) => {
    setWorld(w); setStatus('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => apiFetch(`${API_BASE}/api/world`, { method: 'PUT', body: JSON.stringify(w) })
      .then(() => { setStatus('saved'); refreshPumpDevices(); }).catch(() => { setStatus(''); showError('Could not save the World'); }), 500);
  };
  if (!world) return <p className="section-hint" style={{ padding: 12 }}>Loading…</p>;

  const slots = world.slots || [];
  const items = world.items || [];
  const sel = items.find(i => i.id === selId) || null;
  const setSlots = (s) => save({ ...world, slots: s });
  const setItem = (p) => save({ ...world, items: items.map(i => (i.id === sel.id ? { ...i, ...p } : i)) });
  // Context for the 🪄 on an item's fields: everything else about it.
  const itemCtx = (skip) => {
    const f = { Item: sel?.name, Description: sel?.description, 'Set up / used': sel?.usage, 'Worked by': sel?.operate, 'Never': sel?.never, 'While in use': sel?.roundNotes, 'Comes off': sel?.endText,
      Kind: sel?.pump ? `${sel.pumpKind === 'manual' ? 'manual' : 'electric'} pump (fills with ${sel.medium || 'air'})` : 'item', 'Attaches to': [...(sel?.attachTo?.slots || []).map(id => (world.slots || []).find(s => s.id === id)?.name || id), ...(sel?.attachTo?.items || []).map(id => items.find(i => i.id === id)?.name || id)].join(', ') };
    const map = { description: 'Description', usage: 'Set up / used', operate: 'Worked by', roundNotes: 'While in use', endText: 'Comes off' };
    delete f[map[skip]];
    return f;
  };
  const toggle = (list, id, on) => (on ? [...new Set([...list, id])] : list.filter(x => x !== id));

  const addItem = () => {
    const it = { id: newId('item'), name: 'New item', description: '', attachTo: { slots: [], items: [] }, burstPoints: 0, activeOnly: false, pump: false, realDevice: false };
    save({ ...world, items: [...items, it] }); setSelId(it.id);
  };
  const delItem = () => {
    if (!window.confirm(`Delete “${sel.name}”? Zones using it lose it too.`)) return;
    save({ ...world, items: items.filter(i => i.id !== sel.id).map(i => ({ ...i, attachTo: { ...i.attachTo, items: i.attachTo.items.filter(x => x !== sel.id) } })) });
    setSelId(null);
  };
  const delSlot = (s) => {
    const using = items.filter(i => i.attachTo.slots.includes(s.id)).length;
    if (using && !window.confirm(`${using} item(s) attach to “${s.name}”. Delete the slot anyway?`)) return;
    save({ ...world, slots: slots.filter(x => x.id !== s.id), items: items.map(i => ({ ...i, attachTo: { ...i.attachTo, slots: i.attachTo.slots.filter(x => x !== s.id) } })) });
  };
  const fitsLabel = (it) => [...it.attachTo.slots.map(s => slots.find(x => x.id === s)?.name), ...it.attachTo.items.map(i => items.find(x => x.id === i)?.name)].filter(Boolean).join(', ') || 'nothing yet';

  return (
    <div className="zn">
      <div className="zn-col">
        <h4 className="zn-h">Equip slots <span className="zn-status">{status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved ✓' : ''}</span></h4>
        <p className="section-hint">Places on a body an item can go. Used by every zone.</p>
        {slots.map(s => (
          <div key={s.id} className="zn-row">
            <input type="text" value={s.name} onChange={(e) => setSlots(slots.map(x => (x.id === s.id ? { ...x, name: e.target.value } : x)))} />
            <button type="button" className="btn btn-sm btn-danger" onClick={() => delSlot(s)} title="Delete slot">−</button>
          </div>
        ))}
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => setSlots([...slots, { id: newId('slot'), name: 'New slot' }])}>+ Slot</button>

        <details className="zn-sec" style={{ marginTop: 14 }}>
          <summary>States ({(world.states || []).length})</summary>
          <div className="zn-sec-body">
            <p className="section-hint">What a person can be. “Acts” = can take actions and wander; “In scenes” = can be talked to. Awake and Dead (set by a burst) can be renamed but not deleted.</p>
            {(world.states || []).map(s => {
              const locked = s.id === 'awake' || s.id === 'dead';
              const setS = (p) => save({ ...world, states: world.states.map(x => (x.id === s.id ? { ...x, ...p } : x)) });
              return (
                <div key={s.id} className="zn-row">
                  <input type="text" value={s.name} onChange={(e) => setS({ name: e.target.value })} style={{ width: 110 }} />
                  <label className="zn-check" title="Can take actions and wander"><input type="checkbox" disabled={locked} checked={!!s.canAct} onChange={(e) => setS({ canAct: e.target.checked })} />Acts</label>
                  <label className="zn-check" title="Can be part of a scene"><input type="checkbox" disabled={locked} checked={!!s.meet} onChange={(e) => setS({ meet: e.target.checked })} />In scenes</label>
                  {!locked && <button type="button" className="btn btn-sm btn-danger" onClick={() => save({ ...world, states: world.states.filter(x => x.id !== s.id) })}>−</button>}
                </div>
              );
            })}
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => save({ ...world, states: [...(world.states || []), { id: newId('state'), name: 'New state', canAct: false, meet: true }] })}>+ State</button>
          </div>
        </details>

        <details className="zn-sec">
          <summary>Burst risk signs ({(world.burstSigns || []).length})</summary>
          <div className="zn-sec-body">
            <p className="section-hint">What an over-full belly shows at each burst-risk score. They stack: at 2 points the AI is told the 1-point sign and the 2-point sign. Only used above 100%.</p>
            {(world.burstSigns || []).map((x, i) => (
              <div key={i} className="zn-row">
                <input type="number" min="0" step="0.5" value={x.points} style={{ width: 64 }} title="Points"
                  onChange={(e) => save({ ...world, burstSigns: world.burstSigns.map((y, j) => (j === i ? { ...y, points: Number(e.target.value) || 0 } : y)) })} />
                <input type="text" value={x.text} style={{ flex: 1 }} placeholder="e.g. navel bulging outward"
                  onChange={(e) => save({ ...world, burstSigns: world.burstSigns.map((y, j) => (j === i ? { ...y, text: e.target.value } : y)) })} />
                <button type="button" className="btn btn-sm btn-danger" onClick={() => save({ ...world, burstSigns: world.burstSigns.filter((y, j) => j !== i) })}>−</button>
              </div>
            ))}
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => {
              const list = world.burstSigns || [];
              save({ ...world, burstSigns: [...list, { points: (list[list.length - 1]?.points || 0) + 1, text: '' }] });
            }}>+ Sign</button>
          </div>
        </details>

        <details className="zn-sec">
          <summary>Poses ({(world.poses || []).length})</summary>
          <div className="zn-sec-body">
            <p className="section-hint">Standing, sitting… — optionally on a piece of furniture in the room.</p>
            {(world.poses || []).map(s => (
              <div key={s.id} className="zn-row">
                <input type="text" value={s.name} onChange={(e) => save({ ...world, poses: world.poses.map(x => (x.id === s.id ? { ...x, name: e.target.value } : x)) })} />
                {s.id !== 'standing' && <button type="button" className="btn btn-sm btn-danger" onClick={() => save({ ...world, poses: world.poses.filter(x => x.id !== s.id) })}>−</button>}
              </div>
            ))}
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => save({ ...world, poses: [...(world.poses || []), { id: newId('pose'), name: 'New pose' }] })}>+ Pose</button>
          </div>
        </details>

        <details className="zn-sec">
          <summary>Furniture ({(world.furniture || []).length})</summary>
          <div className="zn-sec-body">
            <p className="section-hint">Define a piece once, place it in any room (Zones → room → “+ From World furniture”). Edits here show in every room using it.</p>
            {(world.furniture || []).map(f => (
              <div key={f.id} className="zn-row">
                <input type="text" value={f.name} onChange={(e) => save({ ...world, furniture: world.furniture.map(x => (x.id === f.id ? { ...x, name: e.target.value } : x)) })} style={{ width: 150 }} />
                <WandText rows={1} value={f.description} onChange={(v) => save({ ...world, furniture: world.furniture.map(x => (x.id === f.id ? { ...x, description: v } : x)) })}
                  field={`description of the furniture "${f.name}"`} guide="One sentence, third person: what it looks like and anything about it that matters for scenes (straps, padding, height)." context={() => ({ Furniture: f.name })} placeholder="Description" style={{ flex: 1 }} />
                <button type="button" className="btn btn-sm btn-danger" onClick={() => window.confirm(`Delete “${f.name}” from World furniture? Rooms using it keep their own copy.`) && save({ ...world, furniture: world.furniture.filter(x => x.id !== f.id) })}>−</button>
              </div>
            ))}
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => save({ ...world, furniture: [...(world.furniture || []), { id: newId('wf'), name: 'New furniture', description: '' }] })}>+ Furniture</button>
          </div>
        </details>

        <h4 className="zn-h" style={{ marginTop: 16 }}>Items</h4>
        <button type="button" className="btn btn-primary" style={{ width: '100%' }} onClick={addItem}>+ New item</button>
        <div className="zn-list">
          {items.map(i => (
            <button key={i.id} type="button" className={`zn-item ${i.id === selId ? 'sel' : ''}`} onClick={() => setSelId(i.id)}>
              <span>{i.name}</span>
              <em>{KIND_ICON[i.kind || (i.pump ? 'pump' : 'other')] || ''} {i.burstPoints ? `${i.burstPoints} pt` : ''}</em>
            </button>
          ))}
        </div>
      </div>

      <div className="zn-editor">
        {!sel && <p className="section-hint" style={{ padding: 12 }}>Pick an item or create one. Items here can be added to any zone's equip list.</p>}
        {sel && (
          <>
            <div className="zn-row">
              <input type="text" value={sel.name} onChange={(e) => setItem({ name: e.target.value })} style={{ flex: 1, fontWeight: 600 }} />
              <button type="button" className="btn btn-sm btn-danger" onClick={delItem}>Delete</button>
            </div>
            <div className="form-group">
              <label>Description</label>
              <WandText value={sel.description} onChange={(v) => setItem({ description: v })} field={`description of the item "${sel.name}"`} guide="1-2 sentences, third person: what it is, what it looks like, what it does." context={() => itemCtx('description')} placeholder="What it is and does — the AI uses this when narrating it." />
            </div>
            <details className="zn-sec" open={!!(sel.usage || sel.roundNotes || sel.endText || sel.operate || sel.never)}>
              <summary>How the AI describes it <span className="section-hint">— used in chats (Story Rules items, Scene-tab pump device) and zones</span></summary>
              <div className="zn-sec-body">
                <div className="form-group"><label>{sel.pump ? 'How it\'s set up' : 'How it\'s put on / used'}</label>
                  <WandText value={sel.usage} onChange={(v) => setItem({ usage: v })} field={`how "${sel.name}" is ${sel.pump ? 'set up' : 'put on / used'}`} guide="A short phrase or sentence, lowercase, no subject (it is slotted into narration)." context={() => itemCtx('usage')} placeholder="buckled behind the head; muffles words into moans" /></div>
                {sel.pump && <div className="form-group"><label>How it's worked</label>
                  <WandText value={sel.operate} onChange={(v) => setItem({ operate: v })} field={`how the pump "${sel.name}" is worked`} guide="A short phrase, lowercase, starting with a verb, physically accurate for this device." context={() => itemCtx('operate')} placeholder="squeezes the bulb (each squeeze forces in one small puff)" /></div>}
                {sel.pump && <div className="form-group"><label>Never (things it can't do — keeps the AI honest)</label>
                  <input type="text" value={sel.never || ''} onChange={(e) => setItem({ never: e.target.value })} placeholder="a switch, a dial, a motor" style={{ width: '100%' }} /></div>}
                {sel.pump && <div className="form-group"><label>Fills with</label>
                  <select value={sel.medium || 'air'} onChange={(e) => setItem({ medium: e.target.value })}>
                    <option value="air">Air</option><option value="gas">Gas</option><option value="liquid">Liquid (pick a fluid in scenes)</option>
                  </select></div>}
                {!sel.pump && <div className="form-group"><label>While in use — one line per reply, in order</label>
                  <WandText rows={3} value={sel.roundNotes} onChange={(v) => setItem({ roundNotes: v })} field={`progression notes while "${sel.name}" is in use (one short line per reply, in order)`} guide="3-6 lines, one per line, each a short lowercase phrase that escalates. No numbering." context={() => itemCtx('roundNotes')} placeholder={'words come out muffled\ndrool starts to gather'} /></div>}
                <div className="form-group"><label>When it comes off</label>
                  <WandText value={sel.endText} onChange={(v) => setItem({ endText: v })} field={`what happens when "${sel.name}" comes off`} guide="A short phrase or sentence, lowercase." context={() => itemCtx('endText')} placeholder="the strap is unbuckled; they gasp and work their jaw" /></div>
              </div>
            </details>

            <div className="form-group">
              <label>Attaches to — body slots</label>
              <div className="zn-chips">
                {slots.map(s => (
                  <label key={s.id} className={`zn-chip ${sel.attachTo.slots.includes(s.id) ? 'on' : ''}`}>
                    <input type="checkbox" checked={sel.attachTo.slots.includes(s.id)} onChange={(e) => setItem({ attachTo: { ...sel.attachTo, slots: toggle(sel.attachTo.slots, s.id, e.target.checked) } })} />{s.name}
                  </label>
                ))}
              </div>
            </div>
            <div className="form-group">
              <label>Attaches to — other items <span className="section-hint">(e.g. a pump goes on a nozzle or catheter)</span></label>
              <div className="zn-chips">
                {items.filter(i => i.id !== sel.id).map(i => (
                  <label key={i.id} className={`zn-chip ${sel.attachTo.items.includes(i.id) ? 'on' : ''}`}>
                    <input type="checkbox" checked={sel.attachTo.items.includes(i.id)} onChange={(e) => setItem({ attachTo: { ...sel.attachTo, items: toggle(sel.attachTo.items, i.id, e.target.checked) } })} />{i.name}
                  </label>
                ))}
              </div>
              <p className="section-hint">Fits: {fitsLabel(sel)}</p>
            </div>

            <div className="form-group zn-grid">
              <label>Burst risk points
                <input type="number" min="0" step="0.5" value={sel.burstPoints} onChange={(e) => setItem({ burstPoints: Number(e.target.value) || 0 })} />
              </label>
              <label className="zn-check"><input type="checkbox" checked={!!sel.activeOnly} onChange={(e) => setItem({ activeOnly: e.target.checked })} /> Points only while running / in use</label>
              <label>Type
                <select value={sel.kind || (sel.pump ? 'pump' : 'other')} onChange={(e) => {
                  const k = e.target.value;
                  setItem(k === 'pump'
                    ? { kind: k, pump: true, pumpKind: sel.pumpKind || 'electric', flow: sel.flow ?? 25, ccPerUse: sel.ccPerUse || 40, realDevice: sel.pump ? sel.realDevice : false, medium: sel.medium || 'air' }
                    : { kind: k, pump: false, pumpKind: '', realDevice: false });
                }}>
                  {ITEM_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              {sel.pump && (
                <div className="zn-pumpbox" style={{ gridColumn: '1 / -1' }}>
                  <label className="zn-inline" title="Per second: switched on/off and runs in real time. Per squeeze/stroke: worked by hand, a set number of times.">Pushes
                    <input type="number" min="0" max="5000" step="1" style={{ width: 80 }}
                      value={sel.pumpKind === 'manual' ? (sel.ccPerUse ?? 40) : (sel.flow ?? 25)}
                      onChange={(e) => setItem(sel.pumpKind === 'manual' ? { ccPerUse: Math.max(1, Number(e.target.value) || 1) } : { flow: Math.max(0, Number(e.target.value) || 0) })} />
                    cc per
                    <select value={sel.pumpKind === 'manual' ? 'manual' : 'electric'} onChange={(e) => {
                      const manual = e.target.value === 'manual';
                      const v = manual ? (sel.flow || 40) : (sel.ccPerUse || 25);
                      setItem(manual ? { pumpKind: 'manual', ccPerUse: v, flow: 0, realDevice: sel.realDevice !== false } : { pumpKind: 'electric', flow: v, ccPerUse: 0 });
                    }}>
                      <option value="electric">second (on / off)</option>
                      <option value="manual">squeeze / stroke (by hand)</option>
                    </select>
                  </label>
                  <label className="zn-inline" title="Used on the persona you play. Stage prop: it only happens in the story.">On you it
                    <select value={sel.realDevice ? 'real' : 'prop'} onChange={(e) => setItem({ realDevice: e.target.value === 'real' })}>
                      <option value="real">drives your real pump</option>
                      <option value="prop">is a stage prop (story only)</option>
                    </select>
                  </label>
                  <p className="section-hint" style={{ margin: '4px 0 0' }}>
                    {sel.pumpKind === 'manual'
                      ? (sel.realDevice ? 'Each squeeze/stroke on you runs your real pump for that many cc (seconds from your calibration and volume).' : 'Fills the story only — your real pump stays off.')
                      : (sel.realDevice ? 'Switched on for you, your real pump runs until it\'s switched off and the game fills at your calibrated rate; on others it fills at the cc/s above.' : 'Fills at the cc/s above (as a % of each person\'s volume). 0 = suction only.')}
                    {' '}Bulb ≈ 40cc a squeeze, bicycle pump ≈ 200cc a stroke.
                  </p>
                </div>
              )}
              <label className="zn-check" title="Can't be picked up or carried: in play it's hooked up by hose from where it stands (Connect…), and pulls free if the person leaves the room"><input type="checkbox" checked={!!sel.stationary} onChange={(e) => setItem({ stationary: e.target.checked })} /> Stays in the room (connect by hose)</label>
            </div>
            <p className="section-hint">Burst points count only above 100% capacity. A character bursts at the zone's point limit (default 5) or its capacity cap (default 130%).</p>
          </>
        )}
      </div>
    </div>
  );
}

export default WorldTab;
