import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import { newId } from './zoneRules';
import WandText from './WandText';

// Zone rules — one list, each rule scoped to the whole zone, one room, or one person.
// WHEN something happens → (chance) → DO steps. A "Choice" step shows the player buttons and runs
// the picked branch, so a room can open with choices that branch out from there.
// Narrowest scope fires first (person → room → zone); "stop broader rules" lets a room or person
// override a zone-wide rule.

const WHEN = [
  { type: 'option', label: 'The player picks an option the AI offers' },
  { type: 'enter', label: 'Someone enters a room' },
  { type: 'capacity', label: 'Capacity reaches %' },
  { type: 'burst', label: 'Someone bursts' },
  { type: 'picked_up', label: 'The player picks up an item' },
  { type: 'fitted', label: 'An item is fitted' },
  { type: 'pump', label: 'A pump is switched on' },
  { type: 'scene_start', label: 'A scene starts' },
  { type: 'scene_end', label: 'A scene ends' },
  { type: 'turn', label: 'Turn number / every N turns' },
  { type: 'start', label: 'The playthrough starts' },
  { type: 'ix_done', label: 'An interaction is completed' },
  { type: 'room_state', label: 'A room\'s state changes' },
];
const allIx = (zone) => (zone.rooms || []).flatMap(r => (r.interactions || []).map(x => ({ ...x, roomName: r.name })));
const STEPS = [
  { type: 'text', label: 'Show text', make: () => ({ text: '', ai: false }) },
  { type: 'image', label: 'Show an image', make: () => ({ tag: '', caption: '' }) },
  { type: 'choice', label: 'Give the player a choice', make: () => ({ prompt: '', options: [{ id: newId('o'), label: '', do: [] }, { id: newId('o'), label: '', do: [] }] }) },
  { type: 'capacity', label: 'Change capacity', make: () => ({ who: 'self', op: 'inc', value: 10 }) },
  { type: 'points', label: 'Add burst points', make: () => ({ who: 'self', value: 1 }) },
  { type: 'state', label: 'Set state', make: () => ({ who: 'self', status: 'asleep' }) },
  { type: 'pose', label: 'Set pose', make: () => ({ who: 'self', pose: 'sitting', on: '' }) },
  { type: 'mute', label: 'Mute / unmute', make: () => ({ who: 'self', on: true }) },
  { type: 'activity', label: 'Set activity', make: () => ({ who: 'self', text: '' }) },
  { type: 'restrain', label: 'Restrain / free', make: () => ({ who: 'persona', text: '' }) },
  { type: 'move', label: 'Move to a room', make: () => ({ who: 'self', roomId: '' }) },
  { type: 'give', label: 'Give an item', make: () => ({ who: 'persona', itemId: '' }) },
  { type: 'ground', label: 'Put an item on the ground', make: () => ({ roomId: '', itemId: '' }) },
  { type: 'fit', label: 'Fit an item', make: () => ({ who: 'self', itemId: '' }) },
  { type: 'remove', label: 'Remove an item', make: () => ({ who: 'self', itemId: '' }) },
  { type: 'pump', label: 'Electric pump on / off', make: () => ({ who: 'self', itemId: '', on: true }) },
  { type: 'manual', label: 'Work a manual pump', make: () => ({ who: 'self', itemId: '', count: 5 }) },
  { type: 'roomState', label: 'Set room state', make: () => ({ roomId: '', op: 'set', value: 1 }) },
  { type: 'completeIx', label: 'Complete an interaction', make: () => ({ ixId: '' }) },
  { type: 'toggle', label: 'Turn a rule on / off', make: () => ({ ruleId: '', on: false }) },
  { type: 'stop', label: 'Stop this rule', make: () => ({}) },
];

export default function ZoneRulesTab({ zone, world, patch, focus }) {
  const rules = zone.rules || [];
  const [filter, setFilter] = useState(focus || 'all');
  const [selId, setSelId] = useState(null);
  const sel = rules.find(r => r.id === selId) || null;
  const people = zone.chars || [];
  const rooms = zone.rooms || [];
  const scopeKey = (r) => (r.scope?.type === 'room' ? `room:${r.scope.id}` : r.scope?.type === 'person' ? `person:${r.scope.id}` : 'zone');
  const scopeLabel = (r) => (r.scope?.type === 'room' ? `Room · ${rooms.find(x => x.id === r.scope.id)?.name || '?'}` : r.scope?.type === 'person' ? `Person · ${people.find(x => x.id === r.scope.id)?.name || '?'}` : 'Zone-wide');
  const visible = rules.filter(r => filter === 'all' || scopeKey(r) === filter);
  const setRules = (next) => patch({ rules: next });
  const setRule = (p) => setRules(rules.map(r => (r.id === sel.id ? { ...r, ...p } : r)));

  const add = () => {
    const [t, id] = filter.split(':');
    const scope = t === 'room' || t === 'person' ? { type: t, id } : { type: 'zone' };
    const r = { id: newId('zr'), name: 'New rule', enabled: true, scope, when: { type: t === 'person' ? 'capacity' : 'enter', first: true, percent: 100 }, once: true, do: [] };
    setRules([...rules, r]); setSelId(r.id);
  };

  return (
    <div className="zr">
      <div className="zr-side">
        <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: '100%' }}>
          <option value="all">All rules ({rules.length})</option>
          <option value="zone">Zone-wide</option>
          <optgroup label="Rooms">{rooms.map(r => <option key={r.id} value={`room:${r.id}`}>{r.name}</option>)}</optgroup>
          <optgroup label="People">{people.map(c => <option key={c.id} value={`person:${c.id}`}>{c.name}{c.kind === 'persona' ? ' (persona)' : ''}</option>)}</optgroup>
        </select>
        <button type="button" className="btn btn-primary" style={{ width: '100%' }} onClick={add}>+ New rule</button>
        {!visible.length && <p className="section-hint">No rules here yet.</p>}
        {visible.map(r => (
          <button key={r.id} type="button" className={`zn-item ${r.id === selId ? 'sel' : ''} ${r.enabled === false ? 'zr-off' : ''}`} onClick={() => setSelId(r.id)}>
            <span>{r.name || 'Rule'}<br /><em>{scopeLabel(r)} · {WHEN.find(w => w.type === r.when?.type)?.label || '?'}</em></span>
          </button>
        ))}
      </div>
      <div className="zn-editor">
        {!sel ? <p className="section-hint" style={{ padding: 12 }}>Pick a rule or make one. Person rules only see events about that person; room rules only what happens in that room; zone rules everything. Narrowest fires first.</p> : (
          <RuleEditor key={sel.id} r={sel} set={setRule} zone={zone} world={world} rules={rules}
            onDelete={() => { if (window.confirm(`Delete “${sel.name}”?`)) { setRules(rules.filter(x => x.id !== sel.id)); setSelId(null); } }}
            onDup={() => { const c = JSON.parse(JSON.stringify(sel)); c.id = newId('zr'); c.name = `${sel.name} (copy)`; setRules([...rules, c]); setSelId(c.id); }} />
        )}
      </div>
    </div>
  );
}

function WhoSel({ value, onChange, zone, self = true, anyone = false, groups = true }) {
  return (
    <select value={value || (self ? 'self' : 'persona')} onChange={(e) => onChange(e.target.value)}>
      {self && <option value="self">The person this is about</option>}
      {anyone && <option value="anyone">Anyone</option>}
      <option value="persona">The persona being played</option>
      {groups && <option value="here">Everyone in the room</option>}
      {groups && <option value="scene">Everyone in the scene</option>}
      {(zone.chars || []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}
const ItemSel = ({ value, onChange, world, any, pumps }) => (
  <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
    <option value="">{any ? 'Any item' : 'Pick an item…'}</option>
    {world.items.filter(i => (pumps === 'electric' ? i.pump && i.pumpKind !== 'manual' : pumps === 'manual' ? i.pumpKind === 'manual' : true)).map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
  </select>
);
const RoomSel = ({ value, onChange, zone, any }) => (
  <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
    <option value="">{any || 'Pick a room…'}</option>
    {(zone.rooms || []).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
  </select>
);
const L = ({ label, children, wide }) => <label className={`zr-f ${wide ? 'wide' : ''}`}><span>{label}</span>{children}</label>;

function RuleEditor({ r, set, zone, world, rules, onDelete, onDup }) {
  const w = r.when || {};
  const setW = (p) => set({ when: { ...w, ...p } });
  const sc = r.scope || { type: 'zone' };
  const personScope = sc.type === 'person';
  const scopeVal = sc.type === 'zone' ? 'zone' : `${sc.type}:${sc.id}`;
  return (
    <div className="zr-ed">
      <div className="zn-row">
        <input type="text" value={r.name} onChange={(e) => set({ name: e.target.value })} style={{ flex: 1, fontWeight: 600 }} />
        <label className="zn-check"><input type="checkbox" checked={r.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} /> On</label>
        <button type="button" className="btn btn-sm btn-secondary" onClick={onDup}>Duplicate</button>
        <button type="button" className="btn btn-sm btn-danger" onClick={onDelete}>Delete</button>
      </div>

      <div className="zr-block when">
        <div className="zr-tag">When</div>
        <div className="zr-grid">
          <L label="Belongs to">
            <select value={scopeVal} onChange={(e) => { const [t, id] = e.target.value.split(':'); set({ scope: t === 'zone' ? { type: 'zone' } : { type: t, id } }); }}>
              <option value="zone">The whole zone</option>
              <optgroup label="A room">{(zone.rooms || []).map(x => <option key={x.id} value={`room:${x.id}`}>{x.name}</option>)}</optgroup>
              <optgroup label="A person">{(zone.chars || []).map(x => <option key={x.id} value={`person:${x.id}`}>{x.name}</option>)}</optgroup>
            </select>
          </L>
          <L label="Happens when">
            <select value={w.type || 'enter'} onChange={(e) => set({ when: { type: e.target.value, percent: 100, first: true } })}>
              {WHEN.filter(x => !(personScope && ['turn', 'start', 'ix_done', 'room_state'].includes(x.type))).map(x => <option key={x.type} value={x.type}>{x.label}</option>)}
            </select>
          </L>
          {!personScope && !['turn', 'start', 'ix_done', 'room_state', 'picked_up', 'option'].includes(w.type) && (
            <L label="About whom"><WhoSel zone={zone} value={w.who || (w.type === 'enter' ? 'persona' : 'anyone')} onChange={(v) => setW({ who: v })} self={false} anyone groups={false} /></L>
          )}
          {w.type === 'option' && <L label="What the option is about" wide><input type="text" value={w.idea || ''} maxLength={200} onChange={(e) => setW({ idea: e.target.value })} placeholder="Let Dr. Vale strap you to the table" /></L>}
          {w.type === 'option' && <p className="section-hint" style={{ gridColumn: '1 / -1' }}>The AI offers this when it suits the scene and words it itself. Picking it runs the steps below exactly, then the AI writes the scene around them. Use “Only if” to say when it is allowed{sc.type === 'zone' ? ', or tie it to a room or person above' : ''}.</p>}
          {w.type === 'enter' && sc.type !== 'room' && <L label="Which room"><RoomSel zone={zone} value={w.roomId} onChange={(v) => setW({ roomId: v })} any="Any room" /></L>}
          {w.type === 'enter' && <label className="zn-check"><input type="checkbox" checked={!!w.first} onChange={(e) => setW({ first: e.target.checked })} /> First visit only (the persona's first time in)</label>}
          {w.type === 'capacity' && <L label="Reaches %"><input type="number" min="1" max="300" value={w.percent ?? 100} onChange={(e) => setW({ percent: Number(e.target.value) || 100 })} /></L>}
          {['fitted', 'pump', 'picked_up'].includes(w.type) && <L label="Item"><ItemSel world={world} any value={w.itemId} onChange={(v) => setW({ itemId: v })} pumps={w.type === 'pump' ? 'electric' : null} /></L>}
          {w.type === 'ix_done' && <L label="Interaction"><select value={w.ixId || ''} onChange={(e) => setW({ ixId: e.target.value })}><option value="">Any</option>{allIx(zone).map(x => <option key={x.id} value={x.id}>{x.name} ({x.roomName})</option>)}</select></L>}
          {w.type === 'room_state' && sc.type !== 'room' && <L label="Which room"><RoomSel zone={zone} value={w.roomId} onChange={(v) => setW({ roomId: v })} any="Any room" /></L>}
          {w.type === 'room_state' && <L label="Becomes (blank = any change)"><input type="number" value={w.value ?? ''} onChange={(e) => setW({ value: e.target.value === '' ? '' : Number(e.target.value) })} /></L>}
          {w.type === 'turn' && <L label="At turn (blank = use every)"><input type="number" min="1" value={w.at || ''} onChange={(e) => setW({ at: Number(e.target.value) || undefined })} /></L>}
          {w.type === 'turn' && !w.at && <L label="Every N turns"><input type="number" min="1" value={w.every || 5} onChange={(e) => setW({ every: Number(e.target.value) || 5 })} /></L>}
        </div>
        <div className="zr-grid">
          <L label="Fires"><select value={r.once === false ? 'every' : 'once'} onChange={(e) => set({ once: e.target.value === 'once' })}><option value="once">Once per playthrough</option><option value="every">Every time</option></select></L>
          {w.type !== 'option' && <L label="Chance %"><input type="number" min="1" max="100" value={r.chance || 100} onChange={(e) => set({ chance: Number(e.target.value) >= 100 ? undefined : Number(e.target.value) || undefined })} /></L>}
          <label className="zn-check" title="When this rule fires, broader rules (room/zone) for the same event don't"><input type="checkbox" checked={!!r.stopBroader} onChange={(e) => set({ stopBroader: e.target.checked })} /> Stop broader rules</label>
        </div>
      </div>

      <div className="zr-block only">
        <div className="zr-tag">Only if <span className="section-hint" style={{ textTransform: 'none', fontWeight: 400 }}>— all must be true (optional)</span></div>
        <Conditions list={r.only || []} onChange={(only) => set({ only })} zone={zone} world={world} />
      </div>

      <div className="zr-block do">
        <div className="zr-tag">Do</div>
        <Steps steps={r.do || []} onChange={(d) => set({ do: d })} zone={zone} world={world} rules={rules} />
      </div>
    </div>
  );
}

const OPS = [['eq', 'is'], ['ne', 'is not'], ['gte', 'is at least'], ['lte', 'is at most']];
export function Conditions({ list, onChange, zone, world }) {
  const upd = (i, p) => onChange(list.map((c, j) => (j === i ? { ...c, ...p } : c)));
  const whoSel = (c, i) => <WhoSel zone={zone} value={c.who || 'persona'} onChange={(v) => upd(i, { who: v })} groups={false} />;
  return (
    <div className="zr-steps">
      {list.map((c, i) => (
        <div key={i} className="zr-grid zr-cond">
          {c.type === 'roomState' && (<>
            <span>State of</span><RoomSel zone={zone} value={c.roomId} onChange={(v) => upd(i, { roomId: v })} any="the room it happened in" />
            <select value={c.op || 'eq'} onChange={(e) => upd(i, { op: e.target.value })}>{OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <input type="number" value={c.value ?? 0} onChange={(e) => upd(i, { value: Number(e.target.value) || 0 })} />
          </>)}
          {c.type === 'ixDone' && (<>
            <select value={c.ixId || ''} onChange={(e) => upd(i, { ixId: e.target.value })}><option value="">Pick an interaction…</option>{allIx(zone).map(x => <option key={x.id} value={x.id}>{x.name} ({x.roomName})</option>)}</select>
            <select value={c.is === false ? 'no' : 'yes'} onChange={(e) => upd(i, { is: e.target.value === 'yes' })}><option value="yes">is completed</option><option value="no">is not completed</option></select>
          </>)}
          {c.type === 'capacity' && (<>
            {whoSel(c, i)}<span>capacity</span>
            <select value={c.op || 'gte'} onChange={(e) => upd(i, { op: e.target.value })}>{OPS.filter(o => o[0] !== 'eq' && o[0] !== 'ne').map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <input type="number" value={c.value ?? 100} onChange={(e) => upd(i, { value: Number(e.target.value) || 0 })} /><span>%</span>
          </>)}
          {(c.type === 'restrained' || c.type === 'inRoom') && (<>
            {whoSel(c, i)}
            <select value={c.is === false ? 'no' : 'yes'} onChange={(e) => upd(i, { is: e.target.value === 'yes' })}><option value="yes">is</option><option value="no">is not</option></select>
            {c.type === 'restrained' ? <span>restrained</span> : <><span>in</span><RoomSel zone={zone} value={c.roomId} onChange={(v) => upd(i, { roomId: v })} /></>}
          </>)}
          {c.type === 'status' && (<>
            {whoSel(c, i)}
            <select value={c.is === false ? 'no' : 'yes'} onChange={(e) => upd(i, { is: e.target.value === 'yes' })}><option value="yes">is</option><option value="no">is not</option></select>
            <select value={c.status || 'awake'} onChange={(e) => upd(i, { status: e.target.value })}>{world.states.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </>)}
          <button type="button" className="zn-x" onClick={() => onChange(list.filter((x, j) => j !== i))}>×</button>
        </div>
      ))}
      <select className="zn-add" value="" onChange={(e) => e.target.value && onChange([...list, { type: e.target.value }])}>
        <option value="">+ Add a condition…</option>
        <option value="roomState">Room state is…</option>
        <option value="ixDone">An interaction is (not) completed</option>
        <option value="capacity">Someone's capacity is…</option>
        <option value="status">Someone's state is…</option>
        <option value="restrained">Someone is (not) restrained</option>
        <option value="inRoom">Someone is (not) in a room</option>
      </select>
    </div>
  );
}

export function Steps({ steps, onChange, zone, world, rules, depth = 0 }) {
  const upd = (i, p) => onChange(steps.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const del = (i) => onChange(steps.filter((s, j) => j !== i));
  const mv = (i, d) => { const n = [...steps]; const k = i + d; if (k < 0 || k >= n.length) return; [n[i], n[k]] = [n[k], n[i]]; onChange(n); };
  return (
    <div className="zr-steps">
      {steps.map((s, i) => (
        <div key={s.id || i} className="zr-step">
          <div className="zn-row">
            <b style={{ flex: 1 }}>{i + 1}. {STEPS.find(x => x.type === s.type)?.label || s.type}</b>
            <button type="button" className="zn-x" style={{ color: 'inherit' }} onClick={() => mv(i, -1)} title="Up">↑</button>
            <button type="button" className="zn-x" style={{ color: 'inherit' }} onClick={() => mv(i, 1)} title="Down">↓</button>
            <button type="button" className="zn-x" onClick={() => del(i)} title="Remove">×</button>
          </div>
          <StepFields s={s} set={(p) => upd(i, p)} zone={zone} world={world} rules={rules} depth={depth} />
        </div>
      ))}
      <select className="zn-add" value="" onChange={(e) => { const m = STEPS.find(x => x.type === e.target.value); if (m) onChange([...steps, { id: newId('s'), type: m.type, ...m.make() }]); }}>
        <option value="">+ Add a step…</option>
        {STEPS.filter(x => depth < 4 || x.type !== 'choice').map(x => <option key={x.type} value={x.type}>{x.label}</option>)}
      </select>
    </div>
  );
}

// Images come from the Media Album, by tag.
function ImagePick({ value, onChange }) {
  const [list, setList] = useState(null);
  useEffect(() => { apiFetch(`${API_BASE}/api/media/images`).then(r => setList(Array.isArray(r) ? r : r?.images || [])).catch(() => setList([])); }, []);
  const tags = (list || []).map(i => i.tag).filter(Boolean);
  if (list && !tags.length && !value) return <span className="section-hint">Add images under Media Album first.</span>;
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">Pick…</option>
      {value && !tags.includes(value) && <option value={value}>{value}{list ? ' (missing)' : ''}</option>}
      {tags.map(t => <option key={t} value={t}>{t}</option>)}
    </select>
  );
}

function StepFields({ s, set, zone, world, rules, depth }) {
  const who = <L label="Who"><WhoSel zone={zone} value={s.who} onChange={(v) => set({ who: v })} /></L>;
  switch (s.type) {
    case 'text': return (
      <div className="zr-grid">
        <L label="Text" wide><WandText value={s.text} onChange={(v) => set({ text: v })} field="a story message shown to the player when a rule fires" guide="Second person to [Player], present tense, 1-3 sentences." context={() => ({ Zone: zone.name, 'Zone scenario': zone.scenario })} placeholder="A door slams somewhere upstairs. [Player] can use names." /></L>
        <label className="zn-check"><input type="checkbox" checked={!!s.ai} onChange={(e) => set({ ai: e.target.checked })} /> Let the AI write it up from this</label>
      </div>);
    case 'image': return (
      <div className="zr-grid">
        <L label="Image"><ImagePick value={s.tag} onChange={(v) => set({ tag: v })} /></L>
        <L label="Caption (optional)" wide><input type="text" value={s.caption || ''} onChange={(e) => set({ caption: e.target.value })} /></L>
      </div>);
    case 'choice': return (
      <div>
        <L label="Prompt" wide><WandText rows={1} value={s.prompt} onChange={(v) => set({ prompt: v })} maxTokens={120} field="the question shown above a choice the player must make" guide="One short sentence or question, second person." context={() => ({ Zone: zone.name, 'Zone scenario': zone.scenario, Options: (s.options || []).map(o => o.label).filter(Boolean).join(' / ') })} placeholder="What do you do?" /></L>
        {(s.options || []).map((o, k) => (
          <div key={o.id || k} className="zr-branch">
            <div className="zn-row">
              <span>Option {k + 1}</span>
              <input type="text" value={o.label} onChange={(e) => set({ options: s.options.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} placeholder="Button text" style={{ flex: 1 }} />
              <button type="button" className="zn-x" onClick={() => set({ options: s.options.filter((x, j) => j !== k) })}>×</button>
            </div>
            <Steps steps={o.do || []} onChange={(d) => set({ options: s.options.map((x, j) => (j === k ? { ...x, do: d } : x)) })} zone={zone} world={world} rules={rules} depth={depth + 1} />
          </div>
        ))}
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => set({ options: [...(s.options || []), { id: newId('o'), label: '', do: [] }] })}>+ Option</button>
        <p className="section-hint">Steps after the choice run once the picked branch is done.</p>
      </div>);
    case 'capacity': return (
      <div className="zr-grid">{who}
        <L label="Change"><select value={s.op || 'inc'} onChange={(e) => set({ op: e.target.value })}><option value="inc">Raise by</option><option value="dec">Lower by</option><option value="set">Set to</option></select></L>
        <L label="%"><input type="number" value={s.value ?? 10} onChange={(e) => set({ value: Number(e.target.value) || 0 })} /></L>
      </div>);
    case 'points': return <div className="zr-grid">{who}<L label="Points (negative removes)"><input type="number" step="0.5" value={s.value ?? 1} onChange={(e) => set({ value: Number(e.target.value) || 0 })} /></L></div>;
    case 'state': return <div className="zr-grid">{who}<L label="State"><select value={s.status} onChange={(e) => set({ status: e.target.value })}>{world.states.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
      {(zone.chars || []).filter(c => (c.states || []).length).map(c => <optgroup key={c.id} label={`${c.name}'s own (only applies to ${c.name})`}>{c.states.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>)}</select></L></div>;
    case 'pose': return <div className="zr-grid">{who}<L label="Pose"><select value={s.pose} onChange={(e) => set({ pose: e.target.value })}>{world.poses.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></L>
      <L label="On"><select value={s.on || ''} onChange={(e) => set({ on: e.target.value })}><option value="">the floor</option>{(zone.rooms || []).flatMap(r => r.furniture.map(f => <option key={f.id} value={f.id}>{f.name} ({r.name})</option>))}</select></L></div>;
    case 'mute': return <div className="zr-grid">{who}<L label="Becomes"><select value={s.on === false ? 'off' : 'on'} onChange={(e) => set({ on: e.target.value === 'on' })}><option value="on">Muted</option><option value="off">Speaks</option></select></L></div>;
    case 'activity': return <div className="zr-grid">{who}<L label="Now doing" wide><input type="text" value={s.text || ''} onChange={(e) => set({ text: e.target.value })} placeholder="counting the squeezes out loud" /></L></div>;
    case 'restrain': return <div className="zr-grid">{who}<L label="How (blank = set free)" wide><input type="text" value={s.text || ''} onChange={(e) => set({ text: e.target.value })} placeholder="strapped to the exam table" /></L></div>;
    case 'move': return <div className="zr-grid">{who}<L label="To"><select value={s.roomId || ''} onChange={(e) => set({ roomId: e.target.value })}>
      <option value="">Pick…</option><option value="_here">Where the player is (characters)</option><option value="_back">Back where they came from (characters)</option>
      {(zone.rooms || []).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></L></div>;
    case 'give': case 'fit': case 'remove': return <div className="zr-grid">{who}<L label="Item"><ItemSel world={world} value={s.itemId} onChange={(v) => set({ itemId: v })} /></L></div>;
    case 'ground': return <div className="zr-grid"><L label="Room"><RoomSel zone={zone} value={s.roomId} onChange={(v) => set({ roomId: v })} any="Where it happened" /></L><L label="Item"><ItemSel world={world} value={s.itemId} onChange={(v) => set({ itemId: v })} /></L></div>;
    case 'pump': return <div className="zr-grid">{who}<L label="Pump"><ItemSel world={world} any pumps="electric" value={s.itemId} onChange={(v) => set({ itemId: v })} /></L>
      <L label="Turn"><select value={s.on === false ? 'off' : 'on'} onChange={(e) => set({ on: e.target.value === 'on' })}><option value="on">On</option><option value="off">Off</option></select></L></div>;
    case 'manual': return <div className="zr-grid">{who}<L label="Pump"><ItemSel world={world} any pumps="manual" value={s.itemId} onChange={(v) => set({ itemId: v })} /></L>
      <L label="Squeezes / strokes"><input type="number" min="1" max="50" value={s.count ?? 5} onChange={(e) => set({ count: Number(e.target.value) || 1 })} /></L></div>;
    case 'roomState': return <div className="zr-grid"><L label="Room"><RoomSel zone={zone} value={s.roomId} onChange={(v) => set({ roomId: v })} any="Where it happened" /></L>
      <L label="Change"><select value={s.op || 'set'} onChange={(e) => set({ op: e.target.value })}><option value="set">Set to</option><option value="inc">Add</option></select></L>
      <L label="Value"><input type="number" value={s.value ?? 1} onChange={(e) => set({ value: Number(e.target.value) || 0 })} /></L></div>;
    case 'completeIx': return <div className="zr-grid"><L label="Interaction"><select value={s.ixId || ''} onChange={(e) => set({ ixId: e.target.value })}><option value="">Pick…</option>{allIx(zone).map(x => <option key={x.id} value={x.id}>{x.name} ({x.roomName})</option>)}</select></L></div>;
    case 'toggle': return <div className="zr-grid"><L label="Rule"><select value={s.ruleId || ''} onChange={(e) => set({ ruleId: e.target.value })}><option value="">Pick a rule…</option>{rules.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></L>
      <L label="Turn"><select value={s.on === false ? 'off' : 'on'} onChange={(e) => set({ on: e.target.value === 'on' })}><option value="on">On</option><option value="off">Off</option></select></L></div>;
    default: return null;
  }
}
