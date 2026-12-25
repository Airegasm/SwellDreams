import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import { validTargets } from './zoneRules';
import { ATTITUDES } from '../../constants/stateValues';
import { PUMP_FLUID_OPTIONS } from '../../utils/pumpOptions';

const img = (src) => (src && src.startsWith('/') ? `${API_BASE}${src}` : src);

// Rooms as a small clickable map. Laid out breadth-first from the start room; places you haven't
// been to show as "?" until you visit, and only when a room you know leads there.
export function ZoneMap({ zone, view, busy, act }) {
  const rooms = zone.rooms;
  const here = view.room.id;
  const known = new Set([...(view.visited || []), here]);
  const start = rooms.find(r => r.id === zone.startRoomId) ? zone.startRoomId : rooms[0]?.id;
  const depth = {};
  const queue = [start];
  depth[start] = 0;
  const nbrs = (id) => [...(rooms.find(r => r.id === id)?.exits || []).map(x => x.to), ...rooms.filter(r => r.exits.some(x => x.to === id)).map(r => r.id)];
  while (queue.length) { const id = queue.shift(); for (const n of nbrs(id)) if (depth[n] === undefined) { depth[n] = depth[id] + 1; queue.push(n); } }
  const seen = rooms.filter(r => known.has(r.id) || rooms.some(k => known.has(k.id) && k.exits.some(x => x.to === r.id)));
  if (seen.length < 2) return null;
  const cols = {};
  for (const r of seen) (cols[depth[r.id] ?? 0] = cols[depth[r.id] ?? 0] || []).push(r);
  const keys = Object.keys(cols).map(Number).sort((a, b) => a - b);
  const rows = Math.max(...keys.map(k => cols[k].length));
  const W = 96; const H = 40; const pos = {};
  // Drawn top to bottom so long zones stay readable in a narrow panel.
  const width = rows * W;
  keys.forEach((k, y) => cols[k].forEach((r, x) => { pos[r.id] = { x: ((x + 0.5) / cols[k].length) * width, y: y * H + H / 2 }; }));
  const exitTo = (id) => view.room.exits.find(x => x.to === id);
  const lines = [];
  for (const r of seen) for (const x of r.exits) if (known.has(r.id) && pos[x.to] && !lines.some(l => l.a === x.to && l.b === r.id)) lines.push({ a: r.id, b: x.to });
  return (
    <svg className="mud-map" viewBox={`0 0 ${width} ${keys.length * H}`} style={{ maxHeight: Math.min(260, keys.length * H * 1.3) }} role="img" aria-label="Map">
      {lines.map(l => <line key={`${l.a}-${l.b}`} x1={pos[l.a].x} y1={pos[l.a].y} x2={pos[l.b].x} y2={pos[l.b].y} />)}
      {seen.map(r => {
        const ex = exitTo(r.id);
        const nm = known.has(r.id) ? r.name : '?';
        return (
          <g key={r.id} className={`${r.id === here ? 'here' : ''} ${ex ? 'near' : ''} ${known.has(r.id) ? '' : 'unknown'}`}
            onClick={() => { if (ex && !busy) act({ type: 'move', exitId: ex.id }); }}>
            <title>{r.id === here ? `${r.name} (you are here)` : ex ? `Go to ${known.has(r.id) ? r.name : ex.label}` : nm}</title>
            <rect x={pos[r.id].x - 43} y={pos[r.id].y - 12} width="86" height="24" rx="4" />
            <text x={pos[r.id].x} y={pos[r.id].y + 4} textAnchor="middle">{nm.length > 14 ? `${nm.slice(0, 13)}…` : nm}</text>
          </g>
        );
      })}
    </svg>
  );
}

// A person's card: fullness, burst risk, state/pose, equipment (pumps, remove), and — for you —
// your inventory with drop / fit-to-someone, plus pose controls.
// ♀ / ♂ / ⚧, as the story plays them (a forced character gender included).
const SEX = { female: ['♀', 'woman', '#f48fb1'], male: ['♂', 'man', '#81b4ff'], nonbinary: ['⚧', 'nonbinary', '#c5a3ff'] };
export function Sex({ g, word }) {
  const s = SEX[g];
  return s ? <span className="mud-sex" style={{ color: s[2] }} title={s[1]} aria-label={s[1]}>{s[0]}{word ? ` ${s[1]}` : ''}</span> : null;
}

export function Person({ pump, id, pid, p, self, world, zone, view, busy, act, iname, sname, limit, rename, targets = [], people }) {
  const [fit, setFit] = useState(null); // { instId, charId }
  const [counts, setCounts] = useState({}); // manual pump inst → squeezes
  const mod = Number(p.burstMod) || 0;
  const over = p.capacity > 100 + mod;
  const cap = (zone.burst?.capPercent ?? 130) + mod;
  const dead = p.status === 'dead';
  const running = new Set(view.running);
  const children = (eid) => p.equipped.filter(e => e.on?.item === eid);
  const row = (e, depth) => {
    const it = world.items.find(i => i.id === e.itemId);
    const on = running.has(e.id);
    return (
      <React.Fragment key={e.id}>
        <div className="zp-row" style={{ paddingLeft: depth * 14 }}>
          <span>{depth ? '└ ' : ''}<button type="button" className="zp-name" title="Rename" onClick={() => rename(e)}>{iname(e)}</button>{on ? ' ⚡' : ''}
            {e.fixedIn && <span className="zp-muted" title="Hosed from where it stands; pulls free if they leave the room"> · hose</span>}
            {it?.pumpKind === 'manual' && <span className="zp-muted"> · {e.heldBy ? (e.heldBy === pid ? 'in your hand' : `held by ${people[e.heldBy]?.name || '?'}`) : 'nobody holding'}</span>}</span>
          {it?.medium === 'liquid' && !dead && <select className="zp-hand" value={e.fluid || 'water'} disabled={busy} title="What it pumps" onChange={(ev) => act({ type: 'fluid', charId: id, instId: e.id, fluid: ev.target.value })}>{PUMP_FLUID_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}
          {it?.pump && it.pumpKind !== 'manual' && !dead && <button type="button" className={`btn btn-sm ${on ? 'btn-danger' : 'btn-primary'}`} title="Doesn't use a turn" disabled={busy && !on} onClick={() => pump(id, e.id, !on)}>{on ? 'Stop' : 'Start'}</button>}
          {it?.pump && it.pumpKind === 'manual' && !dead && (<>
            <input className="zp-n" type="number" min="1" max="50" value={counts[e.id] ?? ((it.ccPerUse || 40) >= 100 ? 2 : 5)} onChange={(ev) => setCounts({ ...counts, [e.id]: Number(ev.target.value) || 1 })} title={`${it.ccPerUse}cc each`} />
            {e.heldBy && e.heldBy !== pid && people[e.heldBy] && (
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} title={`${people[e.heldBy].name} works it`}
                onClick={() => act({ type: 'manual', charId: id, instId: e.id, by: e.heldBy, count: counts[e.id] ?? ((it.ccPerUse || 40) >= 100 ? 2 : 5) })}>{people[e.heldBy].name} pumps</button>
            )}
            <button type="button" className={`btn btn-sm ${e.heldBy && e.heldBy !== pid ? 'btn-secondary' : 'btn-primary'}`} disabled={busy} title={`You work it (${it.ccPerUse}cc each)${e.heldBy && e.heldBy !== pid ? ' — takes it from them' : ''}`}
              onClick={() => act({ type: 'manual', charId: id, instId: e.id, count: counts[e.id] ?? ((it.ccPerUse || 40) >= 100 ? 2 : 5) })}>{e.heldBy && e.heldBy !== pid ? 'Take & pump' : 'Pump'}</button>
            <select className="zp-hand" value="" disabled={busy} title="Hand it to someone (it stays connected)" onChange={(ev) => ev.target.value && act({ type: 'handOver', charId: id, instId: e.id, to: ev.target.value === '_none' ? '' : ev.target.value })}>
              <option value="">Hand to…</option>
              {targets.filter(t => t !== e.heldBy && people[t] && people[t].status !== 'dead').map(t => <option key={t} value={t}>{t === pid ? 'you' : people[t].name}</option>)}
              {e.heldBy && <option value="_none">let go</option>}
            </select>
          </>)}
          {!dead && <button type="button" className="zp-x2" disabled={busy} title="Remove (to your inventory)" onClick={() => act({ type: 'unequip', charId: id, instId: e.id })}>×</button>}
        </div>
        {children(e.id).map(c => row(c, depth + 1))}
      </React.Fragment>
    );
  };
  const roots = world.slots.flatMap(s => p.equipped.filter(e => e.on?.slot === s.id).map(e => ({ s, e })));
  const room = zone.rooms.find(r => r.id === p.roomId);
  const fitTargets = fit ? validTargets(world, people[fit.charId]?.equipped || [], p.inventory.find(x => x.id === fit.instId)?.itemId) : [];

  return (
    <section className={`zp-person ${self ? 'self' : ''} ${dead ? 'dead' : ''}`}>
      <div className="zp-row">
        {p.avatar ? <img className="zp-av" src={img(p.avatar)} alt="" /> : null}
        <span style={{ flex: 1 }}><b>{p.name}</b> <Sex g={p.gender} word />{self ? ' (you)' : ''}<br /><span className="zp-muted">{[self || dead ? '' : p.poseText, p.emotion, p.engaged && !self ? 'with you' : ''].filter(Boolean).join(' · ')}</span></span>
        {!dead && <button type="button" className="btn btn-sm btn-secondary" disabled={busy} title={p.muted ? 'Let them speak again' : 'Stop them speaking'} onClick={() => act({ type: 'mute', charId: id, on: !p.muted })}>{p.muted ? '🔇 Unmute' : 'Mute'}</button>}
        {!self && !dead && <button type="button" className={`btn btn-sm ${p.squeezing ? 'btn-danger' : 'btn-secondary'}`} disabled={busy} onClick={() => act({ type: 'squeeze', charId: id, on: !p.squeezing })}>{p.squeezing ? 'Stop squeezing' : 'Squeeze'}</button>}
      </div>
      <div className="zp-bar" title={`${p.capacity}% — bursts at ${cap}%, or above ${100 + mod}% with ${limit} points`}>
        <div className={`zp-fill ${over ? 'over' : ''}`} style={{ width: `${Math.min(100, (p.capacity / cap) * 100)}%` }} />
        <span>{Math.round(p.capacity)}% · {(p.cc || 0).toLocaleString('en-US')}cc{over ? ` · ${p.points}/${limit} pts` : p.points ? ` · ${p.points} pts (from 100%)` : ''}</span>
      </div>
      {!dead && (p.pain?.n > 0 || p.inside) && <div className="zp-muted">{p.pain?.n > 0 ? `Pain ${p.pain.n}/10, ${p.pain.label}` : ''}{p.pain?.n > 0 && p.inside ? ' · ' : ''}{p.inside ? `filled with ${p.inside}` : ''}</div>}
      {p.activity && !dead && <div className="zp-muted zp-doing">Doing: {p.activity}</div>}
      {dead && <div className="zp-err">💥 Burst</div>}
      <div className="zp-row">
        <span className="zp-muted">State</span>
        <select value={p.status} disabled={busy} title="Set their state by hand" onChange={(e) => {
          if (e.target.value === 'dead' && !window.confirm(`Mark ${p.name} as dead?`)) return;
          act({ type: 'setState', charId: id, status: e.target.value });
        }}>
          {world.states.filter(s => !s.owner).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          {world.states.some(s => s.owner === id) && <optgroup label="Their own">{world.states.filter(s => s.owner === id).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
        </select>
      </div>
      {p.kind === 'char' && !dead && <div className="zp-row">
        <span className="zp-muted">Attitude to you</span>
        <select value={p.attitude || ''} disabled={busy} title="Shifts by itself as the story goes; set it by hand here" onChange={(e) => act({ type: 'setAttitude', charId: id, value: e.target.value })}>
          <option value="">not set</option>
          {ATTITUDES.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>}
      {p.signs?.length > 0 && <div className="zp-signs">{p.signs.join(' · ')}</div>}
      <h4 className="zp-eqh">Equipment</h4>
      <div className="zp-eq" tabIndex={0} role="group" aria-label="Equipment by location">
        <div className="zp-loc"><span>Clothes</span><div>{p.card?.wear || <i>not mentioned yet</i>}</div></div>
        <div className={`zp-loc ${p.restraint ? 'on' : ''}`}><span>Restraint</span><div>{p.restraint ? <>{p.restraint} {!dead && <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => act(self ? { type: 'struggle' } : { type: 'free', charId: id })}>{self ? 'Struggle' : 'Free'}</button>}</> : <i>none</i>}</div></div>
        {world.slots.map(s => { const on = roots.filter(r => r.s.id === s.id); return (
          <div key={s.id} className={`zp-loc ${on.length ? 'on' : ''}`}><span>{s.name}</span><div>{on.length ? on.map(({ e }) => <React.Fragment key={e.id}>{row(e, 0)}</React.Fragment>) : <i>empty</i>}</div></div>); })}
      </div>

      {self && !dead && (
        <>
          {!p.restraint && <div className="zp-row">
            <select value={p.pose} disabled={busy} onChange={(e) => act({ type: 'pose', pose: e.target.value, on: p.poseOn })}>
              {world.poses.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <select value={p.poseOn || ''} disabled={busy} onChange={(e) => act({ type: 'pose', pose: p.pose, on: e.target.value })}>
              <option value="">on the floor</option>
              {(room?.furniture || []).map(f => <option key={f.id} value={f.id}>on the {f.name}</option>)}
            </select>
          </div>}
          <div className="zp-slot">Inventory</div>
          {!p.inventory.length && <p className="zp-muted">Empty.</p>}
          {p.inventory.map(inst => (
            <div key={inst.id}>
              <div className="zp-row">
                <button type="button" className="zp-name" title="Rename" onClick={() => rename(inst)}>{iname(inst)}</button>
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => setFit(fit?.instId === inst.id ? null : { instId: inst.id, charId: id })}>Fit…</button>
                <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => act({ type: 'drop', instId: inst.id })}>Drop</button>
              </div>
              {fit?.instId === inst.id && (
                <div className="zp-fit">
                  <select value={fit.charId} onChange={(e) => setFit({ ...fit, charId: e.target.value })}>
                    {targets.map(t => <option key={t} value={t}>{t === id ? 'Yourself' : people[t]?.name}</option>)}
                  </select>
                  {!fitTargets.length && <span className="zp-muted">no free spot</span>}
                  {fitTargets.map((t, i) => (
                    <button key={i} type="button" className="btn btn-sm btn-secondary" disabled={busy}
                      onClick={() => { act({ type: 'equip', charId: fit.charId, instId: inst.id, on: t }); setFit(null); }}>
                      {t.slot ? sname(t.slot) : `on ${(people[fit.charId]?.equipped || []).length ? iname(people[fit.charId].equipped.find(e => e.id === t.item)) : ''}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

// Something lying in the room: carry it off, or — for room-bound things (tanks, wall taps) — hose it
// to someone here.
export function GroundItem({ g, world, people, here, pid, busy, act, iname, sname, rename }) {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState(pid);
  const stationary = world.items.find(i => i.id === g.itemId)?.stationary;
  const spots = open ? validTargets(world, people[who]?.equipped || [], g.itemId) : [];
  return (
    <div>
      <div className="zp-row">
        <button type="button" className="zp-name" title="Rename" onClick={() => rename(g)}>{iname(g)}</button>
        <span style={{ flex: 1 }} />
        {stationary
          ? <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => setOpen(!open)}>Connect…</button>
          : <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => act({ type: 'pickup', instId: g.id })}>Pick up</button>}
      </div>
      {open && (
        <div className="zp-fit">
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            {here.map(t => <option key={t} value={t}>{t === pid ? 'Yourself' : people[t]?.name}</option>)}
          </select>
          {!spots.length && <span className="zp-muted">nowhere to connect it (fit a nozzle first)</span>}
          {spots.map((t, i) => (
            <button key={i} type="button" className="btn btn-sm btn-secondary" disabled={busy}
              onClick={() => { act({ type: 'connect', charId: who, instId: g.id, on: t }); setOpen(false); }}>
              {t.slot ? sname(t.slot) : `to ${iname((people[who]?.equipped || []).find(e => e.id === t.item))}`}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// The playthrough's long-term memory: open promises first (settle with ✔), then memories for this
// room or a chosen person. Read-only apart from settling / forgetting.
const KIND_ICON = { promise: '🤝', scene: '📖', fact: '💡', event: '⚡', moment: '💬' };
const memKind = (e) => (e.kind === 'promise' && !e.open ? 'fact' : e.kind);
// Everything about one person, over the page: who they are, their gear and controls, and what they remember.
export function PersonOverlay({ base, turn, rooms, onClose, onTalk, onForce, ...props }) {
  const { id, p, self, people, busy } = props;
  const [entries, setEntries] = useState(null);
  const [lines, setLines] = useState(false);
  const box = useRef(null);
  const took = (r) => setEntries(r?.entries || []);
  useEffect(() => { apiFetch(`${base}/memory`).then(took).catch(() => setEntries([])); }, [base, turn]);
  useEffect(() => { box.current?.focus(); }, [id]);
  useEffect(() => { const on = (e) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on); }, [onClose]);
  const mine = (entries || []).filter(e => e.who?.includes(id));
  const groups = [
    ['Open promises and bets', mine.filter(e => memKind(e) === 'promise')],
    ['Remembers', mine.filter(e => ['fact', 'event'].includes(memKind(e)))],
    ['Past scenes', mine.filter(e => e.kind === 'scene')],
    ['Known to everyone', (entries || []).filter(e => e.scope === 'zone' && !e.who?.includes(id) && e.kind !== 'moment')],
    ...(lines ? [['Word for word', mine.filter(e => e.kind === 'moment')]] : []),
  ].filter(([, list]) => list.length);
  const room = (rid) => rooms.find(r => r.id === rid)?.name;
  const alive = p.status !== 'dead';
  return (
    <div className="mud-over" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mud-card" role="dialog" aria-modal="true" aria-label={p.name} tabIndex={-1} ref={box}>
        <div className="mud-card-top">
          <h2>{p.name}</h2>
          {!self && alive && p.kind === 'char' && <>
            <button type="button" className="mud-b" onClick={onTalk}>Talk to</button>
            <button type="button" className="mud-b" disabled={busy} title="Make them respond now" onClick={onForce}>Force response</button>
          </>}
          <button type="button" className="mud-ib" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </div>
        <div className="mud-card-cols">
          <div>
            <Person {...props} />
            {p.about && <><h3>About</h3><p className="mud-about">{p.about}</p></>}
          </div>
          <div>
            <h3>{self ? 'What you remember' : `What ${p.name} remembers`}</h3>
            {entries === null && <p className="zp-muted">Loading…</p>}
            {entries && !groups.length && <p className="zp-muted">Nothing yet. Promises, secrets and finished scenes show up here.</p>}
            {groups.map(([title, list]) => (
              <section key={title}>
                <h4>{title}</h4>
                {list.slice(-40).reverse().map(e => (
                  <div key={e.id} className="zp-mem">
                    <span className="zp-mem-t">{e.text}<span className="zp-muted"> · turn {e.turn}{room(e.roomId) ? ` · ${room(e.roomId)}` : ''}{e.who?.length > 1 ? ` · with ${e.who.filter(w => w !== id).map(w => people[w]?.name).filter(Boolean).join(', ')}` : ''}</span></span>
                    {memKind(e) === 'promise' && <button type="button" className="zp-x2" style={{ color: '#81c784' }} title="Settled: stop reminding the AI" aria-label="Mark settled" onClick={() => apiFetch(`${base}/memory/${e.id}/resolve`, { method: 'POST' }).then(took).catch(() => {})}>✔</button>}
                    <button type="button" className="zp-x2" title="Forget this (for everyone who shares it)" aria-label="Forget this" onClick={() => apiFetch(`${base}/memory/${e.id}`, { method: 'DELETE' }).then(took).catch(() => {})}>×</button>
                  </div>
                ))}
              </section>
            ))}
            {entries && <label className="zp-muted mud-card-lines"><input type="checkbox" checked={lines} onChange={(e) => setLines(e.target.checked)} /> Also show what was said, word for word</label>}
          </div>
        </div>
      </div>
    </div>
  );
}

export function MemoryPanel({ base, people, roomId, roomName, rooms, turn, chronicle, zoneName, book }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('room');
  const [moments, setMoments] = useState(false);
  const load = useCallback(() => apiFetch(`${base}/memory`).then(setData).catch(() => {}), [base]);
  useEffect(() => { if (open) load(); }, [open, load, turn]);
  const entries = data?.entries || [];
  const promises = entries.filter(e => e.kind === 'promise' && e.open);
  const rname = (id) => rooms.find(r => r.id === id)?.name || '';
  const shown = entries.filter(e => !(e.kind === 'promise' && e.open) && (moments || e.kind !== 'moment')
    && (filter === 'all' || (filter === 'room' ? e.roomId === roomId : filter === 'zone' ? e.scope === 'zone' : e.who.includes(filter)))).slice(-60).reverse();
  const row = (e, settle) => (
    <div key={e.id} className="zp-mem">
      <span className="zp-mem-ic" title={e.kind}>{KIND_ICON[e.kind] || '•'}</span>
      <button type="button" className={`zp-x2 zp-scope ${e.scope === 'zone' ? 'on' : ''}`} title={e.scope === 'zone' ? 'Zone-wide — recalled in every room (click: this room only)' : 'This room / these people only (click: make it zone-wide)'}
        onClick={() => apiFetch(`${base}/memory/${e.id}/scope`, { method: 'POST', body: JSON.stringify({ scope: e.scope === 'zone' ? 'room' : 'zone' }) }).then(setData)}>🌐</button>
      <span className="zp-mem-t">{e.chapter ? <b>Ch. {e.chapter}{e.title ? ` — ${e.title}` : ''}: </b> : null}{e.text}<span className="zp-muted"> · turn {e.turn}{e.roomId ? ` · ${rname(e.roomId)}` : ''}{e.who?.length ? ` · ${e.who.map(w => people[w]?.name).filter(Boolean).join(', ')}` : ''}{e.resolvedTurn != null && e.kind === 'promise' ? ` · settled turn ${e.resolvedTurn}` : ''}</span></span>
      {settle && <button type="button" className="zp-x2" style={{ color: '#81c784' }} title="Settled — stop reminding the AI" onClick={() => apiFetch(`${base}/memory/${e.id}/resolve`, { method: 'POST' }).then(setData)}>✔</button>}
      <button type="button" className="zp-x2" title="Forget this" onClick={() => apiFetch(`${base}/memory/${e.id}`, { method: 'DELETE' }).then(setData)}>×</button>
    </div>
  );
  return (
    <section className="zp-memwrap">
      <button type="button" className="btn btn-sm btn-secondary" style={{ width: '100%' }} onClick={() => setOpen(!open)}>
        📖 Memory{data ? ` (${entries.length})` : ''} {open ? '▴' : '▾'}
      </button>
      {open && data && (
        <>
          {chronicle && <><h4 style={{ marginTop: 8 }}>{zoneName} — the series</h4><p className="zp-chron">{chronicle}</p></>}
          {book?.text && <><h4 style={{ marginTop: 8 }}>{roomName} — {book.chapters} chapter{book.chapters === 1 ? '' : 's'}</h4><p className="zp-chron zp-book">{book.text}</p></>}
          {promises.length > 0 && <><h4 style={{ marginTop: 8 }}>Open promises &amp; bets</h4>{promises.map(e => row(e, true))}</>}
          <div className="zp-row" style={{ marginTop: 8 }}>
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="room">In {roomName}</option>
              <option value="zone">Zone-wide</option>
              <option value="all">Everything</option>
              {Object.entries(people).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
            </select>
            <label className="zp-muted" style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={moments} onChange={(e) => setMoments(e.target.checked)} style={{ width: 'auto' }} /> lines</label>
          </div>
          {!shown.length && <p className="zp-muted">Nothing yet.</p>}
          {shown.map(e => row(e, false))}
        </>
      )}
    </section>
  );
}
