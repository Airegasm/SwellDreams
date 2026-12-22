import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { apiFetch } from '../utils/api';
import { API_BASE } from '../config';
import { formatMessageContent } from '../utils/messageFormatter';
import { validTargets } from '../components/campaigns/zoneRules';
import './Chat.css';
import './ZonePlay.css';

// Zone play: the engine owns all state; every button is an engine action. The speech box only says
// things ("quoted", optional ✨ rewrite in your persona's voice). Outside a scene, small actions go
// to the zone log; inside a scene the AI narrates and suggests 2–4 next moves (checked by the engine).
const img = (src) => (src && src.startsWith('/') ? `${API_BASE}${src}` : src);

export default function ZonePlay() {
  const { zoneId, saveId } = useParams();
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false); // phones: room/people/gear panel slides in from the right
  const [err, setErr] = useState('');
  const [speech, setSpeech] = useState('');
  const [enhance, setEnhance] = useState(() => localStorage.getItem('zoneEnhance') === '1');
  const [draft, setDraft] = useState(null); // enhanced line awaiting approval
  const feedRef = useRef(null);
  const base = `${API_BASE}/api/zones/${zoneId}/play/${saveId}`;

  const act = useCallback(async (body) => {
    setBusy(true); setErr('');
    try { setD(await apiFetch(`${base}/act`, { method: 'POST', body: JSON.stringify(body), timeout: 300000 })); }
    catch (e) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  }, [base]);

  useEffect(() => {
    apiFetch(base).then(x => { setD(x); if (!x.save.introShown) act({ type: 'intro' }); }).catch(e => setErr(e?.message || 'Could not load'));
  }, [base, act]);
  // Full-screen like the chat: hide the app's floating menu + version badge while playing.
  useEffect(() => { document.body.classList.add('zp-open'); return () => document.body.classList.remove('zp-open'); }, []);
  // Stick to the newest message (scroll the message list itself, like the chat window).
  useEffect(() => { const el = feedRef.current; if (el) el.scrollTop = el.scrollHeight; }, [d?.save?.log?.length, d?.save?.interaction?.messages?.length, d?.view?.choice, busy, err]);
  // While a pump is filling someone in real time, refresh every second.
  const live = !!d?.view?.live;
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(() => { if (!document.hidden) apiFetch(base).then(x => setD(prev => (prev && x ? x : prev))).catch(() => {}); }, 1000);
    return () => clearInterval(t);
  }, [live, base]);
  // Keep the server's "someone is watching" heartbeat alive while pumps run on a hidden tab too.
  useEffect(() => {
    const t = setInterval(() => { apiFetch(base).catch(() => {}); }, 15000);
    return () => clearInterval(t);
  }, [base]);

  if (!d) return <div className="zp"><div className="zp-head"><button className="zp-x" onClick={() => navigate(-1)}>×</button></div><p className="zp-muted" style={{ padding: 20 }}>{err || 'Loading…'}</p></div>;

  const { zone, world, save, view } = d;
  const pid = save.activePersonaId;
  const people = view.people;
  const me = people[pid];
  const ia = save.interaction;
  const name = (id) => people[id]?.name || '?';
  // Item label: pass a placed item (uses its own name if it has one) or a World item id.
  const iname = (x) => (x && typeof x === 'object' ? (x.name || world.items.find(i => i.id === x.itemId)?.name || 'item') : world.items.find(i => i.id === x)?.name || 'item');
  const rename = (inst) => { const n = window.prompt(`Name this ${world.items.find(i => i.id === inst.itemId)?.name || 'item'} (blank = default)`, inst.name || ''); if (n !== null) act({ type: 'rename', instId: inst.id, name: n }); };
  const sname = (id) => world.slots.find(s => s.id === id)?.name || id;
  const here = Object.keys(people).filter(id => id !== pid && people[id].roomId === view.room.id);
  const limit = zone.burst?.points ?? 5;

  const sendSpeech = async () => {
    const text = speech.trim();
    if (!text || busy) return;
    if (enhance && !draft) {
      setBusy(true);
      try { const r = await apiFetch(`${base}/enhance`, { method: 'POST', body: JSON.stringify({ text }), timeout: 120000 }); setDraft(r.text || text); }
      catch (e) { setErr(e?.message || String(e)); }
      finally { setBusy(false); }
      return;
    }
    const line = draft ?? text;
    setDraft(null); setSpeech('');
    await act({ type: 'say', text: line });
  };

  const names = Object.values(people).map(p => p.name);
  const fmt = (t) => formatMessageContent(t, me?.name, null, names);

  // Chat-window look: narration and your lines are chat bubbles, engine notes are small centered
  // system bubbles, speech goes through the chat's input bar, choices sit just above it.
  const NARR = { intro: 'Story', room: view.room.name, scene: 'Scene', rule: 'Story' };
  const bubble = (key, cls, sender, body) => (
    <div key={key} className={`message ${cls}`}>
      {sender && <div className="message-header"><span className="message-sender">{sender}</span></div>}
      <div className="message-content">{body}</div>
    </div>
  );
  const sysNote = (key, text, label, extra = '') => (
    <div key={key} className={`message message-system zp-sys ${extra}`}>
      {label && <div className="message-system-label">{label}</div>}
      <div className="message-content"><p>{text}</p></div>
    </div>
  );
  const ixs = view.interactions || [];
  const chips = view.choice
    ? view.choice.options.map((label, i) => ({ key: `c${i}`, label, cls: 'do', on: () => act({ type: 'ruleChoice', index: i }) }))
    : ia
      ? (ia.options || []).map((o, i) => ({ key: `o${i}`, label: o.label, cls: o.say ? 'say' : 'do', on: () => act({ type: 'choose', index: i }) }))
      : [
        ...ixs.map(x => ({ key: x.id, label: x.short || x.name, title: x.name, cls: 'do', on: () => act({ type: 'start', ixId: x.id }) })),
        ...view.groups.map((g, i) => ({ key: `g${i}`, label: `Talk to ${g.members.map(name).join(' & ')}`, cls: '', on: () => act({ type: 'start', members: g.members }) })),
      ];
  const canSay = !!ia && !view.choice && !me?.muted;
  const placeholder = view.choice ? 'Pick one of the choices above…'
    : !ia ? 'Pick an interaction above to start talking…'
      : me?.muted ? `${me.name} is muted` : `Say something as ${me?.name || 'you'}…`;

  return (
    <div className={`zp ${drawer ? 'zp-drawer-open' : ''}`}>
      <div className="chat-main zp-main">
        <div className="zp-head">
          <button className="zp-x" onClick={() => navigate(-1)} title="Back">‹</button>
          <h2>{zone.name} <span className="zp-muted">· {view.room.name} · turn {save.turn}</span></h2>
          {view.personas.length > 1 && (
            <select value={pid || ''} disabled={busy || !!ia} onChange={(e) => act({ type: 'switchPersona', charId: e.target.value })} title="Play as">
              {view.personas.map(id => <option key={id} value={id}>Play as {name(id)}</option>)}
            </select>
          )}
          <button type="button" className="zp-roombtn" onClick={() => setDrawer(v => !v)} title="Room, people & gear">☰</button>
        </div>

        <div className="chat-messages zp-messages" ref={feedRef}>
          {(ia ? save.log.slice(-6) : save.log.slice(-80)).map((l, i) => (
            NARR[l.kind]
              ? bubble(`l${i}`, `message-character zp-narr k-${l.kind}`, NARR[l.kind], fmt(l.text))
              : sysNote(`l${i}`, l.text, null, `k-${l.kind}`)
          ))}
          {ia && sysNote('sh', `Scene with ${ia.members.map(name).join(' & ')}`, null, 'zp-scenehead')}
          {ia && ia.messages.map((m, i) => (
            m.kind === 'speech'
              ? bubble(`m${i}`, 'message-player', `${m.who} (You)`, <>“{m.text}”</>)
              : m.kind === 'action'
                ? sysNote(`m${i}`, m.text, null, 'k-action')
                : bubble(`m${i}`, 'message-character', ia.members.map(name).join(' & '), fmt(m.text))
          ))}
          {view.choice?.prompt && bubble('cq', 'message-character zp-narr k-rule', 'Choose', fmt(view.choice.prompt))}
          {!ia && !view.choice && (ixs.length > 0 || view.groups.length > 0) && (
            <div className="message message-system zp-ixcard">
              {ixs.length > 0 && <div className="message-system-label">Interactions</div>}
              {ixs.map(x => (
                <div key={x.id} className="zp-ix">
                  <b>{x.name}</b> <span className="zp-muted">— {x.members.map(name).join(', ')}{x.times ? ` · done ${x.times}×` : ''}</span>
                  {x.description && <div className="zp-ixdesc">{fmt(x.description)}</div>}
                </div>
              ))}
              {view.groups.length > 0 && <div className="message-system-label">{ixs.length ? 'Also here' : 'Here'}</div>}
              {view.groups.map((g, i) => (
                <div key={i} className="zp-ix"><b>{g.members.map(name).join(' and ')}</b> {g.members.length > 1 ? 'are' : 'is'} {g.activity || 'here'}</div>
              ))}
            </div>
          )}
          {!ia && !view.choice && !ixs.length && !view.groups.length && sysNote('none', 'Nobody to interact with here — move, pick things up or fit gear (☰).')}
          {busy && <div className="message message-character zp-typing"><div className="message-content"><span className="typing-dots"><span /><span /><span /></span></div></div>}
          {err && <div className="message message-system zp-errmsg" onClick={() => setErr('')}><div className="message-content"><p>{err}</p></div></div>}
        </div>

        <form className="chat-input-form zp-input" onSubmit={(e) => { e.preventDefault(); sendSpeech(); }}>
          {chips.length > 0 && (
            <div className="zp-options">
              {chips.map(c => <button key={c.key} type="button" className={`zp-opt ${c.cls}`} title={c.title} disabled={busy || !me} onClick={c.on}>{c.label}</button>)}
            </div>
          )}
          {ia && !view.choice && (
            <div className="zp-ixbar">
              {view.sceneIx ? <span><b>{view.sceneIx.name}</b></span> : <span />}
              <span className="zp-btns">
                {view.sceneIx && <button type="button" className="btn btn-sm btn-secondary" disabled={busy} title="Count this interaction as completed now" onClick={() => act({ type: 'completeIx' })}>✔ Mark done</button>}
                <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => act({ type: 'end' })}>End scene</button>
              </span>
            </div>
          )}
          {draft !== null ? (
            <div className="chat-input-row zp-draftrow">
              <span className="zp-draft">“{draft}”</span>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={sendSpeech}>Say it</button>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setDraft(null)}>Edit</button>
            </div>
          ) : (
            <div className="chat-input-row">
              <textarea className="chat-input-textarea zp-textarea" rows={2} value={speech} maxLength={600}
                onChange={(e) => setSpeech(e.target.value)} placeholder={placeholder} disabled={busy || !canSay}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendSpeech(); } }} />
              <div className="zp-stack">
                <label className={`action-btn zp-enh ${enhance ? 'on' : ''}`} title="Rewrite the line in your persona's voice first (you approve it)">
                  <input type="checkbox" checked={enhance} onChange={(e) => { setEnhance(e.target.checked); localStorage.setItem('zoneEnhance', e.target.checked ? '1' : '0'); }} />✨
                </label>
                {ia || view.choice
                  ? <button type="submit" className="action-btn send-persona-btn" disabled={busy || !canSay || !speech.trim()} title="Say it">↖</button>
                  : <button type="button" className="action-btn" disabled={busy} title="Wait a turn" onClick={() => act({ type: 'wait' })}>⏳</button>}
              </div>
            </div>
          )}
        </form>
      </div>

      {drawer && <div className="zp-overlay" onClick={() => setDrawer(false)} />}
      <div className="zp-side">
        <div className="zp-sidehead">
          <h3>{view.room.name}</h3>
          <button type="button" className="zp-x zp-sideclose" onClick={() => setDrawer(false)} title="Close">×</button>
        </div>
        <section>
          {view.room.subScenario && <p className="zp-muted zp-clip">{view.room.subScenario}</p>}
          <div className="zp-btns">
            {view.room.exits.map(x => <button key={x.id} type="button" className="btn btn-sm btn-secondary" disabled={busy || !!ia} onClick={() => { act({ type: 'move', exitId: x.id }); setDrawer(false); }}>→ {x.label}</button>)}
          </div>
        </section>

        {!ia && (here.length > 0 || view.idle.length > 0 || view.burst.length > 0) && (
          <section>
            <h4>Here</h4>
            {here.filter(id => people[id].kind === 'char').map(id => <div key={id} className="zp-muted">{name(id)} — {people[id].statusName?.toLowerCase()}, {people[id].poseText}</div>)}
            {view.idle.map(id => <div key={id} className="zp-muted">{name(id)} (persona) is here.</div>)}
            {view.burst.map(id => <div key={id} className="zp-muted">💥 {name(id)} — burst.</div>)}
          </section>
        )}

        {view.ground.length > 0 && (
          <section>
            <h4>On the ground</h4>
            {view.ground.map(g => (
              <GroundItem key={g.id} g={g} world={world} people={people} here={[pid, ...here.filter(id => people[id].status !== 'dead')]} pid={pid}
                busy={busy || !me} act={act} iname={iname} sname={sname} rename={rename} />
            ))}
          </section>
        )}

        {me && <Person id={pid} pid={pid} p={me} self world={world} zone={zone} view={view} busy={busy} act={act} iname={iname} sname={sname} limit={limit} rename={rename}
          targets={[pid, ...here.filter(id => people[id].status !== 'dead')]} people={people} />}
        {here.filter(id => people[id].kind === 'char').map(id => (
          <Person key={id} id={id} pid={pid} p={people[id]} world={world} zone={zone} view={view} busy={busy} act={act} iname={iname} sname={sname} limit={limit} rename={rename}
            targets={[pid, ...here.filter(x => people[x].status !== 'dead')]} people={people} />
        ))}
        {!me && <p className="zp-err">This zone has no persona to play. Add one in the zone editor.</p>}
        <MemoryPanel base={base} people={people} roomId={view.room.id} roomName={view.room.name} rooms={zone.rooms} turn={save.turn} chronicle={save.chronicle?.text} zoneName={zone.name} book={save.books?.[view.room.id]} />
      </div>
    </div>
  );
}

// A person's card: fullness, burst risk, state/pose, equipment (pumps, remove), and — for you —
// your inventory with drop / fit-to-someone, plus pose controls.
function Person({ id, pid, p, self, world, zone, view, busy, act, iname, sname, limit, rename, targets = [], people }) {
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
          {it?.pump && it.pumpKind !== 'manual' && !dead && <button type="button" className={`btn btn-sm ${on ? 'btn-danger' : 'btn-primary'}`} disabled={busy} onClick={() => act({ type: 'pump', charId: id, instId: e.id, on: !on })}>{on ? 'Stop' : 'Start'}</button>}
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
        {p.avatar ? <img className="zp-av" src={img(p.avatar)} alt="" /> : <span className="zp-av" />}
        <span style={{ flex: 1 }}><b>{p.name}</b>{self ? ' (you)' : ''}<br /><span className="zp-muted">{p.statusName || p.status}, {p.poseText}{p.engaged ? ', in a scene' : ''}{p.muted ? ', muted' : ''}{p.emotion ? `, ${p.emotion}` : ''}{p.outfit ? ` · ${p.outfit}` : ''}{p.restraint ? ` · ${p.restraint}` : ''}</span></span>
        {!dead && <button type="button" className="btn btn-sm btn-secondary" disabled={busy} title={p.muted ? 'Let them speak again' : 'Stop them speaking'} onClick={() => act({ type: 'mute', charId: id, on: !p.muted })}>{p.muted ? '🔇 Unmute' : 'Mute'}</button>}
        {!self && !dead && <button type="button" className={`btn btn-sm ${p.squeezing ? 'btn-danger' : 'btn-secondary'}`} disabled={busy} onClick={() => act({ type: 'squeeze', charId: id, on: !p.squeezing })}>{p.squeezing ? 'Stop squeezing' : 'Squeeze'}</button>}
      </div>
      <div className="zp-bar" title={`${p.capacity}% — bursts at ${cap}%, or above ${100 + mod}% with ${limit} points`}>
        <div className={`zp-fill ${over ? 'over' : ''}`} style={{ width: `${Math.min(100, (p.capacity / cap) * 100)}%` }} />
        <span>{Math.round(p.capacity)}%{over ? ` · ${p.points}/${limit} pts` : p.points ? ` · ${p.points} pts (from 100%)` : ''}</span>
      </div>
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
      {p.signs?.length > 0 && <div className="zp-signs">{p.signs.join(' · ')}</div>}
      {roots.length > 0 && <div className="zp-eq">{roots.map(({ s, e }) => (<div key={e.id}><div className="zp-slot">{s.name}</div>{row(e, 0)}</div>))}</div>}

      {self && !dead && (
        <>
          <div className="zp-row">
            <select value={p.pose} disabled={busy} onChange={(e) => act({ type: 'pose', pose: e.target.value, on: p.poseOn })}>
              {world.poses.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <select value={p.poseOn || ''} disabled={busy} onChange={(e) => act({ type: 'pose', pose: p.pose, on: e.target.value })}>
              <option value="">on the floor</option>
              {(room?.furniture || []).map(f => <option key={f.id} value={f.id}>on the {f.name}</option>)}
            </select>
          </div>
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
function GroundItem({ g, world, people, here, pid, busy, act, iname, sname, rename }) {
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
function MemoryPanel({ base, people, roomId, roomName, rooms, turn, chronicle, zoneName, book }) {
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
