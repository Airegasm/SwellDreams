import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { apiFetch } from '../utils/api';
import { API_BASE } from '../config';
import PromptInspector from '../components/chat/PromptInspector';
import { GroundItem, MemoryPanel, PersonOverlay, Sex, ZoneMap } from '../components/campaigns/ZonePanels';
import './ZonePlay.css';

// Campaign play, MUD style: one continuous log, one text box that is always open. What you type is
// roleplay unless the engine recognises it as a command ("go lab", "take cup"); every command also has
// something to click. The engine owns all state, the AI narrates.
const TALK = new Set(['speech', 'narration']);
const hue = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const nameColor = (n) => `hsl(${hue(n)} 70% 72%)`;
// Phones, upright or sideways. Same query as in ZonePlay.css.
const PHONE = '(max-width: 800px), (max-height: 500px)';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Log text: "speech" and *actions* are styled, known names are coloured and (when here) clickable.
// heads: { cards, to } puts a name line above each person's part, with how they were at that moment.
function NameLine({ name, card, to, onPick }) {
  return (
    <div className="mud-name">
      {onPick ? <button type="button" className="mud-link mud-who" style={{ color: nameColor(name) }} onClick={(e) => { e.stopPropagation(); onPick(e); }}>{name}</button>
        : <span className="mud-who" style={{ color: nameColor(name) }}>{name}</span>}
      {to && <small> to {to}</small>}
      {card && [card.full, card.wear, card.doing].filter(Boolean).map((x, i) => <small key={i}> ({x})</small>)}
    </div>
  );
}

// Gear that is really fitted (at the time of that message) becomes a clickable, coloured word.
const GEAR_WORD = /\b(nozzle|catheter|bulb|tank|hose|corset|gag|blindfold|collar|clamps|plug|cylinder|wand|cuffs)$/i;
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function withGear(links, gear) {
  if (!gear?.length) return links;
  const out = { ...links };
  const add = (word, g) => { for (const k of [word, word.toLowerCase(), cap1(word.toLowerCase())]) if (!out[k] || out[k].type === 'item') out[k] = { type: 'gear', id: g.id, name: g.name, who: gear.filter(x => x.name === g.name).map(x => x.who), here: true }; };
  for (const g of gear) { add(g.name, g); const w = g.name.match(GEAR_WORD); if (w) add(w[1], g); }
  return out;
}

function RichText({ text, links: base, onPick, heads, gear }) {
  const links = useMemo(() => withGear(base, gear), [base, gear]);
  const re = useMemo(() => {
    const names = Object.keys(links).sort((a, b) => b.length - a.length).map(esc);
    return names.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${names.join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null;
  }, [links]);
  const linkify = (s, k) => (!re ? s : s.split(re).map((part, i) => {
    const l = i % 2 ? links[part] : null;
    if (!l) return part;
    const style = l.type === 'person' ? { color: nameColor(l.name) } : undefined;
    return l.here
      ? <button key={`${k}-${i}`} type="button" className={`mud-link ${l.type}`} style={style} title={l.type === 'gear' ? 'Fitted. Click to see where' : undefined} onClick={(e) => { e.stopPropagation(); onPick(l, e); }}>{part}</button>
      : <span key={`${k}-${i}`} style={style}>{part}</span>;
  }));
  // <b>stress</b> → bold; a stray tag is just dropped.
  const rich = (s, k) => s.split(/(<b>[^<]*<\/b>)/i).map((x, i) => (i % 2
    ? <strong key={`${k}b${i}`}>{linkify(x.slice(3, -4), `${k}b${i}`)}</strong>
    : <React.Fragment key={`${k}b${i}`}>{linkify(x.replace(/<\/?(?:b|i|em|strong)>/gi, ''), `${k}t${i}`)}</React.Fragment>));
  // A line above each paragraph where somebody else starts talking: the first person named outside the quotes.
  let voice = null;
  const turns = String(text || '').split(/\n+/).filter(p => p.trim()).map((p, pi) => {
    const first = pi === 0 && heads;
    if (!re || (!first && !/["“]/.test(p))) return [p, false];
    const l = links[(p.replace(/"[^"]*"|“[^”]*”/g, ' ').match(re) || []).find(n => links[n]?.type === 'person' && !(heads && links[n].me))]
      || (first ? Object.values(links).find(x => x.type === 'person' && x.id === heads.to) : null);
    const change = !!l && l.id !== voice;
    if (l) voice = l.id;
    return [p, change && pi > 0, change && heads ? l : null];
  });
  return turns.map(([p, change, who], pi) => (
    <React.Fragment key={pi}>
    {who && <div className={change ? 'mud-turn' : undefined}><NameLine name={who.name} card={heads.cards?.[who.id]} onPick={who.here ? (e) => onPick(who, e) : null} /></div>}
    <p className={change && !who ? 'mud-turn' : undefined}>
      {p.split(/("[^"]*"|“[^”]*”|\*[^*\n]+\*)/).map((seg, i) => {
        if (!seg) return null;
        if (/^["“]/.test(seg)) return <span key={i} className="mud-say">{rich(seg.replace(/\*/g, ''), i)}</span>;
        if (/^\*.+\*$/.test(seg)) return <em key={i}>{rich(seg.slice(1, -1), i)}</em>;
        return <React.Fragment key={i}>{rich(seg.replace(/\*/g, ''), i)}</React.Fragment>;
      })}
    </p>
    </React.Fragment>
  ));
}

// An image shown by a zone rule, looked up by its Media Album tag.
function StoryImage({ tag, caption, onLoad }) {
  const [src, setSrc] = useState(undefined);
  useEffect(() => { let on = true; apiFetch(`${API_BASE}/api/media/lookup?type=image&tag=${encodeURIComponent(tag)}`).then(r => on && setSrc(r?.fileUrl || null)).catch(() => on && setSrc(null)); return () => { on = false; }; }, [tag]);
  if (src === null) return <p className="mud-dim">Image “{tag}” is not in the Media Album.</p>;
  return <figure className="mud-img">{src && <img src={/^https?:/.test(src) ? src : `${API_BASE}${src}`} alt={caption || tag} onLoad={onLoad} />}{caption && <figcaption>{caption}</figcaption>}</figure>;
}

export default function ZonePlay() {
  const { zoneId, saveId } = useParams();
  const navigate = useNavigate();
  const { api, sendWsMessage, personas } = useApp();
  const library = personas || [];
  const base = `${API_BASE}/api/zones/${zoneId}/play/${saveId}`;
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [to, setTo] = useState(''); // who you are talking to ('' = everyone here)
  const [tab, setTab] = useState('log'); // phones: log | room (opens under the story)
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  const [vp, setVp] = useState(null); // phones: the part of the screen the keyboard leaves free
  const [away, setAway] = useState(false); // scrolled up from the newest line
  const [sel, setSel] = useState(null); // person open in the overlay
  const [menu, setMenu] = useState(null); // clicked name: { link, x, y }
  const [toolsFor, setToolsFor] = useState(null); // phones: tapped line shows its tools
  const [editing, setEditing] = useState(null); // { id, text }
  const [inspect, setInspect] = useState(null);
  const [recap, setRecap] = useState(null); // recap popup: { text } (text null while it is being written)
  const [showAll, setShowAll] = useState(false);
  const [font, setFont] = useState(() => Number(localStorage.getItem('zoneFont')) || 16);
  const [cmds, setCmds] = useState(() => localStorage.getItem('zoneCommands') !== 'off'); // command panel open
  const [hist, setHist] = useState([]);
  const histPos = useRef(-1);
  const feedRef = useRef(null);
  const boxRef = useRef(null);
  const run = useRef(0); // a poll answered after a newer action finished is ignored
  const allRef = useRef(false);
  const url = useCallback(() => `${base}${allRef.current ? '?all=1' : ''}`, [base]);

  // Reading pace: new text scrolls in until the first line you haven't read reaches the top, then the
  // log waits for you (▼ More, or Enter in the empty box). Doing something counts as having read it.
  const stick = useRef(true);   // following; false once you scroll up
  const mark = useRef(null);    // last line you've read
  const limit = useRef(null);   // after "More": how far it may scroll next
  const newest = useRef(null);
  const auto = useRef(0);
  const markRead = useCallback((id) => { mark.current = id === undefined ? newest.current : id; limit.current = null; }, []);
  const follow = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    const end = el.scrollHeight - el.clientHeight;
    if (stick.current) {
      let max = limit.current;
      if (max === null) {
        const rows = [...el.querySelectorAll('[data-line]')];
        const at = rows.findIndex(r => r.dataset.line === mark.current);
        const next = at >= 0 ? rows[at + 1] : null;
        if (at < 0) mark.current = newest.current;
        max = next ? next.offsetTop - 10 : end;
      }
      const to = Math.min(end, max);
      if (to > el.scrollTop + 1) { auto.current = Date.now(); el.scrollTop = to; }
    }
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 24);
  }, []);
  const more = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    stick.current = true;
    limit.current = el.scrollTop + el.clientHeight * 0.85;
    follow();
  }, [follow]);

  const refresh = useCallback(async () => {
    const n = run.current;
    const x = await apiFetch(url());
    if (x && n === run.current) setD(x);
    return x;
  }, [url]);
  const work = useCallback(async (fn) => {
    if (stick.current) markRead();
    setBusy(true); setErr(''); setMenu(null);
    try { return await fn(); }
    catch (e) { setErr(e?.message || String(e)); return null; }
    finally { run.current += 1; setBusy(false); refresh().catch(() => {}); }
  }, [refresh, markRead]);
  const act = useCallback((body) => work(() => apiFetch(`${base}/act`, { method: 'POST', body: JSON.stringify(body), timeout: 300000 })), [base, work]);

  useEffect(() => {
    apiFetch(base).then(x => { setD(x); if (!x.save.introShown) act({ type: 'intro' }); }).catch(e => setErr(e?.message || 'Could not load'));
  }, [base, act]);
  useEffect(() => { document.body.classList.add('zp-open'); return () => document.body.classList.remove('zp-open'); }, []);
  // Poll: quickly while the AI writes (your line and its words appear as they come), every second while
  // a pump fills someone, and a slow heartbeat so the server knows somebody is watching.
  const live = !!d?.view?.live;
  const wait = busy || d?.busy ? 700 : live ? 1000 : 15000;
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden || wait === 15000 || live) refresh().catch(() => {}); }, wait);
    return () => clearInterval(t);
  }, [wait, live, refresh]);

  useEffect(() => {
    const mq = window.matchMedia(PHONE);
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  // The on-screen keyboard covers fixed pages instead of shrinking them: follow the visible area.
  useEffect(() => {
    const v = window.visualViewport;
    if (!phone || !v) { setVp(null); return undefined; }
    const on = () => { if (v.scale > 1.05) return; setVp({ h: Math.round(v.height), top: Math.round(v.offsetTop), kb: window.innerHeight - v.height > 120 }); };
    on();
    v.addEventListener('resize', on); v.addEventListener('scroll', on);
    return () => { v.removeEventListener('resize', on); v.removeEventListener('scroll', on); };
  }, [phone]);
  // Back from another app or a locked screen: catch up at once.
  useEffect(() => {
    const on = () => { if (!document.hidden) refresh().then(() => setErr('')).catch(() => {}); };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [refresh]);
  // The phone's Back button closes an open panel instead of leaving the campaign.
  const openTab = useCallback((k) => {
    if (phone && k !== 'log' && !window.history.state?.mudSheet) window.history.pushState({ ...window.history.state, mudSheet: true }, '');
    if (k === 'log' && window.history.state?.mudSheet) window.history.back();
    setTab(k);
  }, [phone]);
  useEffect(() => {
    const on = () => { if (!window.history.state?.mudSheet) setTab('log'); if (!window.history.state?.mudPerson) setSel(null); };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  // A person's overlay: Back closes it too.
  const showPerson = useCallback((id) => {
    if (!window.history.state?.mudPerson) window.history.pushState({ ...window.history.state, mudPerson: true }, '');
    setSel(id);
  }, []);
  const closePerson = useCallback(() => { if (window.history.state?.mudPerson) window.history.back(); setSel(null); }, []);
  const leave = () => navigate(window.history.state?.mudSheet ? -2 : -1);

  // What a reply did behind the scenes (gear fitted, things remembered) stays hidden until asked for with ⓘ.
  const [details, setDetails] = useState(null); // reply whose details are open
  const shown = (d?.save?.log || []).filter(l => !l.quiet && (!l.parent || l.shown || l.parent === details));
  const lastId = shown[shown.length - 1]?.id;
  useEffect(() => { newest.current = lastId || null; follow(); }, [follow, lastId, d, d?.view?.typing, d?.view?.choice, busy, err, tab, font]);
  const loaded = !!d;
  useEffect(() => {
    const el = feedRef.current;
    if (!el || !window.ResizeObserver) return undefined;
    const o = new ResizeObserver(() => follow());
    o.observe(el);
    return () => o.disconnect();
  }, [loaded, follow]);
  useEffect(() => { const el = boxRef.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, phone ? 120 : 180)}px`; } }, [text, phone, tab, d?.view?.drafting]);
  useEffect(() => { localStorage.setItem('zoneFont', String(font)); }, [font]);
  useEffect(() => { if (!menu) return undefined; const close = () => setMenu(null); window.addEventListener('click', close); return () => window.removeEventListener('click', close); }, [menu]);

  // Voice: per line, plus auto-speak of new replies when it is on in Settings.
  const [tts, setTts] = useState(null);
  const audio = useRef({ q: [], on: false });
  useEffect(() => { api.getTtsVoices?.().then(setTts).catch(() => {}); }, [api]);
  useEffect(() => { const a = audio.current; return () => { a.q = []; a.el?.pause(); }; }, []);
  const zoneChars = d?.zone?.chars;
  const speak = useCallback(async (l) => {
    const next = () => { const u = audio.current.q.shift(); if (!u) { audio.current.on = false; return; } audio.current.on = true; const a = new Audio(u); audio.current.el = a; a.onended = next; a.onerror = next; a.play().catch(next); };
    try {
      const src = zoneChars?.find(c => c.id === (l.to || l.cast?.[0]))?.sourceId || '';
      const [characterId, memberId] = src.split(':');
      const r = await api.ttsSpeak(l.text, null, { characterId, memberId });
      audio.current.q.push(`${API_BASE}${r.url}`);
      if (!audio.current.on) next();
    } catch (e) { setErr(e?.message || 'Voice failed'); }
  }, [api, zoneChars]);
  const spoken = useRef(undefined);
  useEffect(() => {
    if (!d) return;
    const last = [...d.save.log].reverse().find(l => l.kind === 'narration');
    if (spoken.current !== undefined && last && last.id !== spoken.current && tts?.enabled && tts?.autoSpeak) speak(last);
    spoken.current = last?.id || null;
  }, [d, tts, speak]);

  // Every name the log may mention → what it is.
  const links = useMemo(() => {
    if (!d) return {};
    const out = {};
    const { zone, world, save, view } = d;
    const label = (i) => i.name || world.items.find(w => w.id === i.itemId)?.name;
    for (const f of view.room.furniture || []) out[f.name] = { type: 'furniture', id: f.id, name: f.name, here: true };
    for (const g of view.ground) if (label(g)) out[label(g)] = { type: 'item', id: g.id, name: label(g), here: true, fixed: !!world.items.find(w => w.id === g.itemId)?.stationary };
    for (const x of view.room.exits) if (x.label) out[x.label] = { type: 'exit', id: x.id, name: x.label, here: !view.people[save.activePersonaId]?.restraint };
    for (const c of zone.chars || []) {
      const p = view.people[c.id];
      if (!p) continue;
      const l = { type: 'person', id: c.id, name: c.name, here: p.roomId === view.room.id, me: c.id === save.activePersonaId };
      const first = c.name.split(' ')[0];
      if (first.length > 2 && !/^(dr|mr|mrs|ms|miss|nurse|the|sir|lady|doctor|professor)\.?$/i.test(first)) out[first] = l;
      out[c.name] = l;
    }
    return out;
  }, [d]);

  if (!d) return <div className="mud mud-loading"><button type="button" className="mud-ib" onClick={() => navigate(-1)}>‹ Back</button><p>{err || 'Loading…'}</p></div>;

  const { zone, world, save, view } = d;
  const pid = save.activePersonaId;
  const people = view.people;
  const me = people[pid];
  const ia = save.interaction;
  const working = busy || d.busy;
  const draft = (working && view.drafting) || ''; // Impersonate, as it is being written
  const name = (id) => people[id]?.name || '?';
  const iname = (x) => (x && typeof x === 'object' ? (x.name || world.items.find(i => i.id === x.itemId)?.name || 'item') : world.items.find(i => i.id === x)?.name || 'item');
  const sname = (id) => world.slots.find(s => s.id === id)?.name || id;
  const rename = (inst) => { const n = window.prompt(`Name this ${world.items.find(i => i.id === inst.itemId)?.name || 'item'} (blank = default)`, inst.name || ''); if (n !== null) act({ type: 'rename', instId: inst.id, name: n }); };
  const here = Object.keys(people).filter(id => id !== pid && people[id].roomId === view.room.id);
  const chars = here.filter(id => people[id].kind === 'char');
  const alive = [pid, ...here.filter(id => people[id].status !== 'dead')];
  const target = chars.includes(to) ? to : '';
  const picked = sel && people[sel] ? sel : null;
  const canPlay = !!me && me.status !== 'dead';
  const stuck = !!me?.restraint; // restrained: nothing that moves you is offered
  const exits = stuck ? [] : view.room.exits;

  const remember = (t) => { if (t) setHist(h => [...h.filter(x => x !== t), t].slice(-50)); histPos.current = -1; };
  const send = async () => {
    const t = text.trim();
    if (!t) { if (away) more(); return; }
    if (working) return;
    // A bare number picks that option.
    const opt = /^\d$/.test(t) ? chips[Number(t) - 1] : null;
    if (opt) { setText(''); opt.on(); return; }
    if (/^\d$/.test(t) && chips.length) { setErr(`There is no option ${t}.`); return; }
    if (view.choice) { setErr(`Type a number from 1 to ${chips.length}, or click a choice.`); return; }
    remember(t); setText(''); stick.current = true;
    const ok = await act({ type: 'input', text: t, to: target || undefined });
    // A command that didn't work comes back to be fixed; roleplay is already in the log.
    if (!ok && t.startsWith('/')) setText(t);
  };
  const force = (who) => { stick.current = true; return act({ type: 'force', to: who || target || undefined, guidance: text.trim() || undefined }); };
  const impersonate = async () => {
    const notes = text.trim();
    remember(notes);
    const r = await work(() => apiFetch(`${base}/impersonate`, { method: 'POST', body: JSON.stringify({ guidance: notes, to: target || undefined }), timeout: 300000 }));
    if (r?.text) { setText(r.text); if (!phone) boxRef.current?.focus(); } // on phones the keyboard would hide what was written
  };
  const openRecap = async () => {
    setRecap({ text: null });
    const r = await work(() => apiFetch(`${base}/recap`, { method: 'POST', body: '{}', timeout: 120000 }));
    setRecap(was => (was ? (r ? { text: r.text || 'Nothing has happened yet.' } : null) : null));
  };
  // Pump switches: no turn, and they work while the AI is still writing.
  const pump = (charId, instId, on) => apiFetch(`${base}/pump`, { method: 'POST', body: JSON.stringify({ charId, instId, on }) }).catch(e => setErr(e?.message || String(e))).finally(() => refresh().catch(() => {}));
  const stop = () => apiFetch(`${base}/stop`, { method: 'POST', body: '{}' }).catch(() => {});
  const eStop = () => {
    sendWsMessage('emergency_stop', {});
    apiFetch(`${base}/stop`, { method: 'POST', body: JSON.stringify({ pumps: true }) }).then(refresh).catch(e => setErr(`Campaign pumps: ${e?.message || e}`));
  };
  const onKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); return; }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && hist.length && (text === '' || histPos.current >= 0)) {
      const n = histPos.current < 0 ? hist.length : histPos.current;
      const i = e.key === 'ArrowUp' ? Math.max(0, n - 1) : n + 1;
      e.preventDefault();
      if (i >= hist.length) { histPos.current = -1; setText(''); } else { histPos.current = i; setText(hist[i]); }
    }
  };
  const loadAll = async () => { allRef.current = true; setShowAll(true); stick.current = false; await refresh().catch(e => setErr(e?.message || 'Could not load')); };
  const talkTo = (id) => { setTo(id); if (sel) closePerson(); else openTab('log'); setTimeout(() => boxRef.current?.focus(), 0); };
  const pick = (link, e) => setMenu({ link, x: e.clientX, y: e.clientY });

  const menuItems = !menu ? [] : (() => {
    const l = menu.link;
    const p = l.type === 'person' ? people[l.id] : null;
    if (p) return [
      ['Look', () => act({ type: 'look', at: { type: 'person', id: l.id } })],
      ...(!l.me && p.kind === 'char' && p.status !== 'dead' ? [
        ['Talk to', () => talkTo(l.id)],
        ['Force response', () => force(l.id)],
        [p.squeezing ? 'Stop squeezing' : 'Squeeze', () => act({ type: 'squeeze', charId: l.id, on: !p.squeezing })]] : []),
      ['Gear & details', () => showPerson(l.id)]];
    if (l.type === 'gear') return [['Look', () => act({ type: 'look', at: { type: 'item', id: l.id } })], ...l.who.filter(id => people[id]).map(id => [`On ${id === pid ? 'you' : name(id)}`, () => showPerson(id)])];
    if (l.type === 'exit') return [[`Go to ${l.name}`, () => act({ type: 'move', exitId: l.id })]];
    if (l.type === 'item') return [['Look', () => act({ type: 'look', at: { type: 'item', id: l.id } })], l.fixed ? ['Connect…', () => openTab('room')] : ['Take', () => act({ type: 'pickup', instId: l.id })]];
    const sit = stuck ? [] : world.poses.filter(x => /sit|ly|lie|kneel|lean/i.test(x.name)).slice(0, 4);
    return [['Look', () => act({ type: 'look', at: { type: 'furniture', id: l.id } })], ...sit.map(x => [`${x.name} on it`, () => act({ type: 'pose', pose: x.id, on: l.id })])];
  })();

  // ---------------------------------------------------------------- the log
  const tools = (l) => {
    const n = l.swipes?.length || 0;
    const at = l.sw ?? n - 1;
    const talk = TALK.has(l.kind);
    // Reroll: read the new version from its start.
    const reroll = () => { const g = text.trim() || undefined; stick.current = false; markRead(shown[shown.findIndex(x => x.id === l.id) - 1]?.id || null); act({ type: 'regenerate', msgId: l.id, guidance: g }); stick.current = true; };
    return (
      <span className="mud-tools" onClick={(e) => e.stopPropagation()}>
        {n > 1 && <button type="button" disabled={working || at <= 0} title="Previous version" onClick={() => act({ type: 'swipe', msgId: l.id, dir: 'back' })}>⬅️</button>}
        {n > 1 && <span className="mud-count">{at + 1}/{n}</span>}
        {n > 1 && at < n - 1 && <button type="button" disabled={working} title="Next version" onClick={() => act({ type: 'swipe', msgId: l.id, dir: 'next' })}>➡️</button>}
        {talk && <button type="button" disabled={working} title={`${l.kind === 'speech' ? 'Rewrite your line' : 'Regenerate'} (uses the text box as direction)`} onClick={reroll}>🔄</button>}
        <button type="button" disabled={working} title="Edit" onClick={() => setEditing({ id: l.id, text: l.text })}>✏️</button>
        {l.kind === 'narration' && save.log.some(x => x.parent === l.id && !x.shown) && <button type="button" aria-pressed={details === l.id} title="What this changed: gear, moods, memories" onClick={() => setDetails(details === l.id ? null : l.id)}>ℹ️</button>}
        {l.kind === 'narration' && <button type="button" title="See exactly what was sent to the AI" onClick={() => setInspect({ timestamp: l.t - 1500 })}>🔍</button>}
        {talk && tts?.enabled && <button type="button" title="Speak this" onClick={() => speak(l)}>🔊</button>}
        <button type="button" disabled={working} title="Delete" onClick={() => act({ type: 'delete', msgId: l.id })}>🗑️</button>
      </span>
    );
  };
  const line = (l, i, list) => {
    if (l.badge) return <div key={l.id} data-line={l.id} className="mud-line mud-gear"><button type="button" className="mud-link gear" onClick={() => showPerson(pid)} title="See your equipment">{l.badge}</button></div>;
    if (l.kind === 'ix') return <div key={l.id} data-line={l.id} className="mud-rule"><span>{l.text}</span></div>;
    if (editing?.id === l.id) return (
      <div key={l.id} data-line={l.id} className="mud-line mud-edit">
        <textarea autoFocus rows={Math.min(14, Math.max(3, Math.ceil(editing.text.length / 70)))} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
        <div><button type="button" className="mud-b primary" disabled={working} onClick={async () => { const e = editing; if (await act({ type: 'edit', msgId: e.id, text: e.text })) setEditing(null); }}>Save</button>
          <button type="button" className="mud-b" onClick={() => setEditing(null)}>Cancel</button></div>
      </div>
    );
    const room = l.kind === 'room' && !(list[i - 1]?.kind === 'room' && list[i - 1].roomId === l.roomId) ? zone.rooms.find(r => r.id === l.roomId)?.name : null;
    return (
      <div key={l.id} data-line={l.id} className={`mud-line k-${l.kind} ${l.kind === 'room' && !room ? 'cont' : ''} ${toolsFor === l.id ? 'open' : ''}`} onClick={() => { if (!String(window.getSelection())) setToolsFor(toolsFor === l.id ? null : l.id); }}>
        {tools(l)}
        {room && <div className="mud-room">{room}</div>}
        {l.kind === 'speech' && <NameLine name={l.who} card={l.cards?.[l.whoId]} to={l.toName} />}
        {l.kind === 'image' ? <StoryImage tag={l.tag} caption={l.text} onLoad={follow} /> : <RichText text={l.text} links={links} onPick={pick} heads={l.kind === 'narration' ? { cards: l.cards, to: l.to || (l.cast?.length === 1 ? l.cast[0] : '') } : null} gear={l.gear} />}
      </div>
    );
  };
  const liveCards = Object.fromEntries(Object.entries(people).map(([id, p]) => [id, p.card]));
  const hidden = (save.logTotal || save.log.length) - save.log.length;

  const chips = view.choice
    ? view.choice.options.map((label, i) => ({ key: `c${i}`, label, on: () => { stick.current = true; act({ type: 'ruleChoice', index: i }); } }))
    : (ia?.options || []).map((o, i) => ({ key: `o${i}`, label: o.label, say: !!o.say, turn: !!o.turn, on: () => { stick.current = true; act({ type: 'choose', index: i }); } }));

  // ---------------------------------------------------------------- side panels
  const bar = (p) => <span className={`mud-mini ${p.capacity > 100 ? 'over' : ''}`} title={`${Math.round(p.capacity)}% full`}><i style={{ width: `${Math.min(100, p.capacity)}%` }} /></span>;
  const personRow = (id) => {
    const p = people[id];
    return (
      <li key={id} className={`${picked === id ? 'on' : ''} ${p.status === 'dead' ? 'dead' : ''}`}>
        <button type="button" className="mud-prow" onClick={() => showPerson(id)} title={p.activity || ''}>
          <b style={{ color: nameColor(p.name) }}>{p.name} <Sex g={p.gender} />{id === pid ? <small className="mud-youtag"> you</small> : null}</b>
          <small>{p.status === 'dead' ? 'burst' : `${p.status !== 'awake' ? `${p.statusName?.toLowerCase()}, ` : ''}${p.poseText}${p.emotion ? `, ${p.emotion}` : ''}`}</small>
          {bar(p)}
        </button>
      </li>
    );
  };
  const personProps = { pump, pid, world, zone, view, busy: working, act, iname, sname, limit: zone.burst?.points ?? 5, rename, targets: alive, people };
  // One home per action: whatever already has a button on screen is left out here (typing it still works).
  const hasButton = phone ? /^(go |look|start |stop |inventory$|done$)/ : /^(go |look|start |stop |take |struggle$|inventory$|done$|wait$)/;
  const commands = view.choice ? [] : (view.commands || []).filter(c => !hasButton.test(c));
  // Every electric pump on someone here, plus any still running elsewhere.
  const pumps = Object.entries(people).filter(([, p]) => p.status !== 'dead').flatMap(([id, p]) => (p.equipped || []).filter(e => {
    const it = world.items.find(i => i.id === e.itemId);
    return it?.pump && it.pumpKind !== 'manual' && (p.roomId === view.room.id || view.running.includes(e.id));
  }).map(e => ({ id, e, on: view.running.includes(e.id), away: p.roomId !== view.room.id })));
  const offered = (view.interactions || []).filter(x => x.id !== view.sceneIx?.id);

  return (
    <div className={`mud tab-${tab} ${vp?.kb ? 'kb' : ''}`} style={{ '--mud-font': `${font}px`, ...(vp ? { height: vp.h, top: vp.top, bottom: 'auto' } : {}) }}>
      <header className="mud-head">
        <button type="button" className="mud-ib" onClick={leave} title="Leave the campaign" aria-label="Leave the campaign">‹</button>
        {phone ? <h1>{view.room.name}<small>{zone.name}</small></h1> : <h1>{zone.name}<small>{view.room.name} · turn {save.turn}</small></h1>}
        {(view.personas.length > 1 || library.length > 0) && (
          <select className="mud-as" value={pid || ''} disabled={working} title="Play as" aria-label="Play as"
            onChange={(e) => { const v = e.target.value; act(v.startsWith('l:') ? { type: 'playAs', libraryId: v.slice(2) } : { type: 'switchPersona', charId: v }); }}>
            {view.personas.map(id => <option key={id} value={id}>{name(id)}</option>)}
            {library.length > 0 && <optgroup label="Take over as">{library.filter(p => p.id !== save.playAs?.libraryId).map(p => <option key={p.id} value={`l:${p.id}`}>{p.displayName}</option>)}</optgroup>}
          </select>
        )}
        <button type="button" className="mud-ib mud-fs" onClick={() => setFont(f => Math.max(12, f - 1))} title="Smaller text">A−</button>
        <button type="button" className="mud-ib mud-fs" onClick={() => setFont(f => Math.min(26, f + 1))} title="Bigger text">A+</button>
        <button type="button" className="mud-ib mud-aa" onClick={() => setFont(f => (f >= 22 ? 14 : f + 2))} title="Text size" aria-label="Text size">Aa</button>
        <button type="button" className="mud-estop" onClick={eStop} title="Emergency stop: every pump off, now">STOP</button>
      </header>

      <aside className="mud-left">
        <ZoneMap zone={zone} view={stuck ? { ...view, room: { ...view.room, exits: [] } } : view} busy={working} act={act} />
        <section>
          <h2>{view.room.name}</h2>
          <div className="mud-exits">
            {stuck && <span className="mud-dim">You can't leave while restrained.</span>}
            {exits.map(x => <button key={x.id} type="button" className="mud-b" disabled={working || !canPlay} onClick={() => { act({ type: 'move', exitId: x.id }); openTab('log'); }}>→ {x.label}</button>)}
            <button type="button" className="mud-b" disabled={working} onClick={() => { act({ type: 'look' }); openTab('log'); }}>Look around</button>
          </div>
        </section>
        {offered.length > 0 && <section><h2>Happening here</h2>
          {offered.map(x => (
            <button key={x.id} type="button" className="mud-ix" disabled={working || !canPlay} title={x.description} onClick={() => { act({ type: 'start', ixId: x.id }); openTab('log'); }}>
              <b>{x.name}</b><small>{x.members.map(name).join(', ')}{x.times ? ` · done ${x.times}×` : ''}</small>
            </button>
          ))}
        </section>}
        <section className="mud-here"><h2>Here</h2>
          <ul>{me && personRow(pid)}{here.map(personRow)}</ul>
          {!here.length && <p className="mud-dim">Nobody else.</p>}
        </section>
        {view.ground.length > 0 && <section><h2>On the ground</h2>
          {view.ground.map(g => <GroundItem key={g.id} g={g} world={world} people={people} here={alive} pid={pid} busy={working || !canPlay || stuck} act={act} iname={iname} sname={sname} rename={rename} />)}
        </section>}
        <MemoryPanel base={base} people={people} roomId={view.room.id} roomName={view.room.name} rooms={zone.rooms} turn={save.turn} chronicle={save.chronicle?.text} zoneName={zone.name} book={save.books?.[view.room.id]} />
      </aside>

      <main className="mud-main">
        <div className="mud-log" ref={feedRef} onScroll={(e) => {
          const el = e.currentTarget;
          const left = el.scrollHeight - el.scrollTop - el.clientHeight;
          setAway(left > 24);
          if (Date.now() - auto.current < 150) return; // our own scrolling, not yours
          stick.current = left < 24;
          if (stick.current) markRead();
        }}>
          {hidden > 0 && !showAll && <button type="button" className="mud-b mud-more" onClick={loadAll}>Show {hidden} older line{hidden === 1 ? '' : 's'}</button>}
          {shown.map(line)}
          {working && (view.typing
            ? <div data-line="live" className="mud-line k-narration writing"><RichText text={view.typing} links={links} onPick={pick} gear={view.gear} heads={{ cards: liveCards, to: target || (ia?.members?.length === 1 ? ia.members[0] : '') }} /></div>
            : null)}
          {view.choice?.prompt && <div className="mud-line k-rule"><RichText text={view.choice.prompt} links={links} onPick={pick} /></div>}
          {err && <button type="button" className="mud-err" onClick={() => setErr('')} title="Dismiss">{err}</button>}
        </div>

        {away && <div className="mud-latest">
          <button type="button" onClick={more} title="Scroll on (or press Enter in the empty box)">▼ More</button>
          <button type="button" onClick={() => { stick.current = true; markRead(); feedRef.current.scrollTop = feedRef.current.scrollHeight; }}>Jump to the end</button>
        </div>}

        <div className="mud-in">
          {phone && !view.choice && <div className="mud-quick">
            {exits.map(x => <button key={x.id} type="button" disabled={working || !canPlay} onClick={() => { stick.current = true; act({ type: 'move', exitId: x.id }); }}>→ {x.label}</button>)}
            {[...(me ? [pid] : []), ...here].map(id => <button key={id} type="button" style={{ color: nameColor(name(id)) }} onClick={() => showPerson(id)}>{name(id)}{id === pid ? ' (you)' : ''}{bar(people[id])}</button>)}
          </div>}
          {view.sceneIx && <div className="mud-ixbar"><b>{view.sceneIx.name}</b>
            <button type="button" className="mud-b" disabled={working} title="Count it as completed now" onClick={() => act({ type: 'completeIx' })}>Mark done</button>
            <button type="button" className="mud-b" disabled={working} onClick={() => act({ type: 'end' })}>Leave it</button></div>}
          {working && <div className="mud-doing" role="status"><span>{view.doing || 'Working'}</span><span className="typing-dots"><span /><span /><span /></span></div>}
          {me && <div className="mud-status">
            <button type="button" className="mud-full" title="Your fullness. Click for everything about you" onClick={() => showPerson(pid)}><b>You</b> {Math.round(me.capacity)}% · {(me.cc || 0).toLocaleString('en-US')}cc{bar(me)}</button>
            {pumps.map(({ id, e, on, away: far }) => (
              <span key={e.id} className={`mud-pump ${on ? 'on' : ''}`}>
                <i aria-hidden="true" />{iname(e)} → {id === pid ? 'you' : name(id)}{on && id !== pid ? ` ${Math.round(people[id].capacity)}%` : ''}{far ? ' (another room)' : ''}
                <button type="button" disabled={!on && (!canPlay || !!view.choice)} aria-label={`Turn ${on ? 'off' : 'on'} ${iname(e)} on ${id === pid ? 'you' : name(id)}`} title="Doesn't use a turn" onClick={() => pump(id, e.id, !on)}>{on ? 'Turn off' : 'Turn on'}</button>
              </span>
            ))}
          </div>}
          {chips.length > 0 && <div className="mud-chips">{chips.map((c, i) => <button key={c.key} type="button" className={`${c.say ? 'say' : ''} ${c.turn ? 'turn' : ''}`} disabled={working || !me} onClick={c.on} title={`${c.turn ? 'Changes direction. ' : ''}Click, or type ${i + 1}`}><kbd>{i + 1}</kbd>{c.turn && <i aria-label="Changes direction">↪ </i>}<span>{c.label}</span></button>)}</div>}
          {cmds && commands.length > 0 && <div className="mud-cmds" aria-label="Commands you can type or click">
            {commands.map(c => <button key={c} type="button" disabled={working} title={`Click, or type: ${c}`} onClick={() => { stick.current = true; act({ type: 'input', text: `/${c}` }); }}>{c}</button>)}
          </div>}
          <form onSubmit={(e) => { e.preventDefault(); send(); }}>
            <textarea ref={boxRef} rows={1} value={draft || text} readOnly={!!draft} maxLength={4000} onChange={(e) => { histPos.current = -1; setText(e.target.value); }} onKeyDown={onKey} enterKeyHint="send" disabled={!canPlay}
              placeholder={!me ? 'This campaign has no persona to play' : view.choice ? 'Click a choice above, or type its number' : !canPlay ? `${me.name} has burst` : `What does ${me.name} do or say${target ? ` to ${name(target)}` : ''}?`} />
            {working
              ? <button type="button" className="mud-send stop" onClick={stop} title="Stop the AI">■</button>
              : <button type="submit" className="mud-send" onMouseDown={(e) => e.preventDefault() /* keeps the keyboard up */} disabled={!text.trim() || !canPlay} title="Send (Enter)">➤</button>}
          </form>
          <div className="mud-acts">
            {chars.length > 0 && <select value={target} onChange={(e) => setTo(e.target.value)} title="Who you are talking to">
              <option value="">To everyone</option>
              {chars.filter(id => people[id].status !== 'dead').map(id => <option key={id} value={id}>To {name(id)}</option>)}
            </select>}
            <button type="button" className="mud-b" disabled={working || !!view.choice || !canPlay} onClick={impersonate} title="Write your next line for you, in your persona's voice. Notes in the box guide it, and you can edit it before sending">🎭 Impersonate</button>
            <button type="button" className="mud-b" disabled={working || !!view.choice || !canPlay} onClick={() => force()} title={`Make ${target ? name(target) : 'someone'} respond now. Text in the box is used as direction`}>💬 Force response</button>
            <button type="button" className="mud-b mud-opt" disabled={working || !!view.choice || !canPlay} onClick={() => act({ type: 'wait' })} title="Let a turn pass">Wait</button>
            <button type="button" className="mud-b" disabled={working} onClick={openRecap} title="What happened lately, in a few lines. Uses no turn">Recap</button>
            <button type="button" className={`mud-b ${cmds ? 'on' : ''}`} aria-pressed={cmds} onClick={() => { localStorage.setItem('zoneCommands', cmds ? 'off' : 'on'); setCmds(!cmds); }} disabled={!commands.length} title="Show or hide quick commands. Type help for everything you can type">Commands</button>
          </div>
        </div>
      </main>

      <nav className="mud-tabs">
        {[['log', 'Story'], ['room', 'Room']].map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => openTab(tab === k ? 'log' : k)}>{label}</button>
        ))}
      </nav>

      {recap && (
        <div className="mud-over" onClick={(e) => { if (e.target === e.currentTarget) setRecap(null); }} onKeyDown={(e) => { if (e.key === 'Escape') setRecap(null); }}>
          <div className="mud-card mud-recap" role="dialog" aria-modal="true" aria-label="Recap">
            <div className="mud-card-top"><h2>Recently</h2><button type="button" className="mud-ib" autoFocus onClick={() => setRecap(null)} aria-label="Close">×</button></div>
            {recap.text === null ? <p className="mud-dim">Writing a recap…</p> : <ul>{recap.text.split('\n').map((x, i) => <li key={i}>{x}</li>)}</ul>}
          </div>
        </div>
      )}
      {picked && <PersonOverlay key={picked} id={picked} p={people[picked]} self={picked === pid} {...personProps} base={base} turn={save.turn} rooms={zone.rooms}
        onClose={closePerson} onTalk={() => talkTo(picked)} onForce={() => { closePerson(); force(picked); }} />}
      {menu && (
        <div className={`mud-menu ${phone ? 'sheet' : ''}`} style={phone ? undefined : { left: Math.max(8, Math.min(menu.x, window.innerWidth - 200)), top: Math.max(8, Math.min(menu.y + 8, window.innerHeight - 40 * (menuItems.length + 1) - 16)) }}>
          <b>{menu.link.name} {menu.link.type === 'person' && <Sex g={people[menu.link.id]?.gender} word />}</b>
          {menuItems.map(([label, on]) => <button key={label} type="button" disabled={(working || !canPlay) && !/details|Talk/.test(label)} onClick={on}>{label}</button>)}
        </div>
      )}
      {inspect && <PromptInspector message={inspect} onClose={() => setInspect(null)} />}
    </div>
  );
}
