/**
 * Zone play engine (plan: .claude/plans/zones-world-2026-12-22.md, phase 2–3).
 *
 * The engine owns every piece of state; the LLM only narrates. A save (playthrough) holds the
 * mutable state of a zone: where everyone is, capacity, equipment, running pumps, squeezes, the
 * zone log, per-character memory notes and the current group interaction (if any).
 *
 * Play is one continuous log (save.log): every line has an id, so it can be edited, rerolled, swiped
 * or deleted. Talking needs no scene: the first thing you say (or do to someone) opens a conversation
 * with everyone in the room (save.interaction), and walking out closes it. Its summary and memories are
 * then written in the background (save.closing). Written interactions use the same mechanism.
 *
 * Every action is a "turn": the engine applies it, then burst is checked. Things done to someone get an
 * AI reply; small things are instant. A reply also suggests 2–4 next moves from the engine's list of
 * legal actions (by id), so a suggestion can never do something the rules don't allow.
 */
const { validTargets, equipPoints } = require('./zones');
const genderTokens = require('./gender-tokens');
const { emphasisToTags, EMPHASIS_RULE } = require('./emphasis');
const { genderKey } = require('./gender-tokens');
// Where the options start in a reply: the OPTIONS heading, or (when the AI forgets it) the first "S | …" line.
const OPTIONS_AT = /(?:^|\n)\s*(?:\**OPTIONS\b|[-*•]?\s*(?:A\d+|S|D|T)\s*\|)/i;
const { forceCardGender, genderDirective, bodyNote, femaleWording, wordingScope } = require('./force-gender');
const createZoneCommands = require('./zone-commands');
const { ATTITUDES, stepAttitude, isPinned } = require('./story-state');

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const newId = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const LOG_MAX = 1200;
// Log lines the AI reads as part of the current conversation (looks, system notes etc. stay out).
const TALK_KINDS = new Set(['speech', 'narration', 'action', 'burst', 'event', 'rule', 'choice']);

const NO_MEMORY = { add() { return null; }, async recall() { return []; }, latest() { return []; }, openPromises() { return []; }, resolve() { return null; }, dropMsg() {}, zoneSince() { return []; } };

const NO_LORE = { fit: async (t, q, n) => clip(t, n) };

module.exports = function createZoneEngine({ llmService, llmSettings, realPump, realPumpInfo = () => ({ calibrationTime: 0, volume: 8000 }), memory = NO_MEMORY, lore = NO_LORE, libraryPersona = () => null, forcedGender = () => '', painOf = () => ({ n: 0, label: 'none' }), fluids = {} }) {
  const personaProfile = require('./persona-profile');
  // ---------------------------------------------------------------- state helpers
  function newSave(zone, name, personaId) {
    const chars = {};
    for (const c of zone.chars || []) chars[c.id] = initChar(c);
    const ground = {};
    for (const r of zone.rooms || []) ground[r.id] = (r.groundItems || []).map(g => ({ id: newId('inst'), itemId: g.itemId, ...(g.name ? { name: g.name } : {}) }));
    // Start as: the one picked, else the zone's default starter, else the first persona.
    const ps = live(zone).filter(c => c.kind === 'persona');
    const persona = ps.find(c => c.id === personaId) || ps.find(c => c.id === zone.startPersonaId) || ps[0];
    return {
      id: newId('save'), zoneId: zone.id, name: clip(name || 'Playthrough', 80), createdAt: Date.now(), updatedAt: Date.now(),
      turn: 0, activePersonaId: persona?.id || null, chars, ground, running: [], squeezing: [], log: [], memory: {}, interaction: null, introShown: false,
      roomState: Object.fromEntries((zone.rooms || []).map(r => [r.id, Number(r.stateStart) || 0])), ixState: {},
    };
  }
  // A placed item's display name: its own name if it has one, else the World item's.
  // A memory as a prompt line: "(turn 12, Lab) Luna promised…"
  const memLine = (zone, e) => `(turn ${e.turn}${e.roomId ? `, ${zone.rooms.find(r => r.id === e.roomId)?.name || 'elsewhere'}` : ''}) ${e.text}`;
  const inm = (world, inst) => (inst?.name ? inst.name : iname(world, inst?.itemId));
  const theN = (world, inst) => (inst?.name ? inst.name : `the ${iname(world, inst?.itemId)}`); // "Old Faithful" / "the Hand bulb"
  function initChar(c) {
    // Fresh instance ids so two playthroughs never share item identities.
    const map = {};
    const eq = (c.equipped || []).map(e => { map[e.id] = newId('inst'); return e; })
      .map(e => ({ id: map[e.id], itemId: e.itemId, on: e.on?.item ? { item: map[e.on.item] } : { slot: e.on?.slot }, worn: true, ...(e.name ? { name: e.name } : {}), ...(e.heldBy ? { heldBy: e.heldBy } : {}) }));
    return { roomId: c.roomId, capacity: c.capacity || 0, activity: c.activity || '', inventory: (c.inventory || []).map(i => ({ id: newId('inst'), itemId: i.itemId, ...(i.name ? { name: i.name } : {}) })), equipped: eq, burst: false,
      status: c.status || 'awake', pose: c.pose || 'standing', poseOn: c.poseOn || '', muted: !!c.muted,
      emotion: c.emotion || '', outfit: c.outfit || '', restraint: c.restraint || '' };
  }
  // People added to the zone after the save was made join at their starting state.
  function sync(zone, save) {
    for (const c of zone.chars || []) if (!save.chars[c.id]) save.chars[c.id] = initChar(c);
    for (const r of zone.rooms || []) if (!save.ground[r.id]) save.ground[r.id] = [];
    save.roomState = save.roomState || {}; save.ixState = save.ixState || {};
    for (const l of save.log) if (!l.id) l.id = newId('m');
    // Older playthroughs kept a running scene's lines apart from the log.
    if (save.interaction?.messages) {
      for (const m of save.interaction.messages) save.log.push({ id: newId('m'), t: Date.now(), turn: save.turn, kind: m.kind, text: m.text, ...(m.who ? { who: m.who } : {}), roomId: save.interaction.roomId, iaId: save.interaction.id });
      delete save.interaction.messages; delete save.interaction.recapUpTo;
    }
    for (const r of zone.rooms || []) if (save.roomState[r.id] === undefined) save.roomState[r.id] = Number(r.stateStart) || 0;
    const roomIds = new Set((zone.rooms || []).map(r => r.id));
    for (const st of Object.values(save.chars)) if (!roomIds.has(st.roomId)) st.roomId = zone.startRoomId;
    for (const c of zone.chars || []) { const st = save.chars[c.id]; if (st && !st.status) { st.status = st.burst ? 'dead' : (c.status || 'awake'); st.pose = st.pose || c.pose || 'standing'; st.poseOn = st.poseOn || ''; } }
    if (!save.activePersonaId || !live(zone).some(c => c.id === save.activePersonaId && c.kind === 'persona')) {
      save.activePersonaId = live(zone).find(c => c.kind === 'persona')?.id || null;
    }
    return save;
  }
  // Disabled people don't exist in play.
  const person = (zone, id) => (zone.chars || []).find(c => c.id === id && c.enabled !== false);
  const live = (zone) => (zone.chars || []).filter(c => c.enabled !== false);
  const furnName = (zone, roomId, fid) => zone.rooms.find(r => r.id === roomId)?.furniture.find(f => f.id === fid)?.name || '';
  const poseText = (zone, world, st) => `${(world.poses.find(p => p.id === st.pose)?.name || st.pose).toLowerCase()}${st.poseOn ? ` on the ${furnName(zone, st.roomId, st.poseOn)}` : ''}`;
  const stateOf = (world, id) => world.states.find(x => x.id === id) || { id, name: id, canAct: id === 'awake', meet: id !== 'dead' };
  // How someone feels about the persona being played (each persona has their own standing).
  const attitudeOf = (save, c) => save.chars[c?.id]?.att?.[save.activePersonaId] ?? (c?.attitude || '');
  const setAtt = (save, id, v) => { const st = save.chars[id]; st.att = { ...(st.att || {}), [save.activePersonaId]: v }; };
  const painFor = (c, st) => painOf(st.capacity, c.painTolerance || (c.kind === 'persona' ? libraryPersona(c)?.painTolerance : '') || 'normal');
  // Liquid pumps carry a fluid (water unless chosen); what went in last stays inside.
  const fluidOf = (world, e) => (itemOf(world, e?.itemId)?.medium === 'liquid' ? (fluids[e.fluid] ? e.fluid : 'water') : '');
  const fluidName = (world, e) => { const f = fluids[fluidOf(world, e)]; return f ? ` (${f.label})` : ''; };
  const filledBy = (world, st, e) => { const f = fluidOf(world, e); if (f) st.inside = f; };
  // Strapped down = can't leave, can't change position, can't reach anyone else. Their own pump and
  // gear stay in reach, and a pump on anybody can always be switched OFF.
  const TIES = /strap|cuff|rope|chain|shackle|manacle|\btie[ds]?\b|\bbound\b|buckle|lash|\btaped?\b|stocks|pillory|cage|jacket|harness|leash|restrain|hog-?ti|spread-?eagle|mummif|belted|wrapped|cable/i;
  // Any restraint keeps you where you are until it comes off: no walking, no changing pose, no being led away.
  const pinnedNow = (st) => !!String(st?.restraint || '').trim();
  const MOVES = /\b(?:stand(?:ing)? up|get(?:ting)? (?:up|off|out|down)|walk|stroll|wander|pace|march|run|rush|hurry|leave|crawl|climb|kneel|crouch|hop|jump|(?:sit|lie|lay) (?:up|down|back|on)|step (?:on|onto|over|back|away|closer|up|down|into|in|out|toward|towards|forward|aside|off)|(?:go|head|move|cross|return|slip|stride) (?:to|over|with|back|into|out|toward|towards|closer|away|across|through|for)|back away|roll over|turn around|follow (?:her|him|them|the|dr|nurse|[A-Z]))/i;
  // Suggestions that still make sense: legal actions, and nothing that moves a restrained player.
  const doable = (zone, world, save, options) => {
    const legal = new Set(actionMenu(zone, world, save).map(m => JSON.stringify(m.action)));
    const held = pinnedNow(save.chars[save.activePersonaId]);
    return options.filter(o => (o.action ? legal.has(JSON.stringify(o.action)) : !(held && (String(o.say).match(/\*[^*]+\*/g) || []).some(x => MOVES.test(x)))));
  };
  const REACHES = new Set(['equip', 'connect', 'unequip', 'pump', 'manual', 'squeeze', 'handOver', 'free']);
  function heldBack(save, a) {
    const pid = save.activePersonaId;
    const st = save.chars[pid];
    if (!pinnedNow(st)) return '';
    const why = `you're restrained (${st.restraint}). Struggle, or get someone to free you`;
    if (['move', 'pose', 'pickup', 'goWith'].includes(a.type)) return why;
    if (isPinned(st.restraint) && REACHES.has(a.type) && a.charId && a.charId !== pid && !(a.type === 'pump' && !a.on) && !(a.type === 'squeeze' && !a.on) && !(a.by && a.by !== pid)) return `you can't reach them: ${why}`;
    return '';
  }

  // ---- Calling people in. Each person says who may call them (callBy): '' nobody, 'anyone', 'player', or one person.
  function canCall(zone, world, save, callerId, c) {
    const st = save.chars[c?.id];
    const pid = save.activePersonaId;
    if (!st || c.kind !== 'char' || !c.callBy || c.id === callerId) return false;
    if (!(c.callBy === 'anyone' || c.callBy === callerId || (c.callBy === 'player' && callerId === pid))) return false;
    return st.roomId !== save.chars[pid]?.roomId && !st.burst && stateOf(world, st.status).canAct && !pinnedNow(st);
  }
  // Someone who was called in can be sent back to where they were.
  const canSend = (zone, world, save, c) => {
    const st = save.chars[c?.id];
    return !!st && c.kind === 'char' && st.roomId === save.chars[save.activePersonaId]?.roomId && !!st.calledFrom && st.calledFrom !== st.roomId
      && zone.rooms.some(r => r.id === st.calledFrom) && stateOf(world, st.status).canAct && !pinnedNow(st);
  };
  const roomName = (zone, id) => zone.rooms.find(r => r.id === id)?.name || 'elsewhere';
  // Real doors only, with who is behind them, so nobody talks about a room that isn't there.
  function waysOut(zone, world, save, room) {
    const rows = (room?.exits || []).map(x => {
      const there = live(zone).filter(c => c.kind === 'char' && save.chars[c.id]?.roomId === x.to && !save.chars[c.id].burst).map(c => c.name);
      return `- ${roomName(zone, x.to)}${there.length ? ` (${there.join(', ')} ${there.length > 1 ? 'are' : 'is'} there)` : ''}`;
    });
    return `\nRooms you can go to from here (the only ones; never mention taking anyone to any other place):\n${rows.join('\n') || '- none'}`;
  }
  // Walking to another room together: the player and one character.
  const canLead = (world, save, id) => { const st = save.chars[id]; return !!st && !st.burst && stateOf(world, st.status).canAct && !pinnedNow(st) && st.roomId === save.chars[save.activePersonaId]?.roomId; };
  // Whoever you're talking to first, then the people who belong in this room before anyone who was called in.
  const guides = (world, save, ia, ids) => { const to = [...save.log].reverse().find(l => l.iaId === ia.id && l.kind === 'speech')?.to; return ids.filter(id => canLead(world, save, id)).sort((a, b) => (b === to) - (a === to) || !!save.chars[a].calledFrom - !!save.chars[b].calledFrom); };
  const lastSaid = (save, ia) => [...save.log].reverse().find(l => l.iaId === ia.id && l.kind === 'speech')?.text || '';
  // Talk of leaving always comes with a real way to do it, first in the list, whether or not the AI listed one.
  const LEAVING = /\b(?:back room|next room|other room|this way|follow me|come with me|come along|lead the way|let'?s go|let'?s get you|take (?:me|you) (?:to|back|through|down|there)|(?:head|go|walk|move) (?:to|through|over|back|down|there)|while we walk|after you)\b/i;
  function withWayOut(zone, world, save, options, talk) {
    if (options.some(o => o.action?.type === 'goWith' || (o.action?.type === 'offer' && (zone.rules || []).find(r => r.id === o.action.ruleId)?.do?.some(s => s.type === 'move' && s.who === 'persona')))) return options;
    const ways = actionMenu(zone, world, save).filter(m => m.action.type === 'goWith');
    if (!ways.length) return options;
    const exits = zone.rooms.find(r => r.id === save.chars[save.activePersonaId].roomId)?.exits || [];
    const named = ways.find(m => { const x = exits.find(e => e.id === m.action.exitId); return new RegExp(`\\b${roomName(zone, x.to).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(talk); });
    const pick = named || (LEAVING.test(talk) ? ways[0] : null);
    return pick ? [{ label: pick.label, action: pick.action }, ...options] : options;
  }
  function goTogether(zone, world, save, charId, exitId) {
    const pid = save.activePersonaId; const pst = save.chars[pid]; const c = person(zone, charId);
    const ex = zone.rooms.find(r => r.id === pst.roomId)?.exits.find(x => x.id === exitId);
    if (!c || !ex || pinnedNow(pst) || !canLead(world, save, c.id)) return null;
    closeTalk(save);
    Object.assign(pst, { roomId: ex.to, pose: 'standing', poseOn: '' });
    Object.assign(save.chars[c.id], { calledFrom: save.chars[c.id].roomId, roomId: ex.to, pose: 'standing', poseOn: '', activity: '' });
    return `${person(zone, pid).name} and ${c.name} go to the ${roomName(zone, ex.to)}.`;
  }
  async function arrive(zone, world, save, text) {
    const pid = save.activePersonaId;
    log(save, text, 'action');
    settle(zone, world, save);
    welcome(zone, save, save.chars[pid].roomId);
    presence(zone, world, save);
    const ia = ensureTalk(zone, world, save, null);
    const others = ia.members.map(id => person(zone, id)?.name).filter(Boolean);
    await narrate(zone, world, save, `${text} They have just walked in. In the room: ${others.join(', ')}. Continue what they came here for, and let whoever was already here take part.`, { arrived: true });
  }
  function comeIn(save, id) { // into the player's room, and into whatever is going on there
    const st = save.chars[id]; const to = save.chars[save.activePersonaId]?.roomId;
    if (!to || st.roomId === to) return;
    Object.assign(st, { calledFrom: st.roomId, roomId: to, pose: 'standing', poseOn: '', activity: '' });
    const ia = save.interaction;
    if (ia && ia.roomId === to && !ia.members.includes(id)) ia.members.push(id);
  }
  function goBack(save, id) {
    const st = save.chars[id];
    Object.assign(st, { roomId: st.calledFrom, pose: 'standing', poseOn: '', activity: '' });
    delete st.calledFrom;
    if (save.interaction) save.interaction.members = save.interaction.members.filter(m => m !== id);
  }

  // Busy with you: in a written interaction, or talked with in the last couple of turns.
  const engaged = (save, id) => !!save.interaction?.members.includes(id) && (!!save.interaction.ixId || save.turn - (save.interaction.lastTurn || 0) <= 2);
  const talkLines = (save, ia) => save.log.filter(l => l.iaId === ia.id && TALK_KINDS.has(l.kind));
  const asLine = (m) => (m.kind === 'speech' ? `${m.who}${m.toName ? ` (to ${m.toName})` : ''}: ${m.text}` : m.kind === 'narration' ? m.text : `[${m.text}]`);
  // Everyone's anatomy (the persona's from their gender, or their library pronouns).
  const genderOf = (c) => (c.kind === 'persona' ? c.gender || libraryPersona(c)?.pronouns || '' : forcedGender() || c.gender || '');
  const sexOf = (c) => (genderOf(c) ? { female: 'female', male: 'male', neutral: 'nonbinary' }[genderKey(genderOf(c))] : ''); // as played, forced gender included
  const bodies = (zone, ids) => bodyNote([...new Set(ids)].map(id => person(zone, id)).filter(Boolean).map(c => ({ name: c.name, gender: genderOf(c), sure: c.kind !== 'persona' && !!forcedGender() })));
  const wording = (zone, ids, speaker) => wordingScope([...new Set(ids)].map(id => person(zone, id)).filter(Boolean).map(c => ({ gender: genderOf(c), sure: c.kind !== 'persona' && !!forcedGender(), about: `${c.description || ''} ${c.personality || ''}` })), speaker);
  const PRONOUNS = { female: 'she/her', male: 'he/him', nonbinary: 'they/them' };
  const itemOf = (world, itemId) => world.items.find(i => i.id === itemId);
  const iname = (world, itemId) => itemOf(world, itemId)?.name || 'item';
  const slotName = (world, id) => world.slots.find(s => s.id === id)?.name || id;
  // A room's welcome message on entering (first visit only, unless the room says every time).
  function welcome(zone, save, roomId) {
    const room = zone.rooms.find(r => r.id === roomId);
    save.visited = save.visited || [];
    const first = !save.visited.includes(roomId);
    if (first) save.visited.push(roomId);
    const P = person(zone, save.activePersonaId);
    if (room?.description?.trim()) log(save, sub(room.description, null, P), 'room');
    if (first && room?.welcome?.trim()) log(save, sub(room.welcome, null, P), 'room');
  }
  // The name line above what someone says: how full, what they have on, what they are doing.
  // Kept on the message, so older messages still show how things were then.
  const FEEL = ['', 'barely feeling it', 'mild pressure', 'uncomfortably tight', 'cramping on and off', 'cramping constantly', 'cramping badly', 'in intense pain', 'in severe pain', 'in agony', 'in excruciating pain'];
  const wearing = (c, st) => st.outfit || (c.kind === 'persona' ? String(libraryPersona(c)?.defaultOutfit || '').trim() : '');
  function cardOf(zone, world, c, st, { now = true } = {}) {
    if (st.status === 'dead' || st.burst) return { full: 'burst' };
    const s = stateOf(world, st.status), wear = wearing(c, st), pose = poseText(zone, world, st);
    const does = now && s.canAct ? String(st.activity || '').trim().replace(/[.\s]+$/, '') : '';
    return { full: [`${Math.round(st.capacity)}% full`, st.capacity > 0 ? `${ccOf(c, st).toLocaleString('en-US')}cc` : '', FEEL[painFor(c, st).n]].filter(Boolean).join(', '),
      wear: /^(nude|naked|nothing)\b/i.test(wear) ? 'completely nude' : wear,
      doing: [s.id === 'awake' ? '' : s.name.toLowerCase(), pose.toLowerCase().split(' ').some(w => w.length > 3 && does.toLowerCase().includes(w)) ? '' : pose, does].filter(Boolean).join(', ') };
  }
  // What is really fitted to people in the room right now: the page highlights those words, and only those.
  function gearHere(zone, world, save) {
    const room = save.chars[save.activePersonaId]?.roomId;
    return live(zone).filter(c => save.chars[c.id]?.roomId === room).flatMap(c => save.chars[c.id].equipped.map(e => ({ id: e.id, name: inm(world, e), who: c.id })));
  }
  function stamp(zone, world, save, entry, ids, opts) {
    entry.gear = gearHere(zone, world, save);
    const old = entry.cards;
    entry.cards = Object.fromEntries(ids.filter(id => person(zone, id) && save.chars[id]).map(id => [id, cardOf(zone, world, person(zone, id), save.chars[id], opts)]));
    if (entry.swipes?.length) { // each version keeps its own
      entry.stamps = entry.stamps || entry.swipes.map(() => old || null);
      entry.stamps[entry.sw ?? entry.swipes.length - 1] = entry.cards;
    }
  }
  // Background filler the AI already wrote ("Oga wrenches something behind them…", again): a sentence
  // about the same person that mostly repeats one from the last few replies is left out. Speech never is.
  function dropRepeats(text, before, names) {
    const words = (s) => [...new Set(s.toLowerCase().replace(/<[^>]+>/g, '').match(/[\p{L}']{3,}/gu) || [])];
    const sentences = (t) => t.match(/[^.!?\n]+[.!?]+["”]?|[^.!?\n]+$/gm) || [];
    const about = (s) => names.find(n => s.trim().startsWith(n) || s.trim().startsWith(n.split(' ')[0]));
    const old = before.flatMap(sentences).filter(s => about(s) && !/["“”]/.test(s)).map(s => ({ who: about(s), w: new Set(words(s)) }));
    if (!old.length) return text;
    const again = (s) => {
      const who = about(s); if (!who || /["“”]/.test(s)) return false;
      const w = words(s);
      return old.some(o => { const same = w.filter(x => o.w.has(x)).length; return o.who === who && same >= 5 && same / Math.min(w.length, o.w.size) >= 0.6; });
    };
    const out = text.split(/(\n+)/).map(p => {
      if (!p.trim() || (p.match(/["“”]/g) || []).length % 2) return p;
      let quoted = false; // a sentence inside someone's speech is speech
      return p.replace(/[^.!?]+[.!?]+["”]?\s*|[^.!?]+$/g, (s) => { const inside = quoted; if ((s.match(/["“”]/g) || []).length % 2) quoted = !quoted; return !inside && again(s) ? '' : s; }).trimEnd();
    }).join('').replace(/\n{3,}/g, '\n\n').trim();
    return out || text;
  }
  // The Recap button: what happened lately, in a few lines. Kept until something new happens.
  async function recap(zone, world, save) {
    const talk = save.log.filter(l => TALK_KINDS.has(l.kind) && !l.quiet);
    const last = talk[talk.length - 1]?.id || '';
    if (!talk.length) return '';
    if (save.recap?.to === last) return save.recap.text;
    doing.set(save.id, 'Writing a recap');
    const P = person(zone, save.activePersonaId);
    const t = await llm('You recap an interactive roleplay for its player. Only what the text says happened: never guess, never add.',
      `${save.interaction?.recap ? `Earlier:\n${save.interaction.recap}\n\n` : ''}Latest:\n${talk.slice(-24).map(l => clip(asLine(l), 700)).join('\n')}\n\nThe player is ${P?.name || 'the player'}: call them "you". Write 3 to 6 short lines, oldest first, one thing that happened per line, each starting with "- ". Skip scenery and mood.\nRecap:`, 260, 0.3);
    const text = String(t || '').split('\n').map(x => x.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean).slice(0, 7).join('\n');
    if (text) save.recap = { to: last, text };
    return text;
  }
  // What an item really does, for Look and for the AI.
  const specs = (it) => (!it?.pump ? '' : it.pumpKind === 'manual' ? `${Number(it.ccPerUse) || 40}cc per squeeze` : Number(it.flow) > 0 ? `${it.flow}cc a second` : '');
  // Things lying in the room, alike ones together, so the AI doesn't make up items or differences.
  function groundText(world, save, roomId) {
    const kinds = new Map();
    for (const i of save.ground[roomId] || []) kinds.set(i.itemId, [...(kinds.get(i.itemId) || []), i]);
    const rows = [...kinds].map(([itemId, list]) => {
      const it = itemOf(world, itemId), names = list.filter(i => i.name).map(i => `"${i.name}"`);
      return `- ${list.length > 1 ? `${list.length} identical ones of: ` : ''}${iname(world, itemId)}${names.length ? ` (called ${names.join(', ')})` : ''}${it?.description ? `: ${clip(it.description, 120)}` : ''}${specs(it) ? `, ${specs(it)}` : ''}`;
    });
    return rows.length ? `\nItems here, exactly as they are. Never invent a difference between identical ones, or a choice that isn't real:\n${rows.join('\n')}` : '';
  }
  function log(save, text, kind = 'event', extra = {}) {
    const entry = { id: newId('m'), t: Date.now(), turn: save.turn, kind, text, roomId: save.chars[save.activePersonaId]?.roomId || '', ...(save.interaction ? { iaId: save.interaction.id } : {}), ...extra };
    save.log.push(entry);
    // Big moments become memories for everyone in the room it happened in.
    if ((kind === 'burst' && /💥/.test(text)) || kind === 'rule') {
      const roomId = save.chars[save.activePersonaId]?.roomId || '';
      const who = Object.entries(save.chars).filter(([, st]) => st.roomId === roomId).map(([id]) => id);
      const zoneWide = kind === 'burst' || /^✔ /.test(text); // a burst / a finished interaction is news everywhere
      memory.add(save, { kind: 'event', scope: zoneWide ? 'zone' : 'room', text, who, roomId, ixId: save.interaction?.ixId || '', iaId: save.interaction?.id || '' });
    }
    if (save.log.length > LOG_MAX) save.log.splice(0, save.log.length - LOG_MAX);
    return entry;
  }
  // cc at 100% for a person: their own setting, else the player's volume (personas) / 8000cc.
  const volumeOf = (c) => (Number(c?.volume) > 0 ? Number(c.volume) : c?.kind === 'persona' ? (Number(realPumpInfo().volume) || 8000) : 8000);
  const ccOf = (c, st) => Math.round((Number(st.capacity) || 0) * volumeOf(c) / 100);
  // Real pump seconds for N cc: cc ÷ your pump's cc/sec, where cc/sec = your volume ÷ calibration
  // time. Uses your real volume (Pump Settings), not a zone persona's story volume.
  const realSecs = (cc, cal) => { const v = Number(realPumpInfo().volume) || 8000; return Math.round((cc / (v / cal)) * 10) / 10; };
  const isPlayed = (save, c) => c && c.kind === 'persona' && c.id === save.activePersonaId;
  const stopped = new Set(); // save ids: stop writing (cleared when the next action starts)
  const halted = new Set();  // save ids: emergency stop, no pump may start until the player acts again
  const acting = new Map();  // save id → the snapshot of the action under way
  function realOn(save) { if (!halted.has(save.id) && !save._realOn) { save._realOn = true; realPump(true).catch(() => {}); } }
  function realOff(save) { if (save._realOn) { save._realOn = false; realPump(false).catch(() => {}); } }
  // Burst check for one person; pushes the event and shuts their gear down.
  function checkBurst(zone, world, save, c, events) {
    const st = save.chars[c.id];
    if (!st || st.burst) return;
    const pts = points(world, save, c.id);
    const limit = zone.burst?.points ?? 5;
    const mod = Number(c.burstMod) || 0;
    const cap = (zone.burst?.capPercent ?? 130) + mod;
    if ((st.capacity > 100 + mod && pts >= limit) || st.capacity >= cap) {
      st.burst = true; st.status = 'dead';
      const drop = new Set(st.equipped.map(e => e.id));
      save.running = save.running.filter(id => !drop.has(id));
      save.squeezing = save.squeezing.filter(id => id !== c.id);
      if (isPlayed(save, c)) realOff(save);
      events.push(`💥 ${c.name} bursts (${st.capacity >= cap ? `${Math.round(st.capacity)}% full` : `${Math.round(st.capacity)}% full with ${pts} burst points`}).`);
    }
  }
  function points(world, save, charId) {
    const st = save.chars[charId];
    const running = new Set(save.running);
    let p = equipPoints(world, st.equipped, running);
    if (save.squeezing.includes(charId)) p += 1;
    p += Number(st.bonusPoints) || 0; // added by zone rules
    return Math.round(p * 100) / 100;
  }
  // Settings → Global → Character Gender: everyone but personas is played as that gender (a copy).
  const played = (c) => { const g = c && c.kind !== 'persona' ? forcedGender() : ''; return g ? forceCardGender(c, g) : c; };
  // Text from cards: [Char]/[Player] names and gender tokens resolved for this person.
  function sub(text, c, personaC) {
    let t = String(text || '');
    t = t.replace(/\[Char\]|\{\{char\}\}/gi, c?.name || 'them').replace(/\[Player\]|\{\{user\}\}/gi, personaC?.name || 'you');
    t = genderTokens.resolveGenderTokens(t, 'CharGender', c?.gender || '');
    t = genderTokens.resolveGenderTokens(t, 'Gender', personaC?.gender || '');
    return t;
  }
  // Burst-risk signs reached at this score (cumulative), from the World list.
  function signsFor(world, pts) {
    return (world.burstSigns || []).filter(x => pts >= x.points).map(x => x.text);
  }
  function describeLoadout(zone, world, save, charId) {
    const st = save.chars[charId];
    const running = new Set(save.running);
    const parts = st.equipped.map(e => {
      const where = e.on?.slot ? slotName(world, e.on.slot) : `on ${theN(world, st.equipped.find(x => x.id === e.on?.item))}`;
      const held = e.heldBy && e.heldBy !== charId ? `, held by ${person(zone, e.heldBy)?.name || 'someone'}` : e.heldBy === charId ? ', in their own hand' : '';
      const fixed = e.fixedIn ? ', hosed from where it stands in the room' : '';
      return `${inm(world, e)} (${where}${held}${fixed}${running.has(e.id) ? ', RUNNING' : ''}${e.worn && charId === save.activePersonaId ? '; already wearing it on arrival, nobody here fitted it or knows until they see it' : ''})`;
    });
    return parts.join('; ') || 'nothing';
  }

  // ---------------------------------------------------------------- written interactions
  function ixOf(zone, ixId) {
    for (const r of zone.rooms || []) { const ix = (r.interactions || []).find(x => x.id === ixId); if (ix) return { ix, room: r }; }
    return null;
  }
  // Offered now: room state in range, not a finished one-time one, and someone in it is here and can meet.
  function availableIx(zone, world, save, room) {
    const st = save.roomState?.[room.id] ?? 0;
    return (room.interactions || []).filter(x => {
      if (x.once !== false && save.ixState?.[x.id]?.done) return false;
      if (x.minState !== null && x.minState !== undefined && st < x.minState) return false;
      if (x.maxState !== null && x.maxState !== undefined && st > x.maxState) return false;
      if (!conditionsOk(zone, world, save, x.only, { roomId: room.id })) return false;
      return x.members.some(m => person(zone, m) && save.chars[m]?.roomId === room.id && stateOf(world, save.chars[m].status).meet);
    });
  }
  // Mark a written interaction done and run its "on complete" steps.
  async function completeIx(zone, world, save, ixId, why) {
    const f = ixOf(zone, ixId);
    if (!f) return;
    const s = (save.ixState[ixId] = save.ixState[ixId] || {});
    if (s.done && f.ix.once !== false) return;
    s.done = true; s.times = (s.times || 0) + 1;
    log(save, `✔ ${f.ix.name} — complete${why ? `: ${why}` : ''}.`, 'rule');
    if (f.ix.onComplete?.length) await runSteps(zone, world, save, f.ix.onComplete, { roomId: f.room.id, self: save.activePersonaId, ixId });
  }

  // ---------------------------------------------------------------- the room as the player sees it
  function view(zone, world, save) {
    const pid = save.activePersonaId;
    const roomId = pid ? save.chars[pid]?.roomId : zone.startRoomId;
    const room = (zone.rooms || []).find(r => r.id === roomId) || zone.rooms[0];
    const here = live(zone).filter(c => save.chars[c.id]?.roomId === room.id && c.id !== pid);
    // Written interactions offered here now; their people don't also show as automatic groups.
    const offered = availableIx(zone, world, save, room).map(x => {
      // First matching variant wins; else the AI's "where it stands" from the last scene; else the base text.
      const v = (x.variants || []).find(vv => (vv.only || []).length && conditionsOk(zone, world, save, vv.only, { roomId: room.id }));
      const desc = v?.description || save.ixState[x.id]?.desc || x.description || '';
      return { id: x.id, name: x.name, short: v?.short || x.short || x.name, description: sub(desc, null, person(zone, pid)),
      members: x.members.filter(m => save.chars[m]?.roomId === room.id), done: !!save.ixState[x.id]?.done, times: save.ixState[x.id]?.times || 0 };
    });
    const inIx = new Set(offered.flatMap(x => x.members));
    const groups = {};
    for (const c of here.filter(x => x.kind === 'char' && !inIx.has(x.id) && stateOf(world, save.chars[x.id].status).meet)) {
      const st = save.chars[c.id];
      const act = stateOf(world, st.status).canAct ? st.activity.trim() : stateOf(world, st.status).name.toLowerCase();
      const key = act ? `${st.status}:${act.toLowerCase()}` : `solo:${c.id}`;
      (groups[key] = groups[key] || { activity: act, members: [] }).members.push(c.id);
    }
    const people = {};
    for (const c of live(zone)) {
      const st = save.chars[c.id];
      if (!st) continue;
      people[c.id] = { ...st, card: cardOf(zone, world, c, st), about: clip(sub(played(c).description || '', played(c), person(zone, save.activePersonaId)), 700), cc: ccOf(c, st), name: c.name, kind: c.kind, gender: sexOf(c), avatar: c.avatar, points: points(world, save, c.id), squeezing: save.squeezing.includes(c.id),
        signs: st.capacity > 100 + (Number(c.burstMod) || 0) && !st.burst ? signsFor(world, points(world, save, c.id)) : [],
        pinned: pinnedNow(st), attitude: c.kind === 'char' ? attitudeOf(save, c) : '', pain: painFor(c, st), inside: st.capacity > 0 && fluids[st.inside]?.label || '',
        engaged: engaged(save, c.id), poseText: poseText(zone, world, st), statusName: stateOf(world, st.status).name, burstMod: c.burstMod || 0 };
    }
    return {
      room: { id: room.id, name: room.name, subScenario: room.subScenario, furniture: room.furniture,
        exits: room.exits.map(x => ({ id: x.id, label: x.label || (zone.rooms.find(r => r.id === x.to)?.name), to: x.to })) },
      ground: save.ground[room.id] || [],
      groups: Object.values(groups),
      interactions: offered, roomState: save.roomState[room.id] ?? 0,
      sceneIx: save.interaction?.ixId ? { id: save.interaction.ixId, name: ixOf(zone, save.interaction.ixId)?.ix.name } : null,
      idle: here.filter(x => x.kind === 'persona').map(x => x.id),
      burst: here.filter(x => save.chars[x.id].status === 'dead').map(x => x.id),
      gear: gearHere(zone, world, save), commands: save.pendingChoice || save.chars[save.activePersonaId]?.status === 'dead' ? [] : available(zone, world, save, roleOf(person(zone, save.activePersonaId)), (a) => heldBack(save, a)),
      people, running: save.running, live: isLive(world, save), typing: liveText.get(save.id) || '', drafting: liveText.get(`${save.id}:me`) || '', doing: doing.get(save.id) || '', visited: save.visited || [],
      undoable: save.undo && save.undo.seq === save.seq ? save.undo.msgId : null,
      choice: save.pendingChoice ? { prompt: save.pendingChoice.prompt, options: save.pendingChoice.options.map(o => o.label) } : null,
      personas: live(zone).filter(c => c.kind === 'persona').map(c => c.id),
    };
  }

  // ---------------------------------------------------------------- actions
  // Each returns { text } (third-person plain statement of what happened) or throws.
  function apply(zone, world, save, a) {
    const pid = save.activePersonaId;
    const P = person(zone, pid);
    const pst = save.chars[pid];
    const need = (cond, msg) => { if (!cond) throw new Error(msg); };
    if (a.type === 'switchPersona') {
      const c = person(zone, a.charId);
      need(c && c.kind === 'persona', 'not a persona in this zone');
      closeTalk(save);
      realOff(save);
      save.activePersonaId = c.id;
      return { text: `You are now playing ${c.name}.`, noTurn: true };
    }
    if (a.type === 'rename') {
      // Name a placed item ("Helium Tank 1") wherever it is: ground, inventory or someone's gear.
      const name = String(a.name || '').trim().slice(0, 60);
      const pools = [...Object.values(save.ground || {}), ...Object.values(save.chars).flatMap(st => [st.inventory, st.equipped])];
      const inst = pools.flat().find(x => x.id === a.instId);
      need(inst, 'no such item');
      const old = inm(world, inst);
      if (name) inst.name = name; else delete inst.name;
      return { text: `${old} is now called ${inm(world, inst)}.`, noTurn: true };
    }
    if (a.type === 'setState') {
      // Manual override from a person card: any World state, or one of that person's own.
      const T = person(zone, a.charId);
      need(T && save.chars[T.id], 'no such person');
      const s = world.states.find(x => x.id === a.status && (!x.owner || x.owner === T.id));
      need(s, 'no such state');
      const st = save.chars[T.id];
      st.status = s.id;
      st.burst = s.id === 'dead';
      if (!s.meet && save.interaction?.members.includes(T.id)) save.interaction.members = save.interaction.members.filter(x => x !== T.id);
      if (s.id === 'dead') {
        const ids = new Set(st.equipped.map(e => e.id));
        save.running = save.running.filter(x => !ids.has(x));
        save.squeezing = save.squeezing.filter(x => x !== T.id);
        if (T.id === pid) stopRealPumpIfIdle(world, save);
      }
      return { text: `${T.name} is now ${s.name.toLowerCase()}.`, noTurn: true };
    }
    if (a.type === 'setAttitude') {
      const T = person(zone, a.charId);
      need(T?.kind === 'char' && save.chars[T.id], 'no such person');
      need(!a.value || ATTITUDES.includes(a.value), 'unknown attitude');
      setAtt(save, T.id, a.value || '');
      return { text: a.value ? `${T.name} is now ${a.value} towards ${P?.name || 'you'}.` : `${T.name}'s attitude is open again.`, noTurn: true };
    }
    need(P && pst, 'this zone has no persona to play — add one in the zone editor');
    need(pst.status !== 'dead', `${P.name} has burst — switch persona or start a new playthrough`);
    need(stateOf(world, pst.status).canAct, `${P.name} is ${stateOf(world, pst.status).name.toLowerCase()}`);
    const sameRoom = (id) => save.chars[id] && save.chars[id].roomId === pst.roomId;
    const target = (id) => { const c = person(zone, id || pid); need(c && sameRoom(c.id), 'they are not here'); need(save.chars[c.id].status !== 'dead', `${c.name} is gone`); return c; };

    const held = heldBack(save, a);
    need(!held, held);

    switch (a.type) {
      case 'wait': return { text: `${P.name} waits a moment.` };
      case 'struggle': {
        need(pst.restraint, "you aren't restrained");
        // Every failed try loosens it a little, so nobody is ever stuck for good.
        const tries = pst.struggles || 0;
        if (Math.random() < 0.3 + tries * 0.15) {
          const was = pst.restraint;
          pst.restraint = ''; pst.struggles = 0;
          return { text: `${P.name} struggles free (${was}).`, small: true };
        }
        pst.struggles = tries + 1;
        return { text: `${P.name} struggles, but ${['it holds.', 'it gives a little.', 'it is working loose.'][Math.min(2, tries)]}`, small: true };
      }
      case 'free': {
        const T = target(a.charId);
        need(T.id !== pid, 'try struggling');
        need(save.chars[T.id].restraint, `${T.name} isn't restrained`);
        const was = save.chars[T.id].restraint;
        save.chars[T.id].restraint = '';
        return { text: `${P.name} frees ${T.name} (${was}).`, small: true };
      }
      case 'fluid': {
        const T = target(a.charId);
        const e = save.chars[T.id].equipped.find(x => x.id === a.instId);
        need(e && fluidOf(world, e), 'that does not pump a liquid');
        need(fluids[a.fluid], 'unknown fluid');
        e.fluid = a.fluid;
        return { text: `${P.name} fills ${theN(world, e)} with ${fluids[a.fluid].label}.`, small: true };
      }
      case 'move': {
        const room = zone.rooms.find(r => r.id === pst.roomId);
        const ex = room?.exits.find(x => x.id === a.exitId);
        need(ex, 'no such exit');
        const to = zone.rooms.find(r => r.id === ex.to);
        closeTalk(save);
        pst.roomId = to.id; pst.pose = 'standing'; pst.poseOn = '';
        return { text: `${P.name} goes to the ${to.name}.`, small: true };
      }
      case 'pose': {
        need(world.poses.some(p => p.id === a.pose), 'unknown pose');
        const room = zone.rooms.find(r => r.id === pst.roomId);
        need(!a.on || room?.furniture.some(f => f.id === a.on), 'no such furniture here');
        pst.pose = a.pose; pst.poseOn = a.on || '';
        return { text: `${P.name} is now ${poseText(zone, world, pst)}.`, small: true };
      }
      case 'pickup': {
        const g = save.ground[pst.roomId] || [];
        const i = g.findIndex(x => x.id === a.instId);
        need(i >= 0, 'that is not here');
        need(!itemOf(world, g[i].itemId)?.stationary, 'that stays in the room — use Connect to hose it to someone');
        const [inst] = g.splice(i, 1);
        pst.inventory.push(inst);
        return { text: `${P.name} picks up ${theN(world, inst)}.`, small: true };
      }
      case 'drop': {
        const i = pst.inventory.findIndex(x => x.id === a.instId);
        need(i >= 0, 'you do not have that');
        const [inst] = pst.inventory.splice(i, 1);
        (save.ground[pst.roomId] = save.ground[pst.roomId] || []).push(inst);
        return { text: `${P.name} puts ${theN(world, inst)} down.`, small: true };
      }
      case 'equip': {
        const T = target(a.charId);
        const tst = save.chars[T.id];
        const i = pst.inventory.findIndex(x => x.id === a.instId);
        need(i >= 0, 'you do not have that');
        const inst = pst.inventory[i];
        const want = a.on?.slot ? { slot: a.on.slot } : a.on?.item ? { item: a.on.item } : null;
        const ok = want && validTargets(world, tst.equipped, inst.itemId).some(t => (t.slot && t.slot === want.slot) || (t.item && t.item === want.item));
        need(ok, 'it does not fit there');
        pst.inventory.splice(i, 1);
        // A manual pump stays in the hand of whoever fitted it (until they hand it over or let go).
        tst.equipped.push({ ...inst, on: want, ...(itemOf(world, inst.itemId)?.pumpKind === 'manual' ? { heldBy: pid } : {}) });
        const where = want.slot ? `${T.id === pid ? 'their' : `${T.name}'s`} ${slotName(world, want.slot).toLowerCase()}` : `${theN(world, tst.equipped.find(e => e.id === want.item))}`;
        return { text: `${P.name} fits ${theN(world, inst)} to ${where}.`, small: true };
      }
      case 'connect': {
        // Hose a room-bound item (tank, wall tap…) from where it stands to someone's nozzle/slot.
        const T = target(a.charId);
        const tst = save.chars[T.id];
        const g = save.ground[pst.roomId] || [];
        const i = g.findIndex(x => x.id === a.instId);
        need(i >= 0, 'that is not here');
        const inst = g[i];
        const want = a.on?.slot ? { slot: a.on.slot } : a.on?.item ? { item: a.on.item } : null;
        need(want && validTargets(world, tst.equipped, inst.itemId).some(t => (t.slot && t.slot === want.slot) || (t.item && t.item === want.item)), 'it does not connect there');
        g.splice(i, 1);
        tst.equipped.push({ ...inst, on: want, fixedIn: pst.roomId });
        const where = want.slot ? `${T.id === pid ? 'their' : `${T.name}'s`} ${slotName(world, want.slot).toLowerCase()}` : `${theN(world, tst.equipped.find(e => e.id === want.item))}`;
        return { text: `${P.name} runs the hose from ${theN(world, inst)} to ${where}.`, small: true };
      }
      case 'call': {
        const c = person(zone, a.charId);
        need(c && canCall(zone, world, save, pid, c), `${c?.name || 'they'} can't be called right now`);
        const from = roomName(zone, save.chars[c.id].roomId);
        comeIn(save, c.id);
        return { text: `${P.name} calls for ${c.name}, who comes in from the ${from}.` };
      }
      case 'dismiss': {
        const c = target(a.charId);
        need(canSend(zone, world, save, c), `${c.name} has nowhere to be sent back to`);
        goBack(save, c.id);
        return { text: `${c.name} goes back to the ${roomName(zone, save.chars[c.id].roomId)}.` };
      }
      case 'handOver': {
        // Pass a connected manual pump to someone else in the room (or let go): it stays connected.
        const T = target(a.charId);
        const e = save.chars[T.id].equipped.find(x => x.id === a.instId);
        need(e && itemOf(world, e.itemId)?.pumpKind === 'manual', 'that is not a hand pump');
        if (!a.to) { const was = e.heldBy; delete e.heldBy; return { text: `${person(zone, was)?.name || P.name} lets go of ${theN(world, e)}; it stays on ${T.id === pid ? P.name : T.name}.`, small: true }; }
        const H = person(zone, a.to);
        need(H && sameRoom(H.id) && stateOf(world, save.chars[H.id].status).canAct, 'they cannot take it');
        const from = person(zone, e.heldBy);
        e.heldBy = H.id;
        return { text: from && from.id !== H.id ? `${from.name} hands ${theN(world, e)} to ${H.name}.` : `${H.name} takes hold of ${theN(world, e)}.`, small: true };
      }
      case 'unequip': {
        const T = target(a.charId);
        const tst = save.chars[T.id];
        need(tst.equipped.some(e => e.id === a.instId), 'that is not equipped');
        const drop = new Set([a.instId]);
        for (let grew = true; grew;) { grew = false; for (const e of tst.equipped) if (e.on?.item && drop.has(e.on.item) && !drop.has(e.id)) { drop.add(e.id); grew = true; } }
        const removed = tst.equipped.filter(e => drop.has(e.id));
        tst.equipped = tst.equipped.filter(e => !drop.has(e.id));
        save.running = save.running.filter(id => !drop.has(id));
        // Room-bound items go back where they stand; everything else into your hands.
        for (const r of removed) {
          const back = { id: r.id, itemId: r.itemId, ...(r.name ? { name: r.name } : {}) };
          if (r.fixedIn) (save.ground[r.fixedIn] = save.ground[r.fixedIn] || []).push(back); else pst.inventory.push(back);
        }
        if (T.id === pid) stopRealPumpIfIdle(world, save);
        return { text: `${P.name} removes the ${removed.map(e => inm(world, e)).join(' and ')} from ${T.id === pid ? 'themself' : T.name}.`, small: true };
      }
      case 'pump': {
        // Electric pumps: on/off, then they run in real time (liveStep) until switched off.
        const T = target(a.charId);
        const e = save.chars[T.id].equipped.find(x => x.id === a.instId);
        const it = e && itemOf(world, e.itemId);
        need(it?.pump && it.pumpKind !== 'manual', 'that is not an electric pump');
        const on = !!a.on;
        save.running = on ? [...new Set([...save.running, e.id])] : save.running.filter(id => id !== e.id);
        if (on && it.realDevice && T.id === pid) realOn(save);
        if (!on && T.id === pid) stopRealPumpIfIdle(world, save);
        return { text: `${P.name} ${on ? 'switches on' : 'switches off'} ${theN(world, e)}${on ? fluidName(world, e) : ''} on ${T.id === pid ? 'themself' : T.name}.` };
      }
      case 'manual': {
        // Manual pumps: N squeezes/strokes × the item's cc, as a % of the target's volume. On the
        // played persona the real pump runs exactly that share (seconds from calibration).
        const T = target(a.charId);
        const e = save.chars[T.id].equipped.find(x => x.id === a.instId);
        const it = e && itemOf(world, e.itemId);
        need(it?.pump && it.pumpKind === 'manual', 'that is not a manual pump');
        const count = Math.max(1, Math.min(50, Math.round(Number(a.count) || 1)));
        let by = P;
        if (a.by === 'holder') a.by = e.heldBy || pid;
        if (a.by && a.by !== pid) {
          const B = person(zone, a.by);
          need(B && sameRoom(B.id) && stateOf(world, save.chars[B.id].status).canAct, 'they cannot work the pump');
          by = B;
        }
        e.heldBy = by.id; // whoever works it now has it in hand
        const cc = count * (Number(it.ccPerUse) || 40);
        const pct = Math.round((cc / volumeOf(T)) * 1000) / 10;
        const tst = save.chars[T.id];
        filledBy(world, tst, e);
        tst.capacity = Math.round((tst.capacity + pct) * 10) / 10;
        const cal = Number(realPumpInfo().calibrationTime) || 0;
        if (isPlayed(save, T) && cal > 0 && it.realDevice !== false) realPump(true, realSecs(cc, cal)).catch(() => {});
        const verb = /bike|bicycle|stroke/i.test(it.name) ? (count === 1 ? 'stroke' : 'strokes') : (count === 1 ? 'squeeze' : 'squeezes');
        const into = T.id === by.id ? 'themself' : T.id === pid ? P.name : T.name;
        return { text: `${by.id === pid ? P.name : by.name} works ${theN(world, e)} into ${into} — ${count} ${verb}, ${cc}cc${fluidOf(world, e) ? ` of ${fluids[fluidOf(world, e)]?.label || 'liquid'}` : ''} (+${pct}%).` };
      }
      case 'mute': {
        const T = target(a.charId);
        save.chars[T.id].muted = !!a.on;
        return { text: a.on ? `${T.id === pid ? P.name : T.name} can no longer speak.` : `${T.id === pid ? P.name : T.name} can speak again.` };
      }
      case 'squeeze': {
        const T = target(a.charId);
        need(T.id !== pid, 'squeeze someone else');
        const on = !!a.on;
        save.squeezing = on ? [...new Set([...save.squeezing, T.id])] : save.squeezing.filter(id => id !== T.id);
        return { text: on ? `${P.name} starts squeezing ${T.name}'s belly.` : `${P.name} stops squeezing ${T.name}.` };
      }
      default: throw new Error(`unknown action ${a.type}`);
    }
  }

  function stopRealPumpIfIdle(world, save) {
    const pid = save.activePersonaId;
    const st = save.chars[pid];
    const on = st && st.equipped.some(e => save.running.includes(e.id) && itemOf(world, e.itemId)?.realDevice);
    if (!on) realOff(save);
  }

  // Real time: running electric pumps fill whoever they're on. The played persona with a running
  // real-device pump fills at the real pump's calibrated rate (100% per calibrationTime) so the game
  // matches the body; everyone else at flow cc/s of their volume. Returns events for the log.
  function liveStep(zone, world, save, dt) {
    const events = [];
    const running = new Set(save.running);
    const cal = Number(realPumpInfo().calibrationTime) || 0;
    for (const c of live(zone)) {
      const st = save.chars[c.id];
      if (!st || st.burst) continue;
      let pct = 0; let real = false;
      for (const e of st.equipped) {
        if (!running.has(e.id)) continue;
        const it = itemOf(world, e.itemId);
        if (!it?.pump || it.pumpKind === 'manual') continue;
        filledBy(world, st, e);
        if (it.realDevice && isPlayed(save, c) && cal > 0) real = true;
        else pct += ((Number(it.flow) || 0) / volumeOf(c)) * 100;
      }
      if (real) pct += 100 / cal;
      if (!pct) continue;
      const before = st.capacity;
      st.capacity = Math.round((st.capacity + pct * dt) * 100) / 100;
      const mod = Number(c.burstMod) || 0;
      if (before <= 100 + mod && st.capacity > 100 + mod) events.push(`${c.name} is past ${100 + mod}% — burst points count now.`);
      else if (st.capacity > 100 + mod && Math.floor(st.capacity / 5) > Math.floor(before / 5)) events.push(`${c.name} is at ${Math.floor(st.capacity)}% — ${points(world, save, c.id)}/${zone.burst?.points ?? 5} burst points.`);
      checkBurst(zone, world, save, c, events);
    }
    return events;
  }
  // The on/off switch next to the text box: no turn passes and nobody answers. Works while the AI is
  // writing; the action under way then fires any "pump switched on" rule itself (rules = false).
  async function switchPump(zone, world, save, { charId, instId, on }, rules = true) {
    sync(zone, save);
    const before = snapshot(save);
    if (on) halted.delete(save.id); // the player's own switch works again right after a STOP
    if (on) log(save, apply(zone, world, save, { type: 'pump', charId, instId, on: true }).text, 'action', { keep: true, quiet: true });
    else {
      const e = save.chars[charId]?.equipped.find(x => x.id === instId);
      if (!e) throw new Error('that pump is not connected');
      if (!save.running.includes(instId)) return save;
      save.running = save.running.filter(x => x !== instId); // off always works, whatever else is going on
      if (charId === save.activePersonaId) stopRealPumpIfIdle(world, save);
      log(save, `${person(zone, save.activePersonaId)?.name || 'You'} switches off ${theN(world, e)} on ${charId === save.activePersonaId ? 'themself' : person(zone, charId)?.name}.`, 'action', { keep: true, quiet: true }); // quiet: the AI knows, the page shows the switch
    }
    // A reroll of the last reply must not undo the switch.
    const u = save.undo?.state;
    if (u) u.running = on ? [...new Set([...u.running, instId])] : u.running.filter(x => x !== instId);
    if (rules) await afterChange(zone, world, save, before);
    return save;
  }
  // Is anything filling in real time? (the ticker runs only then)
  function isLive(world, save) {
    const running = new Set(save.running);
    return Object.values(save.chars).some(st => !st.burst && st.equipped.some(e => running.has(e.id) && (itemOf(world, e.itemId)?.flow > 0 || itemOf(world, e.itemId)?.realDevice)));
  }
  // Stop every electric pump (e.g. nobody is watching the playthrough any more).
  function stopAllPumps(save) {
    save.running = [];
    realOff(save);
  }

  // A turn passes: running pumps inflate, the persona's real pump runs, then burst is checked.
  function tick(zone, world, save) {
    save.turn += 1;
    const events = [];
    for (const c of live(zone)) checkBurst(zone, world, save, c, events);
    // Wandering: awake, free characters sometimes move to a neighbouring room.
    const chance = Number(zone.wanderChance) || 0;
    if (chance > 0) {
      const proom = save.chars[save.activePersonaId]?.roomId;
      for (const c of live(zone).filter(x => x.kind === 'char')) {
        const st = save.chars[c.id];
        if (!st || !stateOf(world, st.status).canAct || engaged(save, c.id) || pinnedNow(st) || save.squeezing.includes(c.id) || Math.random() * 100 >= chance) continue;
        const exits = zone.rooms.find(r => r.id === st.roomId)?.exits || [];
        if (!exits.length) continue;
        const ex = exits[Math.floor(Math.random() * exits.length)];
        const to = zone.rooms.find(r => r.id === ex.to);
        if (!to) continue;
        const from = st.roomId;
        st.roomId = to.id; st.pose = 'standing'; st.poseOn = '';
        if (from === proom) events.push(`${c.name} leaves for the ${to.name}.`);
        else if (to.id === proom) events.push(`${c.name} comes in.`);
      }
    }
    return events;
  }

  // ---------------------------------------------------------------- LLM
  async function llm(systemPrompt, prompt, maxTokens, temperature = 0.85) {
    const r = await llmService.generate({ systemPrompt, prompt, settings: { ...llmSettings(), maxTokens, temperature, trimIncompleteSentences: false, streaming: false } });
    return String(r?.text || '').trim();
  }
  // Partial text of the reply being written, per playthrough (the page polls it), and stop requests.
  const liveText = new Map(); // save id → story reply, `${id}:me` → the line being written for the player
  const doing = new Map();    // save id → what the AI is busy with, shown above the text box
  // What of a half-written reply can be shown: no ACTION line, nothing from OPTIONS on.
  const visiblePart = (t) => (/^\s*\**A(?:C(?:T(?:I(?:O(?:N[^\n]*)?)?)?)?)?$/i.test(t) ? '' : t.replace(/^\s*\**ACTION\**[^\n]*\n?/i, '').split(OPTIONS_AT)[0].trim());
  async function llmLive(save, systemPrompt, prompt, maxTokens, key = save.id) {
    const s = { ...llmSettings(), maxTokens, temperature: 0.85, trimIncompleteSentences: false };
    if (stopped.has(save.id)) throw new Error('Stopped.'); // pressed while a recap or memory was being written
    try {
      const r = s.streaming && llmService.generateStream
        ? await llmService.generateStream({ systemPrompt, prompt, settings: s, onToken: (tok, full) => { if (typeof full === 'string') liveText.set(key, visiblePart(full)); } })
        : await llmService.generate({ systemPrompt, prompt, settings: { ...s, streaming: false } });
      if (stopped.has(save.id)) throw new Error('stopped');
      return String(r?.text || '').trim();
    } catch (e) {
      throw new Error(stopped.has(save.id) ? 'Stopped.' : `The AI didn't answer: ${e.message}`);
    } finally { liveText.delete(key); }
  }
  // pumps = emergency stop: nothing in the action under way may switch one back on.
  function stop(save, { pumps = false } = {}) { stopped.add(save.id); if (pumps) halted.add(save.id); }
  const clearStop = (save) => { stopped.delete(save.id); halted.delete(save.id); };

  // The AI's option lines → what the buttons do.
  const AGAINST = 'something that goes AGAINST where this is heading, so the player can change it: refuse, stop it, turn the tables, bring up something unrelated, or do something nobody here expects. A "line in quotes" to say, or a command to do. The two must differ, and neither may just agree more slowly or tease';
  // Calling, sending or going somewhere: the AI's wording must at least name the person or place, or ours is used.
  const honest = (a, text) => !['call', 'dismiss', 'goWith'].includes(a.action.type) || (a.label.match(/\b[A-Z][a-z]{2,}/g) || []).slice(1).some(w => text.includes(w));
  function readOptions(world, menu, text) {
    const options = [];
      for (const line of text.split('\n')) {
        const m = line.match(/^\s*[-*\d.)]*\s*(A\d+|S|D|T)\s*[|:–-]\s*(.+)$/i);
        if (!m) continue;
        // T = going against where the story is heading: a spoken line or a deed, kept apart so there is always room for it.
        const turn = m[1].toUpperCase() === 'T';
        if (options.filter(o => !!o.turn === turn).length >= (turn ? 2 : 4)) continue;
        const code = turn ? (/^\s*["“]/.test(m[2]) ? 'S' : 'D') : m[1].toUpperCase();
        const mark = turn ? { turn: true } : {};
        if (code === 'S') {
          const say = clip(m[2].replace(/^["“]|["”]$/g, ''), 160);
          if (say) options.push({ label: `“${say}”`, say, ...mark });
        } else if (code === 'D') {
          // Gear is never a free-text deed: only the engine moves it.
          const deed = clip(m[2].split(/(?<!\b(?:Dr|Mr|Mrs|Ms|Prof|St)\.)(?<=[.!?])\s+/)[0].replace(/[*"“”]/g, '').replace(/^(?:you|i)\s+/i, '').replace(/[.\s]+$/, ''), 120);
          const gear = new RegExp(`\\b(?:nozzle|tube|hose|pump|bulb|valve|${world.items.map(i => i.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})s?\\b`, 'i');
          if (deed && !gear.test(deed)) options.push({ label: deed[0].toUpperCase() + deed.slice(1), say: `*I ${deed[0].toLowerCase()}${deed.slice(1).replace(/\byou['’]re\b|\byou are\b/gi, "I'm").replace(/\byou(['’](?:ve|ll|d))\b/gi, 'I$1').replace(/\byourself\b/gi, 'myself').replace(/\byour\b/gi, 'my').replace(/\byou\b/gi, 'me')}.*`, ...mark });
        } else {
          const a = menu.find(x => x.id.toLowerCase() === m[1].toLowerCase());
          if (a && !options.some(o => o.actionId === a.id)) options.push({ label: (honest(a, m[2]) && clip(m[2].replace(/★\s*/g, ''), 110)) || a.label.replace(/★\s*/g, ''), action: a.action, actionId: a.id });
        }
      }
    return [...options.filter(o => !o.turn), ...options.filter(o => o.turn)];
  }
  const stuckNote = (save, P) => (pinnedNow(save.chars[P.id]) ? `${P.name} is restrained (${save.chars[P.id].restraint}) and stays exactly there: never suggest standing, walking, leaving, following or changing position. Talking, reacting, resisting or asking to be freed is fine. ` : '');
  // A reply that came without suggestions gets a short follow-up asking just for them.
  async function suggest(zone, world, save) {
    const ia = save.interaction;
    const P = person(zone, save.activePersonaId);
    if (!ia || !P || save.pendingChoice || save.chars[P.id]?.status === 'dead') return false;
    const lines = talkLines(save, ia);
    const last = lines[lines.length - 1];
    if (!last || last.kind === 'speech') return false;
    // There, but without a way to change direction: ask for just those, once per reply.
    if (ia.options?.length) {
      const id = last.id;
      if (last.kind !== 'narration' || ia.options.some(o => o.turn) || ia.turnAsked === id) return false;
      ia.turnAsked = id;
      doing.set(save.id, 'Thinking of suggestions');
      const t = await llm(`You suggest how ${P.name}, the player, could change where a roleplay between adults is heading. ${stuckNote(save, P)}Write exactly 2 lines and nothing else.`,
        `${lines.slice(-4).map(asLine).join('\n\n').slice(-3500)}\n\nEach line is: T | ${AGAINST}\nLines:`, 120, 0.9);
      ia.options = [...ia.options, ...doable(zone, world, save, readOptions(world, [], t).filter(o => o.turn))];
      return true;
    }
    const menu = actionMenu(zone, world, save);
    doing.set(save.id, 'Thinking of suggestions');
    const out = await llm(`You suggest what ${P.name}, the player, could do next in a roleplay between adults. ${stuckNote(save, P)}Write 4 or 5 lines and nothing else.`,
      `${lines.slice(-4).map(asLine).join('\n\n').slice(-3500)}\n\n${menu.length ? `Real actions:\n${menu.map(m => `${m.id}: ${m.label}`).join('\n')}\n\n` : ''}Each line is one of:\n${menu.length ? 'A<number> | short label (a real action from the list)\n' : ''}S | "a short line ${P.name} could say"\nD | something small ${P.name} could do, written as a command\nT | ${AGAINST}\nAlways end with exactly 2 T lines. Follow from the last lines and never repeat what was already said.${roleOf(P) === 'receives' ? ` ${P.name} never handles equipment.` : ''}`, 160, 0.7);
    ia.turnAsked = last.id;
    ia.options = doable(zone, world, save, readOptions(world, menu, out));
    return ia.options.length > 0;
  }
  // Suggested actions that can't be done any more leave the list.
  function dropStale(zone, world, save) {
    const ia = save.interaction;
    if (!ia?.options?.length) return;
    ia.options = doable(zone, world, save, ia.options);
  }
  // Legal actions the LLM may suggest during an interaction (ids are stable for this turn only).
  // Which side of the equipment the player is on (set per persona in the editor; default: receiving).
  const roleOf = (P) => (['gives', 'both'].includes(P?.role) ? P.role : 'receives');
  // Only what fits that side is suggested. Someone on the receiving end never gets "fit the bulb" or
  // "squeeze the nurse": the others handle the gear (npcMenu). Typing it or using the panels still works.
  function actionMenu(zone, world, save) {
    const pid = save.activePersonaId;
    const pst = save.chars[pid];
    const P = person(zone, pid);
    const ia = save.interaction;
    if (!ia || !pst || !P) return []; // the conversation ended meanwhile
    const role = roleOf(P);
    const out = [];
    const who = [pid, ...ia.members].filter(id => person(zone, id) && save.chars[id] && stateOf(world, save.chars[id].status).meet && save.chars[id].roomId === pst.roomId);
    for (const id of who) {
      const c = person(zone, id);
      const st = save.chars[id];
      const nm = id === pid ? `${P.name} (self)` : c.name;
      const mine = role === 'both' || (role === 'gives' && id !== pid); // may I handle gear on this person?
      if (mine) for (const inst of pst.inventory) {
        for (const t of validTargets(world, st.equipped, inst.itemId).slice(0, 2)) {
          const where = t.slot ? slotName(world, t.slot) : `on ${inm(world, st.equipped.find(e => e.id === t.item))}`;
          out.push({ label: `Fit ${inm(world, inst)} to ${nm} — ${where}`, action: { type: 'equip', charId: id, instId: inst.id, on: t } });
        }
      }
      for (const e of st.equipped) {
        const it = itemOf(world, e.itemId);
        if (mine && it?.pump && it.pumpKind !== 'manual') out.push({ label: `${save.running.includes(e.id) ? 'Stop' : 'Start'} ${theN(world, e)} on ${nm}`, action: { type: 'pump', charId: id, instId: e.id, on: !save.running.includes(e.id) } });
        if (it?.pump && it.pumpKind === 'manual') {
          const n = (Number(it.ccPerUse) || 40) >= 100 ? 2 : 5;
          if (mine) out.push({ label: `Work ${theN(world, e)} into ${nm} ×${n}`, action: { type: 'manual', charId: id, instId: e.id, count: n } });
          // Characters who act on their own decide this themselves.
          if (id === pid && role !== 'gives' && (role === 'both' || !zone.npcActions)) for (const mId of ia.members) {
            if (save.chars[mId] && stateOf(world, save.chars[mId].status).canAct) out.push({ label: `Let ${person(zone, mId).name} work ${theN(world, e)} into you ×${n}`, action: { type: 'manual', charId: id, instId: e.id, count: n, by: mId } });
          }
        }
        if (mine) out.push({ label: `Remove ${inm(world, e)} from ${nm}`, action: { type: 'unequip', charId: id, instId: e.id } });
      }
      if (mine && id !== pid) out.push({ label: `${save.squeezing.includes(id) ? 'Stop squeezing' : 'Squeeze'} ${c.name}`, action: { type: 'squeeze', charId: id, on: !save.squeezing.includes(id) } });
    }
    const extra = [
      ...offers(zone, world, save).map(r => ({ label: `★ ${sub(r.when.idea, null, P)}`, action: { type: 'offer', ruleId: r.id } })),
      ...(ia.ixId ? [] : (zone.rooms.find(r => r.id === pst.roomId)?.exits || []).flatMap(x => guides(world, save, ia, ia.members).slice(0, 1).map(id => ({ label: `Go with ${person(zone, id).name} to the ${roomName(zone, x.to)}`, action: { type: 'goWith', charId: id, exitId: x.id } })))).slice(0, 6),
      ...live(zone).filter(c => canCall(zone, world, save, pid, c)).slice(0, 4).map(c => ({ label: `Ask for ${c.name} to come in`, action: { type: 'call', charId: c.id } })),
      ...live(zone).filter(c => canSend(zone, world, save, c)).slice(0, 4).map(c => ({ label: `Send ${c.name} back to the ${roomName(zone, save.chars[c.id].calledFrom)}`, action: { type: 'dismiss', charId: c.id } }))];
    return [...extra, ...out].filter(x => !heldBack(save, x.action)).slice(0, 40).map((x, i) => ({ ...x, id: `A${i + 1}` }));
  }

  function peopleBlock(zone, world, save, ids, rec = {}, texts = {}) {
    const P = person(zone, save.activePersonaId);
    return ids.map(id => {
      const c = played(person(zone, id));
      const st = save.chars[id];
      const mem = (rec[id] || []).map(e => `- ${memLine(zone, e)}`).join('\n');
      // Until the story sets an outfit, a persona wears their library Default outfit.
      const outfit = st.outfit || (c.kind === 'persona' ? String(libraryPersona(c)?.defaultOutfit || '').trim() : '');
      return [
        `### ${c.name}${id === save.activePersonaId ? ' (the player — "you")' : ''}${c.gender ? `, ${c.gender}` : ''}`,
        texts[id]?.desc ?? clip(sub(c.description, c, P), 900),
        (texts[id]?.pers ?? (c.personality ? clip(sub(c.personality, c, P), 300) : '')) ? `Personality: ${texts[id]?.pers ?? clip(sub(c.personality, c, P), 300)}` : '',
        `Status: ${stateOf(world, st.status).name.toLowerCase()}, ${poseText(zone, world, st)}${st.muted ? ' — MUTED: cannot speak, no dialogue at all (only sounds and body language)' : ''}`,
        (() => {
          const pts = points(world, save, id);
          const over = st.capacity > 100 + (Number(c.burstMod) || 0);
          const signs = over && !st.burst ? signsFor(world, pts) : [];
          return `Belly: ${Math.round(st.capacity)}% full${over ? ` (OVER capacity — ${pts}/${zone.burst?.points ?? 5} burst points)` : ''}${save.squeezing.includes(id) ? ', being squeezed' : ''}${st.burst ? ', HAS BURST' : ''}${!st.burst && painFor(c, st).n ? `. Pain: ${painFor(c, st).label} (${painFor(c, st).n} of 10)` : ''}${st.capacity > 0 && fluids[st.inside] ? `\nInside: ${fluids[st.inside].feel}` : ''}${signs.length ? `\nVisible signs: ${signs.join('; ')}` : ''}`;
        })(),
        [st.emotion && `Feeling: ${st.emotion}`, outfit && `Wearing: ${outfit}`, st.restraint && `Restrained: ${st.restraint}${pinnedNow(st) ? ' (cannot get up, walk or leave)' : ''}`, c.kind === 'char' && P && attitudeOf(save, c) && `Attitude to ${P.name}: ${attitudeOf(save, c)}`].filter(Boolean).join(' · '),
        `Gear attached: ${describeLoadout(zone, world, save, id)}`,
        st.activity ? `Was (already told, don't describe it again): ${st.activity}` : '',
        mem ? `Remembers:\n${mem}` : '',
      ].filter(Boolean).join('\n');
    }).join('\n\n');
  }

  // ---- Characters acting on their own (zone.npcActions on + person.initiative !== false).
  // Legal moves for each scene member who can act; the AI may pick ONE per reply, and the engine
  // applies it (same rules as the player's moves, incl. the real pump when aimed at the persona).
  // Where a character can get gear for the player: their own things, what lies or stands in the room,
  // and (when the player is on the receiving end) what the player carries.
  function gearFor(save, aId, tId, role) {
    const pid = save.activePersonaId;
    const own = save.chars[aId].inventory.map(inst => ({ inst, from: save.chars[aId].inventory }));
    if (tId !== pid || role === 'gives') return own;
    const floor = save.ground[save.chars[aId].roomId] || [];
    const theirs = save.chars[pid].inventory;
    return [...own, ...theirs.map(inst => ({ inst, from: theirs })), ...floor.map(inst => ({ inst, from: floor }))];
  }
  // A scene has an order: arrive and talk, then prepare, then fit, then pump. Nobody starts on the
  // player's gear in the first exchanges unless the player says to go ahead.
  const GO_AHEAD = /\b(ready|go ahead|do it|let'?s (?:do|go|start|begin)|start|begin|fit|insert|plug|hook (?:me|it) up|put (?:it|that|the \w+) in|(?:fill|pump|inflate) me)\b/i;
  function warmedUp(save, event) {
    const pid = save.activePersonaId; const ia = save.interaction;
    if (save.chars[pid].equipped.some(e => !e.worn) || GO_AHEAD.test(String(event || '').replace(/[’]/g, "'"))) return true;
    return talkLines(save, ia).filter(l => l.kind === 'speech').length >= 3;
  }
  function npcMenu(zone, world, save, event = '', opts = {}) {
    const ia = save.interaction;
    if (!zone.npcActions || !ia) return [];
    const pid = save.activePersonaId;
    const room = save.chars[pid]?.roomId;
    const role = roleOf(person(zone, pid));
    const warm = warmedUp(save, event);
    const inScene = [pid, ...ia.members].filter(id => person(zone, id) && save.chars[id]?.roomId === room && stateOf(world, save.chars[id].status).meet);
    const out = [];
    for (const aId of ia.members) {
      const A = person(zone, aId); const ast = save.chars[aId];
      if (!A || A.initiative === false || !ast || !stateOf(world, ast.status).canAct || ast.roomId !== room) continue;
      for (const tId of inScene) {
        const T = person(zone, tId); const tst = save.chars[tId];
        if (tId !== aId && isPinned(ast.restraint)) continue; // strapped down: can only do things to themself
        if (tId === pid && role === 'gives') continue; // the player works on them, not the other way round
        const tn = tId === pid ? `${T.name} (the player)` : tId === aId ? 'themself' : T.name;
        const early = tId === pid && !warm;
        if (!early && (tId !== aId || tst.equipped.length)) { // staff don't start wearing their own stock
          const seen = new Set();
          for (const { inst } of gearFor(save, aId, tId, role)) for (const t of validTargets(world, tst.equipped, inst.itemId).slice(0, 1)) {
            const label = `${A.name} ${itemOf(world, inst.itemId)?.stationary ? 'runs the hose from' : 'fits'} ${theN(world, inst)} to ${tn}`;
            if (seen.has(label)) continue;
            seen.add(label);
            out.push({ label, action: { type: 'fit', actor: aId, charId: tId, instId: inst.id, on: t } });
          }
        }
        for (const e of tst.equipped) {
          const it = itemOf(world, e.itemId);
          if (early && !save.running.includes(e.id)) continue;
          if (it?.pump && it.pumpKind !== 'manual') out.push({ label: `${A.name} ${save.running.includes(e.id) ? 'switches off' : 'switches on'} ${theN(world, e)} on ${tn}`, action: { type: 'pump', actor: aId, charId: tId, instId: e.id, on: !save.running.includes(e.id) } });
          if (it?.pump && it.pumpKind === 'manual') { const n = (Number(it.ccPerUse) || 40) >= 100 ? 2 : 5; out.push({ label: `${A.name} works ${theN(world, e)} into ${tn} ×${n}`, action: { type: 'manual', actor: aId, charId: tId, instId: e.id, count: n } }); }
        }
        if (tId !== aId && !save.squeezing.includes(tId)) out.push({ label: `${A.name} squeezes ${tn}'s belly`, action: { type: 'squeeze', actor: aId, charId: tId, on: true } });
        if (tId !== aId && save.squeezing.includes(tId)) out.push({ label: `${A.name} stops squeezing ${tn}`, action: { type: 'squeeze', actor: aId, charId: tId, on: false } });
      }
    }
    // Fetching somebody, or sending them back: one line per person, by whoever here may do it.
    const callers = ia.members.map(id => person(zone, id)).filter(A => A && A.initiative !== false && save.chars[A.id]?.roomId === room && stateOf(world, save.chars[A.id].status).canAct);
    const calls = live(zone).flatMap(c => {
      const A = callers.find(x => canCall(zone, world, save, x.id, c));
      if (A) return [{ label: `${A.name} calls ${c.name} in from the ${roomName(zone, save.chars[c.id].roomId)} (${c.name} walks in at the end of your reply)`, action: { type: 'call', actor: A.id, charId: c.id } }];
      const B = canSend(zone, world, save, c) && callers.find(x => x.id !== c.id && (c.callBy === 'anyone' || c.callBy === x.id));
      return B ? [{ label: `${B.name} sends ${c.name} back to the ${roomName(zone, save.chars[c.id].calledFrom)}`, action: { type: 'dismiss', actor: B.id, charId: c.id } }] : [];
    }).slice(0, 6);
    // Taking the player to another room. Never while either is restrained, or in the middle of a named interaction.
    const P = person(zone, pid);
    const leads = opts.arrived || ia.ixId || pinnedNow(save.chars[pid]) ? [] : (zone.rooms.find(r => r.id === room)?.exits || []).flatMap(x => guides(world, save, ia, callers.map(A => A.id)).slice(0, 1).map(id => person(zone, id))
      .map(A => ({ label: `${A.name} takes ${P.name} (the player) to the ${roomName(zone, x.to)} (pick this NOW if the player agreed to go, asked to, or chose something that happens there: don't keep talking about going; end your reply as they leave)`, action: { type: 'lead', actor: A.id, charId: pid, exitId: x.id } }))).slice(0, 6);
    calls.push(...leads);
    return [...out.slice(0, 30 - calls.length), ...calls].map((x, i) => ({ ...x, id: `N${i + 1}` }));
  }
  function npcApply(zone, world, save, a) {
    const A = person(zone, a.actor); const T = person(zone, a.charId);
    if (!A || !T) return null;
    const ast = save.chars[A.id]; const tst = save.chars[T.id];
    const pid = save.activePersonaId;
    const tn = T.id === pid ? T.name : T.id === A.id ? 'themself' : T.name;
    switch (a.type) {
      case 'fit': {
        const g = gearFor(save, A.id, T.id, roleOf(person(zone, pid))).find(x => x.inst.id === a.instId);
        if (!g || !validTargets(world, tst.equipped, g.inst.itemId).some(t => (t.slot && t.slot === a.on?.slot) || (t.item && t.item === a.on?.item))) return null;
        g.from.splice(g.from.indexOf(g.inst), 1);
        const fixed = !!itemOf(world, g.inst.itemId)?.stationary;
        const hand = itemOf(world, g.inst.itemId)?.pumpKind === 'manual' && T.id === pid ? { heldBy: A.id } : {};
        tst.equipped.push({ ...g.inst, on: a.on, ...hand, ...(fixed ? { fixedIn: ast.roomId } : {}) });
        return fixed ? `${A.name} runs the hose from ${theN(world, g.inst)} to ${tn}.` : `${A.name} fits ${theN(world, g.inst)} to ${tn}.`;
      }
      case 'pump': {
        const e = tst.equipped.find(x => x.id === a.instId); const it = e && itemOf(world, e.itemId);
        if (!it?.pump || it.pumpKind === 'manual') return null;
        save.running = a.on ? [...new Set([...save.running, e.id])] : save.running.filter(x => x !== e.id);
        if (a.on && it.realDevice && isPlayed(save, T)) realOn(save);
        if (!a.on && T.id === pid) stopRealPumpIfIdle(world, save);
        return `${A.name} ${a.on ? 'switches on' : 'switches off'} ${theN(world, e)} on ${tn}.`;
      }
      case 'manual': {
        const e = tst.equipped.find(x => x.id === a.instId); const it = e && itemOf(world, e.itemId);
        if (!it || it.pumpKind !== 'manual') return null;
        e.heldBy = A.id;
        const count = Math.max(1, Math.min(50, Number(a.count) || 1));
        const cc = count * (Number(it.ccPerUse) || 40);
        const pct = Math.round((cc / volumeOf(T)) * 1000) / 10;
        filledBy(world, tst, e);
        tst.capacity = Math.round((tst.capacity + pct) * 10) / 10;
        const cal = Number(realPumpInfo().calibrationTime) || 0;
        if (isPlayed(save, T) && cal > 0 && it.realDevice !== false) realPump(true, realSecs(cc, cal)).catch(() => {});
        return `${A.name} works ${theN(world, e)} into ${tn} — ${count}× (${cc}cc, +${pct}%).`;
      }
      case 'call': {
        if (!canCall(zone, world, save, A.id, T)) return null;
        const from = roomName(zone, tst.roomId);
        comeIn(save, T.id);
        return `${T.name} comes in from the ${from}.`;
      }
      case 'dismiss':
        if (!canSend(zone, world, save, T)) return null;
        goBack(save, T.id);
        return `${T.name} goes back to the ${roomName(zone, tst.roomId)}.`;
      case 'squeeze':
        save.squeezing = a.on ? [...new Set([...save.squeezing, T.id])] : save.squeezing.filter(x => x !== T.id);
        return a.on ? `${A.name} starts squeezing ${tn}'s belly.` : `${A.name} stops squeezing ${tn}.`;
      default: return null;
    }
  }

  // ---- Scene tracker: after each narration, ONE short low-temp call reads it and reports only
  // clear changes to the people in the scene. The engine applies them (validated), so the sidebar,
  // later prompts, rules (state changes fire events) and scene summaries all follow the story.
  // Never touches items, pumps, fullness, rooms or death — those stay engine-only.
  const TRACK_EMOTIONS = ['neutral', 'happy', 'excited', 'aroused', 'horny', 'loving', 'submissive', 'dominant', 'shy', 'embarrassed',
    'confused', 'curious', 'playful', 'mischievous', 'defiant', 'bratty', 'eager', 'reluctant', 'resigned', 'stoic', 'desperate',
    'panicked', 'frightened', 'nervous', 'anxious', 'angry', 'sad', 'fearful', 'pained', 'overwhelmed', 'blissful', 'smug', 'dazed'];
  async function trackScene(zone, world, save, reply, msgId = '') {
    const ia = save.interaction;
    const pid = save.activePersonaId;
    const ids = [pid, ...ia.members].filter(id => person(zone, id) && save.chars[id] && !save.chars[id].burst);
    const room = zone.rooms.find(r => r.id === ia.roomId);
    const furn = room?.furniture || [];
    const states = world.states.filter(s => s.id !== 'dead' && (!s.owner || ids.includes(s.owner)));
    const lines = ids.map(id => {
      const st = save.chars[id];
      return `- ${person(zone, id).name}: state=${stateOf(world, st.status).name}; pose=${poseText(zone, world, st)}; emotion=${st.emotion || 'unknown'}; outfit=${wearing(person(zone, id), st) || 'unknown'}; restraint=${st.restraint || 'none'}; doing=${st.activity || 'unknown'}${id === pid ? '' : `; attitude=${attitudeOf(save, person(zone, id)) || 'unknown'}`}`;
    }).join('\n');
    const open = memory.openPromises(save, ids);
    const undressed = ids.filter(id => !wearing(person(zone, id), save.chars[id]));
    // What the player wrote since the reply before this one: undressing or sitting down in your own
    // words counts, even when the answer never mentions it.
    const P = person(zone, pid);
    const at = save.log.findIndex(l => l.id === msgId);
    const mine = [];
    for (let i = (at < 0 ? save.log.length : at) - 1; i >= 0 && mine.length < 4 && save.log[i].kind !== 'narration'; i--) {
      const l = save.log[i];
      if (l.kind === 'speech' && l.who === P?.name) mine.unshift(clip(l.text, 1200));
    }
    const isPromise = (v) => /\b(promis|bet|wager|deal|dare|owe|swear|vow|agree|bargain|if\b.*\b(then|you'?ll|i'?ll))/i.test(v);
    const keep = (v, who) => !!memory.add(save, { kind: isPromise(v) ? 'promise' : 'fact', text: v, who, roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id, msgId });
    const out = await llm('You track the state of a roleplay scene: bodies, clothes, restraints, feelings, and any promise, bet or deal someone makes. Report ONLY what the latest part of the story clearly states. Never guess. Output only lines in the required format.',
      `People: ${ids.map(id => person(zone, id).name).join(', ')}
Current state:
${lines}
Poses: ${world.poses.map(p => p.name).join(', ')}
Furniture here: ${furn.length ? furn.map(f => f.name).join(', ') : 'none'}
States: ${states.map(s => s.name).join(', ')}
Emotions: ${TRACK_EMOTIONS.join(', ')}
${open.length ? `Open promises/bets:\n${open.map((e, i) => `P${i + 1}: ${e.text}`).join('\n')}\n` : ''}
${mine.length ? `${P.name} wrote:
"""
${mine.join('\n')}
"""
What ${P.name} writes about their own body and clothes happened. What ${P.name} writes doing to someone else happened too, unless the reply contradicts it.

` : ''}Latest reply:
"""
${clip(reply, 3000)}
"""

FIRST check the story threads — these matter most and are easy to miss:
- Did anyone make a bet, promise, deal, dare or threat? → Name | remember | the bet in one sentence with names and stakes
- Did something happen that matters BEYOND this room (an explosion, a breakdown, news, someone setting off to do something elsewhere)? → Name | zone | what happened, one sentence
THEN the people's state. For each clear change write one line: Name | field | value
fields: pose (one pose from the list, optionally "on <furniture>" — e.g. "lying on Massage table"), state (one state from the list), emotion (one word from the list), outfit (every piece of CLOTHING they still have on, comma-separated, or "nude"; never pumps, nozzles or other fitted gear), restraint (straps, cuffs, ropes or similar that tie them down, or "none"; never fitted gear, never somebody's hands), doing (what they are doing now, under 8 words), attitude (how they now feel about ${P?.name || 'the player'} OVERALL, only when this clearly shifts it; never for ${P?.name || 'the player'}; one of: ${ATTITUDES.join(', ')}), zone (something that happened here that MATTERS BEYOND THIS ROOM — news others would hear, a change that affects other rooms or a later plan, e.g. "the main valve burst and the baths are flooding" or "Luna is now hunting for Sam"; as one short sentence with names), remember (a promise, bet, deal, dare or secret made in this reply that matters later, as one short sentence with names — e.g. "Rena promised Sam a free session if Sam reaches 120%")
${open.length ? 'When the reply settles an open promise/bet (kept, broken, won, lost, called off), write: resolved | P<number>\n' : ''}${undressed.length ? `Outfit still unknown: ${undressed.map(id => person(zone, id).name).join(', ')}. Give their outfit line now if the reply, or their description here, says what they wear; otherwise leave it out.\n${undressed.map(id => `${person(zone, id).name}: ${clip(sub(person(zone, id).description, person(zone, id), P), 500)}`).join('\n')}\n` : ''}If nothing changed, write exactly: NONE
Lines:`, 260, 0.2);
    if (!out || /^none\b/i.test(out)) return [];
    const said = `${mine.join('\n')}\n${reply}`.toLowerCase();
    const byName = (n) => {
      const k = String(n || '').replace(/[*"]/g, '').trim().toLowerCase();
      return ids.find(id => { const nm = person(zone, id).name.toLowerCase(); return nm === k || nm.split(' ')[0] === k; }) || null;
    };
    const named = (id) => id === pid || said.includes(person(zone, id).name.toLowerCase().split(' ')[0]);
    const lc = (x) => String(x || '').toLowerCase();
    const changes = []; const quiet = []; // quiet: already on the name lines and cards, so no note
    for (const line of out.split('\n')) {
      const parts = line.replace(/^[-*•\s]+/, '').split('|').map(x => x.trim());
      // Thread lines under a name that isn't a person here ("General | zone | …") → shorthand form.
      if (parts.length >= 3 && /^(zone|remember)$/i.test(parts[1]) && !byName(parts[0])) parts.splice(0, 1);
      if (parts.length >= 2 && /^remember$/i.test(parts[0])) { // "remember | fact" with no name → everyone in the scene
        const v = clip(parts.slice(1).join('|').trim(), 200);
        if (!v) continue;
        if (keep(v, ids)) changes.push(`${isPromise(v) ? '🤝' : 'remembered:'} ${v}`);
        continue;
      }
      if (parts.length >= 2 && /^zone$/i.test(parts[0])) {
        const v = clip(parts.slice(1).join('|').trim(), 220);
        if (v && memory.add(save, { kind: 'fact', scope: 'zone', text: v, who: ids, roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id, msgId })) changes.push(`🌐 ${v}`);
        continue;
      }
      if (parts.length >= 2 && /^resolved$/i.test(parts[0])) {
        for (const ref of parts.slice(1).join(',').split(/[,\s]+/)) { const pr = open[Number(String(ref).replace(/\D/g, '')) - 1]; if (pr && memory.resolve(save, pr.id, msgId)) changes.push(`settled: ${pr.text}`); }
        continue;
      }
      if (parts.length < 3) continue;
      const id = byName(parts[0]);
      const field = lc(parts[1]).replace(/[^a-z]/g, '');
      const val = parts.slice(2).join('|').trim().replace(/^["']|["'.]$/g, '');
      if (!id || !val || /^(unknown|unchanged|same)$/i.test(val) || !named(id)) continue;
      const st = save.chars[id]; const nm = person(zone, id).name;
      if (field === 'pose') {
        const m = val.match(/^(.*?)(?:\s+(?:on|onto|in|at|against|over)\s+(?:the\s+|a\s+)?(.+))?$/i);
        const po = world.poses.find(p => lc(p.name) === lc(m?.[1]) || lc(p.id) === lc(m?.[1])) || world.poses.find(p => lc(val).startsWith(lc(p.name)));
        if (!po) continue;
        const fname = lc(m?.[2]);
        const f = fname ? furn.find(x => lc(x.name) === fname || fname.includes(lc(x.name)) || lc(x.name).includes(fname)) : null;
        const on = f ? f.id : '';
        if (po.id === st.pose && on === (st.poseOn || '')) continue;
        st.pose = po.id; st.poseOn = on;
        quiet.push(`${nm}: ${poseText(zone, world, st)}`);
      } else if (field === 'state') {
        const s = states.find(x => lc(x.name) === lc(val) || lc(x.id) === lc(val));
        if (!s || s.id === st.status) continue;
        st.status = s.id;
        if (!stateOf(world, s.id).canAct) { save.squeezing = save.squeezing.filter(x => x !== id); }
        changes.push(`${nm}: ${s.name.toLowerCase()}`);
      } else if (field === 'emotion') {
        const v = lc(val).split(/[\s,]/)[0];
        if (!TRACK_EMOTIONS.includes(v) || v === st.emotion) continue;
        st.emotion = v; quiet.push(`${nm}: ${v}`);
      } else if (field === 'outfit') {
        const v = /^(nothing|naked|bare|nude)\b(?!-)/i.test(val) ? 'nude' : clip(val, 160);
        if (lc(v) === lc(st.outfit)) continue;
        st.outfit = v; quiet.push(`${nm}: ${v === 'nude' ? 'nude' : `wearing ${v}`}`);
      } else if (field === 'restraint') {
        const v = /^(none|free|no|nothing|unrestrained|released)$/i.test(val) ? '' : clip(val, 160);
        if (v === (st.restraint || '')) continue;
        if (v && !TIES.test(v)) continue; // a fitted nozzle or a firm hand is not a restraint
        st.restraint = v; st.struggles = 0; changes.push(`${nm}: ${v ? `restrained — ${v}` : 'free'}`);
      } else if (field === 'attitude') {
        const c = person(zone, id);
        if (c.kind !== 'char') continue;
        const cur = attitudeOf(save, c);
        const v = stepAttitude(cur, val);
        if (!v || v === cur) continue;
        setAtt(save, id, v); if (cur || v !== 'neutral') changes.push(`${nm}: ${v} towards ${P?.name || 'you'}`);
      } else if (field === 'doing') {
        const v = clip(val, 80);
        if (lc(v) === lc(st.activity)) continue;
        st.activity = v; // quiet: shows on their card, not worth a note
      } else if (field === 'zone') {
        const v = clip(val, 220);
        if (memory.add(save, { kind: 'fact', scope: 'zone', text: v, who: ids, roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id, msgId })) changes.push(`🌐 ${v}`);
      } else if (field === 'remember') {
        const v = clip(val, 200);
        if (keep(v, isPromise(v) ? ids : [id])) changes.push(isPromise(v) ? `🤝 ${v}` : `${nm} remembers: ${v}`);
      }
    }
    if (changes.length || quiet.length) console.log(`[ZoneTrack] ${[...quiet, ...changes].join(' | ')}`);
    return changes;
  }

  // The zone chronicle: a short running storyline of zone-level events, refreshed when 2+ new ones
  // have piled up. Rides every scene prompt in every room, so threads tie together across rooms.
  async function updateChronicle(zone, save) {
    // Short list → the events themselves, verbatim (nothing to hallucinate). Once there are more than
    // KEEP, the oldest get compressed into a strict recap, and the newest KEEP stay word for word.
    const KEEP = 8;
    const ch = save.chronicle || { recap: '', recapTs: 0 };
    const where = (e) => zone.rooms.find(r => r.id === e.roomId)?.name || 'somewhere';
    const all = memory.zoneSince(save, ch.recapTs);
    if (all.length > KEEP + 4) {
      const old = all.slice(0, all.length - KEEP);
      try {
        const out = await llm('You compress a list of events from an interactive roleplay into a short storyline. Use ONLY facts in the list and the previous storyline — add no detail, cause, consequence or reaction that is not written there. Names, not pronouns. Past tense.',
          `${ch.recap ? `Storyline so far:\n${ch.recap}\n\n` : ''}Events to add:\n${old.map(e => `- (turn ${e.turn}, ${where(e)}) ${e.text}`).join('\n')}\n\nUpdated storyline, at most 5 sentences:`, 220, 0.2);
        if (out) { ch.recap = clip(out, 1400); ch.recapTs = old[old.length - 1].ts; }
      } catch (e) { /* keep listing them verbatim */ }
    }
    const recent = memory.zoneSince(save, ch.recapTs);
    ch.text = [ch.recap, ...recent.map(e => `- (turn ${e.turn}, ${where(e)}) ${e.text}`)].filter(Boolean).join('\n');
    save.chronicle = ch;
  }

  // opts: ia (a closed conversation being rerolled), entry (the reply to reroll), textOnly (rewrite the
  // words, touch no state), target (who answers), guidance (the player's direction for this reply).
  async function narrate(zone, world, save, event, opts = {}) {
    const ia = opts.ia || save.interaction;
    const redo = opts.entry || null;
    const stateful = !opts.textOnly;
    const pid = save.activePersonaId;
    const P = person(zone, pid);
    const room = zone.rooms.find(r => r.id === ia.roomId);
    const menu = stateful ? actionMenu(zone, world, save) : [];
    const nmenu = stateful ? npcMenu(zone, world, save, `${event} ${opts.guidance || ''}`, opts) : [];
    const all = talkLines(save, ia);
    const lines = redo ? all.slice(0, Math.max(0, all.findIndex(l => l.id === redo.id))) : all;
    const convo = lines.slice(-14).map(asLine).join('\n\n');
    // Only this room's recent log (other rooms' business reaches the prompt through memory recall instead).
    const recent = save.log.filter(l => l.iaId !== ia.id && (!l.roomId || l.roomId === ia.roomId) && (TALK_KINDS.has(l.kind) || l.kind === 'scene')).slice(-8).map(l => `- ${clip(asLine(l), 300)}`).join('\n');
    // Long conversations: lines that fell out of the window get folded into a running recap.
    const WINDOW = 14;
    const upTo = lines.findIndex(l => l.id === ia.recapTo) + 1;
    if (!redo && lines.length - WINDOW - upTo >= 8) {
      const old = lines.slice(upTo, lines.length - WINDOW).map(asLine).join('\n');
      try {
        const r = await llm('You keep a running recap of a roleplay scene. Concrete, names not pronouns, past tense. Keep every promise, bet, injury, item and change of state.',
          `${ia.recap ? `Recap so far:\n${ia.recap}\n\n` : ''}What happened next:\n${clip(old, 6000)}\n\nWrite the updated recap in at most 6 sentences:`, 260, 0.4);
        if (r) { ia.recap = clip(r, 1500); ia.recapTo = lines[lines.length - WINDOW - 1].id; }
      } catch (e) { /* keep the old recap; try again next reply */ }
    }
    // Long-term memory: per person (relevant + their latest scenes), this room's history, open promises.
    const sceneIds = [pid, ...ia.members];
    const ixName = ia.ixId ? ixOf(zone, ia.ixId)?.ix.name || '' : '';
    const query = [event, ...lines.slice(-3).map(m => m.text), room?.name, ixName, ...sceneIds.map(id => person(zone, id)?.name)].filter(Boolean).join('\n');
    const rec = {}; const used = new Set();
    for (const id of sceneIds) {
      const late = memory.latest(save, { who: id, kinds: ['scene'], limit: 2, excludeIa: ia.id });
      const rel = await memory.recall(save, { query, who: id, roomId: ia.roomId, ixId: ia.ixId, excludeIa: ia.id, limit: 4, skip: new Set(late.map(e => e.id)) });
      rec[id] = [...late, ...rel].sort((a, b) => a.turn - b.turn);
      rec[id].forEach(e => used.add(e.id));
    }
    const roomRec = await memory.recall(save, { query, roomId: ia.roomId, onlyRoom: true, excludeIa: ia.id, kinds: ['scene', 'event', 'fact'], limit: 3, skip: used });
    const promises = memory.openPromises(save, sceneIds);
    // Long authored text: whole when it fits, else its opening + the parts relevant right now (lore RAG).
    const L = (t, n) => lore.fit(t || '', query, n);
    const [zoneTxt, loreTxt, personaTxt, roomTxt] = await Promise.all([
      L(sub(zone.scenario, null, P), 2500), L(sub(zone.lore, null, P), 3000), L(sub(P?.scenario, null, P), 1500), L(sub(room?.subScenario, null, P), 1500)]);
    // The player's call-me, likes and soft/hard limits (looks/background come from the zone's copy).
    const aboutTxt = personaProfile.aboutBlock(libraryPersona(P), P?.name, (t) => sub(t, null, P), { skipLook: true }).trim();
    const texts = {};
    for (const id of sceneIds) {
      const c = played(person(zone, id));
      if (c) texts[id] = { desc: await L(sub(c.description, c, P), 1600), pers: await L(sub(c.personality, c, P), 700) };
    }
    // Zone level: the running chronicle (overarching storyline across rooms) + relevant zone events.
    await updateChronicle(zone, save);
    const zoneRec = (await memory.recall(save, { query, scope: 'zone', excludeIa: ia.id, limit: 4, skip: used })).filter(e => !(save.chronicle?.text || '').includes(e.text)); // not already in the series text
    const system = `You are the narrator of an interactive inflation roleplay. The player is ${P.name}; address them as "you", present tense. ${EMPHASIS_RULE} ` +
      'Write what the other characters say and do in response — vivid, in character, 1–3 short paragraphs. ' +
      'Never move anyone to another room, never add, remove, fit or start any item, and never change how full anyone is: the game engine decides all of that and tells you in WHAT JUST HAPPENED' +
      (nmenu.length ? ' — the one exception is the single CHARACTER ACTION you may choose below, which you must then describe happening. ' : '. ') +
      'Keep things in order: a nozzle, tube, hose or pump is in or on somebody ONLY if their "Gear attached" lists it. If it is not listed, it has not happened yet: never mention it as already there. People meet and talk first, then prepare, then fit gear, then pump. ' +
      ({ receives: `${P.name} is on the receiving end here: the others own the equipment, fit it, work the pumps and decide each step. `, gives: `${P.name} is the one handling the equipment and working on the others. `, both: '' })[roleOf(P)] +
      'The player decides where the story goes. When they refuse, resist, leave a subject or start something else, that really happens and the scene changes with it: characters may object or bargain, but never carry on as if nothing was said. ' +
      'Only the people listed under "People in this scene" are here: nobody else appears, speaks or answers, even if the player talks to them, until someone really calls them in or the player goes to them. ' +
      'Anyone listed as Restrained stays exactly where they are until freed: never write them standing up, walking or being taken anywhere, and never have anyone suggest it. ' +
      'Do not speak or act for the player beyond what they did. Anyone marked MUTED never says a word.' +
      (String(llmSettings().modelNote || '').trim() ? `\n${String(llmSettings().modelNote).trim()}` : '') +
      genderDirective(sceneIds.map(id => person(zone, id)).filter(c => c && c.kind !== 'persona').map(c => c.name), forcedGender(), { name: P.name, pronouns: PRONOUNS[P.gender] || '' }) + bodies(zone, sceneIds);
    const prompt = [
      `# Zone: ${zone.name}\n${zoneTxt}${personaTxt ? `\n\n${personaTxt}` : ''}`,
      loreTxt ? `# Lore (the parts that matter right now)\n${loreTxt}` : '',
      `# Room: ${room?.name}\n${roomTxt}${room?.furniture?.length ? `\nFurniture: ${room.furniture.map(f => f.name + (f.description ? ` (${clip(f.description, 80)})` : '')).join(', ')}` : ''}${groundText(world, save, ia.roomId)}${waysOut(zone, world, save, room)}`,
      `# People in this scene\n${peopleBlock(zone, world, save, sceneIds, rec, texts)}`,
      aboutTxt,
      save.chronicle?.text ? `# The story across ${zone.name} so far (the series)\n${save.chronicle.text}` : '',
      save.books?.[ia.roomId]?.text ? `# The story of ${room?.name || 'this room'} so far (this book, ${save.books[ia.roomId].chapters} chapter${save.books[ia.roomId].chapters === 1 ? '' : 's'}; this scene is chapter ${save.books[ia.roomId].chapters + 1})\n${save.books[ia.roomId].text}` : '',
      zoneRec.length ? `# Elsewhere in ${zone.name} (may tie into this scene)\n${zoneRec.map(e => `- ${memLine(zone, e)}`).join('\n')}` : '',
      promises.length ? `# Open promises & bets (not settled yet — characters remember these)\n${promises.map(e => `- ${memLine(zone, e)}`).join('\n')}` : '',
      roomRec.length ? `# Happened in ${room?.name || 'this room'} before\n${roomRec.map(e => `- ${memLine(zone, e)}`).join('\n')}` : '',
      recent ? `# Earlier in this zone\n${recent}` : '',
      ia.recap ? `# Earlier in this scene\n${ia.recap}` : '',
      convo ? `# This scene so far${ia.recap ? ' (latest)' : ''}\n${convo}` : '',
      `# WHAT JUST HAPPENED\n${event}`,
      ia.members.length ? `# Who answers\n${opts.target && person(zone, opts.target) ? `${person(zone, opts.target).name} answers.` : 'Whoever this concerns answers. Leave everyone else out unless they do or say something NEW: no background mentions of people carrying on as before.'}` : '# Who answers\nNobody else is here: describe the place and the moment.',
      opts.guidance ? `# Direction for this reply (follow it, never quote it)\n${sub(opts.guidance, null, P)}` : '',
      nmenu.length ? `# Things the characters can really do this turn\n${nmenu.map(m => `${m.id}: ${m.label}`).join('\n')}\nIf the player asked a character to do one of these, or it is what that character would naturally do right now, pick it — doing beats talking about doing. Otherwise none.` : '',
      menu.length ? `# Actions the player can take next\n${menu.map(m => `${m.id}: ${m.label}`).join('\n')}` : '',
      `# Your reply\n${nmenu.length ? 'First line: ACTION: N<number> or ACTION: none. Then write' : 'Write'} the narration${nmenu.length ? ' (if you picked an action, show it happening; describe pumps as running only if they are RUNNING or you just switched one on)' : ''}. Then on a new line write OPTIONS: followed by 4–5 lines suggesting what the player might do next. Each line is either`,
      menu.length ? '- A<number> | short label   (one of the actions above, by its id)' : '',
      menu.some(m => m.action.type === 'offer') ? '  Lines marked ★ are real campaign events. When one fits this moment, offer it (at most one or two): keep its meaning, word it to suit the scene, leave out the ★. It counts as one of the lines that go along with the scene.' : '',
      '- S | "a short line the player could say"',
      '- D | something small the player could do, written as a command   (e.g. D | Sit down and look at the brochures)',
      `- T | ${AGAINST}`,
      `Write 2–3 of the lines above that go along with the scene, then ALWAYS exactly 2 T lines. All must make sense for ${P.name} right now. ${stuckNote(save, P)} Never repeat something already said or done; when a subject is used up, offer a new direction instead.${roleOf(P) === 'receives' ? ` ${P.name} never handles equipment: answer, ask, agree, refuse, tease or react instead.` : ' Equipment only through A lines.'}`,
    ].filter(Boolean).join('\n\n');
    doing.set(save.id, `${person(zone, opts.target)?.name || (ia.members.length === 1 ? person(zone, ia.members[0])?.name : '') || 'Someone'} is writing`);
    // A crowd needs more room, or the reply is cut off before its options.
    const out = await llmLive(save, system, prompt, Math.min(1000, 560 + 80 * ia.members.length));
    if (nmenu.length && process.env.ZONE_DEBUG) console.log('[ZoneNPC] raw tail:', JSON.stringify(out.slice(-500)));
    // A character's own move (validated + applied by the engine).
    let npcPick = null;
    const am = out.match(/(?:^|\n)\s*\**ACTION\**\s*:?\**\s*(N\d+|none)/i);
    if (am && /^N/i.test(am[1])) {
      const pick = nmenu.find(x => x.id.toLowerCase() === am[1].toLowerCase());
      if (pick) npcPick = pick.action;
    }
    // Drop the ACTION line wherever the model put it; the narration ends at OPTIONS.
    const body = out.replace(/(?:^|\n)\s*\**ACTION\**\s*:?\**\s*(?:N\d+|none)[^\n]*/ig, '\n');
    const cutO = out.search(OPTIONS_AT);
    const cutB = body.search(OPTIONS_AT);
    const written = femaleWording(emphasisToTags((cutB >= 0 ? body.slice(0, cutB) : body).replace(/^\s*#+[^\n]*\n+/g, '').replace(/^\s*\[(?:OOC|Understood)[^\]]*\]\s*/i, '').replace(/^\s*\[?Casting:[^\n]*\n+/i, '').trim()), wording(zone, sceneIds, -1));
    const text = dropRepeats(written, lines.filter(l => l.kind === 'narration').slice(-6).map(l => l.text), sceneIds.map(id => person(zone, id)?.name).filter(Boolean));
    if (!text) throw new Error('The AI sent back an empty reply. Try again.');
    const options = cutO >= 0 ? readOptions(world, menu, out.slice(cutO)) : [];
    // The reply is in: from here on nothing can fail half-way.
    let entry = redo;
    if (redo) {
      redo.swipes = redo.swipes?.length ? redo.swipes : [redo.text];
      redo.swipes.push(text); redo.sw = redo.swipes.length - 1; redo.text = text; redo.t = Date.now();
      memory.dropMsg(save, redo.id, !stateful);
    } else {
      entry = log(save, text, 'narration', { iaId: ia.id, roomId: ia.roomId, cast: [...ia.members], event, ...(opts.target ? { to: opts.target } : {}) });
    }
    memory.add(save, { kind: 'moment', text: clip(text, 1500), who: [pid, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id, msgId: entry.id });
    if (!redo || stateful) stamp(zone, world, save, entry, ia.members);
    // A rule may have ended this conversation while the AI was writing: the reply stands, nothing more follows from it.
    if (!stateful || save.interaction !== ia) return entry;
    save.undo = { msgId: entry.id, seq: save.seq || 0, state: takeState(save) };
    const npcDone = npcPick ? npcApply(zone, world, save, npcPick) : null;
    if (npcDone) log(save, npcDone, 'action', { parent: entry.id, ...(npcPick.type === 'manual' ? { keep: true } : {}), ...(['call', 'dismiss'].includes(npcPick.type) ? { shown: true } : npcPick.type === 'fit' && npcPick.charId === pid ? { shown: true, badge: fittedText(world, save, npcPick.instId) } : {}) });
    if (zone.autoTrack !== false) {
      doing.set(save.id, 'Noting what changed');
      try { const ch = await trackScene(zone, world, save, text, entry.id); if (ch.length) log(save, ch.join(' · '), 'note', { parent: entry.id }); }
      catch (e) { console.error('[ZoneTrack]', e?.message || e); }
    }
    stamp(zone, world, save, entry, ia.members);
    // The player's own line said what they were doing; the tracker has only now read it.
    for (let i = save.log.indexOf(entry) - 1; i >= 0 && save.log[i].kind !== 'narration'; i--) {
      const l = save.log[i];
      if (l.kind !== 'speech' || l.whoId !== pid || !l.cards?.[pid] || !save.chars[pid]) continue;
      const { wear, doing: does } = cardOf(zone, world, person(zone, pid), save.chars[pid]);
      l.cards = { [pid]: { ...l.cards[pid], wear, doing: does } };
      break;
    }
    if (save.interaction !== ia) return entry;
    // A character's move may have made some suggestions stale — keep only those still legal.
    const fresh = withWayOut(zone, world, save, doable(zone, world, save, options), `${lastSaid(save, ia)}\n${written}`);
    // Suggestions stay up until a reply brings new ones; without new ones, what's still possible stays.
    if (fresh.length) ia.options = fresh; else dropStale(zone, world, save);
    if (npcPick?.type === 'lead') {
      const text = goTogether(zone, world, save, npcPick.actor, npcPick.exitId);
      if (text) await arrive(zone, world, save, text).catch(e => console.log('[Zones] arrival not written:', e.message)); // you are there either way
    }
    return entry;
  }

  // ---- Undoing what a reply changed (poses, moods, items a character fitted…) so it can be rerolled.
  // Fullness and bursts are never rolled back, and a pump is never switched back ON by an undo.
  function takeState(save) {
    const chars = {};
    for (const [id, { capacity, burst, ...st }] of Object.entries(save.chars)) chars[id] = st;
    return JSON.parse(JSON.stringify({ chars, ground: save.ground, running: save.running, squeezing: save.squeezing }));
  }
  function putState(world, save, s) {
    const copy = JSON.parse(JSON.stringify(s));
    for (const [id, st] of Object.entries(copy.chars)) if (save.chars[id] && !save.chars[id].burst) save.chars[id] = { ...st, capacity: save.chars[id].capacity, burst: false };
    save.ground = copy.ground; save.squeezing = copy.squeezing;
    save.running = copy.running.filter(id => save.running.includes(id));
    stopRealPumpIfIdle(world, save);
  }
  const undoFor = (save, id) => (save.undo && save.undo.msgId === id && save.undo.seq === (save.seq || 0) ? save.undo : null);

  // ---- Message tools
  const entryOf = (save, id) => { const e = save.log.find(l => l.id === id); if (!e) throw new Error('that message is gone'); return e; };
  function setText(save, e, text) {
    e.text = text;
    if (e.swipes?.length) e.swipes[e.sw ?? e.swipes.length - 1] = text;
    if (e.kind !== 'speech' && e.kind !== 'narration') return;
    memory.dropMsg(save, e.id, true);
    memory.add(save, { kind: 'moment', text: clip(text, 1500), who: [save.activePersonaId, ...(e.cast || [])], roomId: e.roomId, iaId: e.iaId || '', msgId: e.id });
  }
  function editMsg(save, id, text) {
    const t = String(text || '').trim().slice(0, 8000);
    if (!t) throw new Error('write something, or delete the message instead');
    setText(save, entryOf(save, id), t);
  }
  function deleteMsg(world, save, id) {
    const e = entryOf(save, id);
    const u = undoFor(save, id);
    if (u) { putState(world, save, u.state); save.undo = null; }
    save.log = save.log.filter(l => l.id !== id && !(l.parent === id && !l.keep && (u || l.kind === 'note')));
    memory.dropMsg(save, id, !u);
    if (e.kind === 'narration' && save.interaction?.id === e.iaId) save.interaction.options = [];
  }
  function swipeMsg(save, id, dir) {
    const e = entryOf(save, id);
    if (!(e.swipes?.length > 1)) throw new Error('there is only one version');
    e.sw = Math.max(0, Math.min(e.swipes.length - 1, (e.sw ?? e.swipes.length - 1) + (dir === 'back' ? -1 : 1)));
    setText(save, e, e.swipes[e.sw]);
    if (e.stamps?.[e.sw]) e.cards = e.stamps[e.sw];
  }
  async function regenerate(zone, world, save, id, guidance) {
    const e = entryOf(save, id);
    if (e.kind === 'speech') {
      const text = await impersonate(zone, world, save, guidance, { before: e });
      e.swipes = e.swipes?.length ? e.swipes : [e.text];
      e.swipes.push(text); e.sw = e.swipes.length - 1;
      setText(save, e, text);
      return;
    }
    if (e.kind !== 'narration') throw new Error('only replies can be regenerated');
    const now = save.interaction?.id === e.iaId ? save.interaction : null;
    const u = now ? undoFor(save, id) : null;
    const ia = now || { id: e.iaId, members: e.cast || [], roomId: e.roomId };
    if (!u) { await narrate(zone, world, save, e.event || 'The scene continues.', { ia, entry: e, textOnly: true, guidance, target: e.to }); return; }
    // Take back what this reply did, and put it back if the reroll fails.
    const after = takeState(save);
    const kids = save.log.filter(l => l.parent === id && !l.keep);
    save.log = save.log.filter(l => !kids.includes(l));
    putState(world, save, u.state);
    ia.members = ia.members.filter(m => save.chars[m]?.roomId === ia.roomId); // whoever that reply brought in has not come yet
    try { await narrate(zone, world, save, e.event || 'The scene continues.', { entry: e, guidance, target: e.to }); }
    catch (err) { putState(world, save, after); save.log.splice(save.log.indexOf(e) + 1, 0, ...kids); throw err; }
  }
  // Write the player's next line for them (it lands in the text box; nothing is sent).
  async function impersonate(zone, world, save, guidance, { before = null, target = null } = {}) {
    const pid = save.activePersonaId;
    const P = person(zone, pid);
    if (!P) throw new Error('this zone has no persona to play');
    const room = zone.rooms.find(r => r.id === (before?.roomId || save.chars[pid].roomId));
    const cut = before ? save.log.indexOf(before) : save.log.length;
    const lines = save.log.slice(0, cut).filter(l => TALK_KINDS.has(l.kind) && (!l.roomId || l.roomId === room.id)).slice(-10).map(l => clip(asLine(l), 900)).join('\n\n');
    const others = live(zone).filter(c => c.id !== pid && save.chars[c.id]?.roomId === room.id);
    const st = save.chars[pid];
    const voice = personaProfile.voiceBlock(libraryPersona(P), P.name, (t) => sub(t, P, P)).trim();
    const pr = PRONOUNS[P.gender] || 'they/them';
    doing.set(save.id, `Writing ${P.name}'s next line`);
    const out = await llmLive(save, `You write for ${P.name} (${pr}), the player's character, in an interactive roleplay between adults. Write ONLY what ${P.name} does and says next: "spoken words" in quotes and *actions* in asterisks, third person, one short paragraph. ${EMPHASIS_RULE} Never write for anyone else and never decide what happens to them.${bodies(zone, [pid, ...others.map(c => c.id)])}`,
      [`# ${P.name}\n${clip(sub(P.description, P, P), 900)}\n${clip(sub(P.personality, P, P), 400)}${voice ? `\n${voice}` : ''}\nRight now: ${poseText(zone, world, st)}${st.emotion ? `, ${st.emotion}` : ''}${st.outfit ? `, wearing ${st.outfit}` : ''}, belly ${Math.round(st.capacity)}% full (never state a number).${st.muted ? ` ${P.name} cannot speak: actions only.` : ''}`,
        `# Place\n${room.name}. ${clip(sub(room.description || room.subScenario, null, P), 400)}`,
        others.length ? `# Also here\n${others.map(c => `- ${c.name}: ${poseText(zone, world, save.chars[c.id])}${save.chars[c.id].activity ? `, ${save.chars[c.id].activity}` : ''}`).join('\n')}` : '# Nobody else is here',
        lines ? `# So far\n${lines}` : '',
        target && person(zone, target) ? `${P.name} turns to ${person(zone, target).name}.` : '',
        guidance ? `# What ${P.name} should do or say (put it in their own words)\n${clip(guidance, 600)}` : '',
        `${P.name}:`].filter(Boolean).join('\n\n'), Number(llmSettings().impersonateMaxTokens) || 200, `${save.id}:me`);
    const own = P.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const text = out.replace(/^\s*\[(?:OOC|Understood)[^\]]*\]\s*/i, '').replace(new RegExp(`^\\s*\\**${own}\\**\\s*:\\s*`, 'i'), '').trim();
    if (!text) throw new Error('The AI sent back nothing. Try again.');
    const end = Math.max(...['.', '!', '?', '"', '*', '”', '…'].map(ch => text.lastIndexOf(ch)));
    return femaleWording(emphasisToTags(end > text.length * 0.5 ? text.slice(0, end + 1) : text), wording(zone, [pid, ...others.map(c => c.id)], 0));
  }

  // ---- Conversations. The first word or deed towards someone opens one with everybody in the room.
  function ensureTalk(zone, world, save, target) {
    const pid = save.activePersonaId;
    const roomId = save.chars[pid]?.roomId;
    const present = live(zone).filter(c => c.kind === 'char' && save.chars[c.id]?.roomId === roomId && stateOf(world, save.chars[c.id].status).meet).map(c => c.id);
    const ia = (save.interaction = save.interaction || { id: newId('ia'), members: [], roomId, options: [] });
    ia.members = ia.ixId ? [...new Set([...ia.members.filter(m => present.includes(m)), ...(target && present.includes(target) ? [target] : [])])] : present;
    ia.lastTurn = save.turn;
    return ia;
  }
  // Walking out, switching persona or finishing an interaction ends it; memory is written afterwards.
  function closeTalk(save) {
    const ia = save.interaction;
    save.interaction = null; save.undo = null;
    if (!ia || !save.log.some(l => l.iaId === ia.id && l.kind === 'narration')) return;
    const { options, ...keep } = ia;
    (save.closing = save.closing || []).push({ ...keep, pid: save.activePersonaId });
  }
  const finishing = new Set();
  // Runs after the answer went out. Returns true when something was written.
  async function finishTalks(zone, world, save) {
    if (finishing.has(save.id) || !save.closing?.length) return false;
    finishing.add(save.id);
    try { while (save.closing?.length) { const ia = save.closing[0]; await finishTalk(zone, world, save, ia); save.closing = save.closing.filter(x => x !== ia); } } finally { finishing.delete(save.id); }
    return true;
  }

  async function startInteraction(zone, world, save, members, ixId) {
    const pid = save.activePersonaId;
    const pst = save.chars[pid];
    const f = ixId ? ixOf(zone, ixId) : null;
    if (ixId) {
      const room = zone.rooms.find(r => r.id === pst.roomId);
      if (!f || f.room.id !== pst.roomId || !availableIx(zone, world, save, room).some(x => x.id === ixId)) throw new Error('that is not on offer here now');
      members = f.ix.members;
    }
    const ok = members.filter(id => { const c = person(zone, id); const st = save.chars[id]; return c && c.kind === 'char' && st && stateOf(world, st.status).meet && st.roomId === pst.roomId; });
    if (!ok.length) throw new Error('nobody to interact with');
    closeTalk(save);
    save.interaction = { id: newId('ia'), members: ok, roomId: pst.roomId, options: [], lastTurn: save.turn, ...(f ? { ixId: f.ix.id } : {}) };
    if (f) log(save, f.ix.name, 'ix');
    const names = ok.map(id => person(zone, id).name);
    const acts = [...new Set(ok.map(id => save.chars[id].activity).filter(Boolean))];
    const fv = f && (f.ix.variants || []).find(vv => (vv.only || []).length && conditionsOk(zone, world, save, vv.only, { roomId: pst.roomId }));
    const where = f ? ` — ${f.ix.name}: ${sub(fv?.description || save.ixState[f.ix.id]?.desc || f.ix.description || '', null, person(zone, pid))}` : '';
    await narrate(zone, world, save, `${person(zone, pid).name} approaches ${names.join(' and ')}${acts.length ? ` (${acts.join('; ')})` : ''}${where}. Open the scene.`);
  }

  async function finishTalk(zone, world, save, ia) {
    const P = person(zone, ia.pid);
    if (!P) return;
    const names = ia.members.map(id => person(zone, id)?.name).filter(Boolean);
    const convo = talkLines(save, ia).map(asLine).join('\n').slice(-6000);
    let summary = `${P.name} spent time with ${names.join(' and ')}.`;
    const acts = {};
    const f = ia.ixId ? ixOf(zone, ia.ixId) : null;
    let status = '';
    let zoneLine = '';
    try {
      const facts = f ? `\nFacts now: ${ia.members.concat(ia.pid).map(id => `${person(zone, id)?.name} ${Math.round(save.chars[id]?.capacity || 0)}% full, ${stateOf(world, save.chars[id]?.status).name.toLowerCase()}`).join('; ')}.` : '';
      let out = await llm('You summarise a roleplay scene for the story\'s memory. Be concrete and brief.',
        `Scene between ${P.name} and ${names.join(', ')}:\n${ia.recap ? `(Earlier: ${ia.recap})\n` : ''}${convo}${facts}\n\nWrite:\nSUMMARY: one or two sentences of what happened (names, not pronouns).\nZONE: one sentence if this scene changed something that matters beyond this room (news, a plan, a consequence elsewhere), else none\n${f ? `STATUS: one or two sentences, present tense, describing where this situation stands now for someone walking up to it ("${f.ix.name}").\n` : ''}${ia.members.filter(id => !save.chars[id]?.burst).map(id => `${person(zone, id).name}: what they are doing now, under 8 words`).join('\n')}`, 220, 0.5);
      out = out.replace(/^\s*#+\s*([A-Za-z]+)\s*:?\s*\n+/gm, '$1: ').replace(/\*\*/g, ''); // "# ZONE\ntext" → "ZONE: text"
      const sm = out.match(/SUMMARY\**\s*:?\**\s*(.+)/i);
      if (sm) summary = clip(sm[1], 300);
      const zl = out.match(/^\s*\**ZONE\**\s*:?\**\s*(.+)$/im);
      if (zl && !/^none\b/i.test(zl[1].trim())) zoneLine = clip(zl[1], 260);
      const ss = out.match(/STATUS\**\s*:?\**\s*(.+)/i);
      if (ss) status = clip(ss[1], 400);
      for (const id of ia.members) {
        const nm = person(zone, id)?.name;
        const m = nm && out.match(new RegExp(`^\\s*\\**${nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**\\s*:\\s*(.+)$`, 'im'));
        if (m) acts[id] = clip(m[1], 80);
      }
    } catch (e) {
      // Interrupted (Stop, model offline): try again later; after 3 goes keep the plain summary.
      ia.tries = (ia.tries || 0) + 1;
      if (ia.tries < 3) throw e;
    }
    // Interaction = chapter of the room's book. Number it, title it, then fold it into the book's synopsis.
    save.books = save.books || {};
    const book = (save.books[ia.roomId] = save.books[ia.roomId] || { text: '', chapters: 0 });
    book.chapters += 1;
    const title = f ? f.ix.name : `With ${names.join(' & ')}`;
    memory.add(save, { kind: 'scene', text: summary, who: [ia.pid, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id, chapter: book.chapters, title });
    try {
      const roomName = zone.rooms.find(r => r.id === ia.roomId)?.name || 'this room';
      const out = await llm('You keep the running synopsis of one room of an interactive roleplay — like the synopsis of one book in a series, each scene being a chapter. Concrete, names not pronouns, past tense. Keep how things stand now, who is involved and open threads. Use ONLY what the chapters say — never invent injuries, damage, consequences or plans.',
        `Room: ${roomName}\n${book.text ? `Synopsis so far:\n${book.text}\n\n` : ''}Chapter ${book.chapters} — "${title}":\n${summary}${zoneLine ? `\n(Beyond the room: ${zoneLine})` : ''}\n\nWrite the updated synopsis of ${roomName} in at most 4 plain sentences — only what the chapters state:`, 200, 0.3);
      if (out) book.text = clip(out, 1600);
    } catch (e) { if (!book.text) book.text = summary; }
    if (zoneLine) memory.add(save, { kind: 'fact', scope: 'zone', text: zoneLine, who: [ia.pid, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id });
    for (const id of [ia.pid, ...ia.members]) {
      if (acts[id] && save.chars[id] && !save.chars[id].burst && !engaged(save, id)) save.chars[id].activity = acts[id];
    }
    if (f) {
      const s = (save.ixState[f.ix.id] = save.ixState[f.ix.id] || {});
      if (status) s.desc = status; // the listing now describes where it stands
    }
  }


  // ================================================================ ZONE RULES
  // One list on the zone (zone.rules), each rule scoped to the zone, a room or a person.
  // Events are found by diffing the state before/after every action (and every live pump second),
  // so nothing that changes state can slip past the rules. Narrowest scope fires first; a rule can
  // stop broader ones. A "choice" step pauses the rule and shows buttons; picking one runs that
  // branch, then the rest of the rule.
  function snapshot(save) {
    const o = { rooms: {}, caps: {}, burst: {}, eq: {}, running: new Set(save.running), ia: save.interaction ? { id: save.interaction.id, members: [...save.interaction.members], roomId: save.interaction.roomId } : null,
      turn: save.turn, visited: new Set(save.visited || []), intro: !!save.introShown, pid: save.activePersonaId,
      ixDone: new Set(Object.entries(save.ixState || {}).filter(([, v]) => v.done).map(([k]) => k)), roomState: { ...(save.roomState || {}) } };
    for (const [id, st] of Object.entries(save.chars)) { o.rooms[id] = st.roomId; o.caps[id] = st.capacity; o.burst[id] = !!st.burst; o.eq[id] = new Set(st.equipped.map(e => e.id)); }
    return o;
  }
  function eventsBetween(zone, world, save, b) {
    const ev = [];
    const pid = save.activePersonaId;
    if (!b.intro && save.introShown) {
      ev.push({ type: 'start', roomId: save.chars[pid]?.roomId });
      if (pid) ev.push({ type: 'enter', who: pid, roomId: save.chars[pid].roomId, first: true });
    }
    for (const [id, st] of Object.entries(save.chars)) {
      if (!person(zone, id)) continue;
      if (b.rooms[id] !== undefined && b.rooms[id] !== st.roomId) ev.push({ type: 'enter', who: id, roomId: st.roomId, first: id === pid ? !b.visited.has(st.roomId) : false });
      if (b.caps[id] !== undefined && st.capacity !== b.caps[id]) ev.push({ type: 'capacity', who: id, roomId: st.roomId, from: b.caps[id], to: st.capacity });
      if (b.burst[id] === false && st.burst) ev.push({ type: 'burst', who: id, roomId: st.roomId });
      const had = b.eq[id] || new Set();
      for (const e of st.equipped) if (!had.has(e.id)) ev.push({ type: 'fitted', who: id, roomId: st.roomId, itemId: e.itemId });
      for (const e of st.equipped) if (save.running.includes(e.id) && !b.running.has(e.id)) ev.push({ type: 'pump', who: id, roomId: st.roomId, itemId: e.itemId });
    }
    if (!b.ia && save.interaction) ev.push({ type: 'scene_start', members: save.interaction.members, roomId: save.interaction.roomId });
    if (b.ia && !save.interaction) ev.push({ type: 'scene_end', members: b.ia.members, roomId: b.ia.roomId });
    if (save.turn > b.turn) ev.push({ type: 'turn', n: save.turn, roomId: save.chars[pid]?.roomId });
    for (const [k, v] of Object.entries(save.ixState || {})) if (v.done && !b.ixDone?.has(k)) ev.push({ type: 'ix_done', ixId: k, roomId: ixOf(zone, k)?.room.id });
    for (const [k, v] of Object.entries(save.roomState || {})) if (b.roomState && b.roomState[k] !== undefined && b.roomState[k] !== v) ev.push({ type: 'room_state', roomId: k, from: b.roomState[k], to: v });
    return ev;
  }
  // "Only if" conditions (all must hold).
  function conditionsOk(zone, world, save, only, e) {
    for (const c of Array.isArray(only) ? only : []) {
      const cmp = (a, op, b) => (op === 'gte' ? a >= b : op === 'lte' ? a <= b : op === 'ne' ? a !== b : a === b);
      if (c.type === 'roomState') {
        const room = c.roomId || e.roomId || save.chars[save.activePersonaId]?.roomId;
        if (!cmp(save.roomState?.[room] ?? 0, c.op || 'eq', Number(c.value) || 0)) return false;
      } else if (c.type === 'ixDone') {
        if (!!save.ixState?.[c.ixId]?.done !== (c.is !== false)) return false;
      } else if (c.type === 'capacity') {
        const id = c.who === 'persona' || !c.who ? save.activePersonaId : c.who === 'self' ? (e.who || save.activePersonaId) : c.who;
        if (!cmp(Math.round(save.chars[id]?.capacity || 0), c.op || 'gte', Number(c.value) || 0)) return false;
      } else if (c.type === 'restrained' || c.type === 'inRoom') {
        const id = c.who === 'persona' || !c.who ? save.activePersonaId : c.who === 'self' ? (e.who || save.activePersonaId) : c.who;
        const yes = c.type === 'restrained' ? pinnedNow(save.chars[id]) : save.chars[id]?.roomId === c.roomId;
        if (yes !== (c.is !== false)) return false;
      } else if (c.type === 'status') {
        const id = c.who === 'persona' || !c.who ? save.activePersonaId : c.who === 'self' ? (e.who || save.activePersonaId) : c.who;
        if ((save.chars[id]?.status === c.status) !== (c.is !== false)) return false;
      }
    }
    return true;
  }
  const SCOPE_RANK = { person: 0, room: 1, zone: 2 };
  function ruleMatches(zone, save, r, e) {
    const w = r.when || {};
    if (w.type !== e.type) return false;
    const sc = r.scope || { type: 'zone' };
    const subj = e.who;
    // Scope: person rules only see events about that person; room rules only events in that room.
    if (sc.type === 'person') {
      if (e.type === 'scene_start' || e.type === 'scene_end') { if (!(e.members || []).includes(sc.id)) return false; }
      else if (['turn', 'start', 'ix_done', 'room_state'].includes(e.type)) return false;
      else if (subj !== sc.id) return false;
    }
    if (sc.type === 'room' && e.roomId !== sc.id) return false;
    // Who the event is about (zone/room rules): persona (played) / anyone / a person.
    const whoWanted = w.who || (e.type === 'enter' ? 'persona' : 'anyone');
    if (sc.type !== 'person' && subj && whoWanted !== 'anyone') {
      if (whoWanted === 'persona' ? subj !== save.activePersonaId : subj !== whoWanted) return false;
    }
    // Scenes always include the persona; a specific person must be one of the members.
    if ((e.type === 'scene_start' || e.type === 'scene_end') && w.who && !['anyone', 'persona'].includes(w.who) && sc.type !== 'person') {
      if (!(e.members || []).includes(w.who)) return false;
    }
    switch (e.type) {
      case 'enter': return (!w.roomId || w.roomId === e.roomId) && (!w.first || e.first);
      case 'capacity': { const p = Number(w.percent) || 100; return e.from < p && e.to >= p; }
      case 'fitted': case 'pump': case 'picked_up': return !w.itemId || w.itemId === e.itemId;
      case 'ix_done': return !w.ixId || w.ixId === e.ixId;
      case 'room_state': return w.value === undefined || w.value === '' || e.to === Number(w.value);
      case 'turn': return w.at ? e.n === Number(w.at) : w.every ? e.n % Math.max(1, Number(w.every)) === 0 : true;
      default: return true;
    }
  }
  // ---- Campaign rules the AI may offer as an option ("The player picks an AI-written option"). The author
  // says what it is about, when it is allowed and what it does; the AI picks the moment and the words.
  function offers(zone, world, save) {
    const room = save.chars[save.activePersonaId]?.roomId;
    return (zone.rules || []).filter(r => {
      if (r.when?.type !== 'option' || !String(r.when.idea || '').trim() || r.enabled === false || (save.rulesOff || {})[r.id]) return false;
      if (r.once !== false && (save.rulesFired || {})[r.id]) return false;
      const sc = r.scope || {};
      if (sc.type === 'room' && sc.id !== room) return false;
      if (sc.type === 'person' && (save.chars[sc.id]?.roomId !== room || !person(zone, sc.id) || save.chars[sc.id].burst)) return false;
      // Nothing that would walk a restrained person somewhere, unless its steps free them first.
      const freed = new Set();
      for (const s of r.do || []) {
        const who = whoIds(zone, save, s.who, { self: sc.type === 'person' ? sc.id : null, roomId: room });
        if (s.type === 'restrain' && !String(s.text || '').trim()) who.forEach(id => freed.add(id));
        if (s.type === 'move' && who.some(id => pinnedNow(save.chars[id]) && !freed.has(id) && s.roomId !== save.chars[id].roomId && !(s.roomId === '_here' && save.chars[id].roomId === room))) return false;
      }
      return conditionsOk(zone, world, save, r.only, { type: 'option', roomId: room, who: sc.type === 'person' ? sc.id : undefined });
    }).slice(0, 8);
  }
  // "Retention nozzle fitted to you (anal)": the small marker for the moment it happens.
  function fittedText(world, save, instId) {
    const eq = save.chars[save.activePersonaId].equipped; const e = eq.find(x => x.id === instId);
    if (!e) return '';
    const on = e.on?.slot ? slotName(world, e.on.slot).toLowerCase() : `on the ${inm(world, eq.find(x => x.id === e.on?.item))}`;
    return `${inm(world, e)} fitted to you (${on})`;
  }
  // What the steps really did, in words, so the reply describes that and nothing else.
  const bodyCopy = (save) => JSON.parse(JSON.stringify({ chars: save.chars, running: save.running, log: save.log.length }));
  function whatChanged(zone, world, save, was) {
    const out = save.log.slice(was.log).filter(l => l.kind === 'rule').map(l => l.text);
    for (const c of live(zone)) {
      const a = was.chars[c.id]; const b = save.chars[c.id];
      if (!a || !b) continue;
      const add = (t) => out.push(`${c.name} ${t}`);
      if (a.roomId !== b.roomId) add(b.roomId === save.chars[save.activePersonaId]?.roomId ? `comes in from the ${roomName(zone, a.roomId)}` : `goes to the ${roomName(zone, b.roomId)}`);
      for (const e of b.equipped) if (!a.equipped.some(x => x.id === e.id)) add(`now has ${theN(world, e)} fitted`);
      for (const e of a.equipped) if (!b.equipped.some(x => x.id === e.id)) add(`no longer has ${theN(world, e)} fitted`);
      for (const e of b.equipped) { const on = save.running.includes(e.id); if (on !== was.running.includes(e.id)) add(`has ${theN(world, e)} ${on ? 'switched on and running' : 'switched off'}`); }
      if ((a.restraint || '') !== (b.restraint || '')) add(b.restraint ? `is now restrained: ${b.restraint}` : 'is free again');
      if (a.status !== b.status) add(`is now ${stateOf(world, b.status).name.toLowerCase()}`);
      if (a.pose !== b.pose || a.poseOn !== b.poseOn) add(`is now ${poseText(zone, world, b)}`);
      if (!!a.muted !== !!b.muted) add(b.muted ? 'can no longer speak' : 'can speak again');
      if (Math.abs(b.capacity - a.capacity) >= 1) add(`is ${b.capacity > a.capacity ? 'fuller' : 'emptier'}: ${Math.round(a.capacity)}% before, ${Math.round(b.capacity)}% now`);
      for (const i of b.inventory) if (!a.inventory.some(x => x.id === i.id) && !a.equipped.some(x => x.id === i.id)) add(`now carries ${theN(world, i)}`);
    }
    return out;
  }
  async function takeOffer(zone, world, save, ruleId, label) {
    const r = offers(zone, world, save).find(x => x.id === ruleId);
    if (!r) throw new Error('that is not possible any more');
    const P = person(zone, save.activePersonaId);
    const had = save.interaction?.options || [];
    if (save.interaction) save.interaction.options = [];
    const was = bodyCopy(save);
    log(save, label, 'action');
    was.log = save.log.length;
    save.rulesFired = save.rulesFired || {};
    save.rulesFired[r.id] = (save.rulesFired[r.id] || 0) + 1;
    const res = await runSteps(zone, world, save, r.do, { self: r.scope?.type === 'person' ? r.scope.id : null, roomId: save.chars[P.id].roomId, ruleId: r.id });
    settle(zone, world, save);
    const did = whatChanged(zone, world, save, was);
    for (const e of save.chars[P.id].equipped) if (!was.chars[P.id].equipped.some(x => x.id === e.id)) log(save, '', 'gear', { badge: fittedText(world, save, e.id) });
    tick(zone, world, save).forEach(t => { did.push(t); log(save, t, /💥/.test(t) ? 'burst' : 'event'); });
    if (res === 'halt' || save.chars[P.id].burst) return;
    const ia = ensureTalk(zone, world, save, null);
    await narrate(zone, world, save, `${P.name} chose: ${label}\n${did.length ? `This has really happened now. Show all of it happening:\n${did.map(x => `- ${x}`).join('\n')}` : 'Show it happening.'}`)
      .catch((e) => { if (!ia.options?.length) ia.options = had.filter(o => o.action?.ruleId !== ruleId || r.once === false); throw e; });
  }
  function whoIds(zone, save, who, ctx) {
    const pid = save.activePersonaId;
    if (!who || who === 'self') return [ctx.self || pid].filter(Boolean);
    if (who === 'persona') return [pid].filter(Boolean);
    if (who === 'here') { const room = ctx.roomId || save.chars[pid]?.roomId; return live(zone).filter(c => save.chars[c.id]?.roomId === room).map(c => c.id); }
    if (who === 'scene') return save.interaction ? [pid, ...save.interaction.members] : [];
    return person(zone, who) ? [who] : [];
  }
  async function say(zone, world, save, text, ai) {
    let t = sub(text, null, person(zone, save.activePersonaId));
    if (ai && t.trim()) {
      try {
        const out = await llm('You narrate an interactive inflation roleplay. Rewrite the given event as 1–3 vivid sentences, present tense, second person for the player. Do not add events that are not given.',
          `What happens: ${t}\nNarration:`, 160, 0.85);
        if (out) t = out.trim();
      } catch (e) { /* keep plain text */ }
    }
    if (!t.trim()) return;
    log(save, t, 'rule');
  }
  function fitItem(world, save, id, itemId) {
    const st = save.chars[id];
    const inst = { id: newId('inst'), itemId };
    const t = validTargets(world, st.equipped, itemId)[0];
    if (t) st.equipped.push({ ...inst, on: t }); else st.inventory.push(inst);
  }
  function removeItem(save, id, itemId) {
    const st = save.chars[id];
    const drop = new Set(st.equipped.filter(e => e.itemId === itemId).map(e => e.id));
    for (let grew = true; grew;) { grew = false; for (const e of st.equipped) if (e.on?.item && drop.has(e.on.item) && !drop.has(e.id)) { drop.add(e.id); grew = true; } }
    const off = st.equipped.filter(e => drop.has(e.id)).map(({ id: i, itemId: x }) => ({ id: i, itemId: x }));
    st.equipped = st.equipped.filter(e => !drop.has(e.id));
    st.inventory = st.inventory.filter(i => i.itemId !== itemId);
    save.running = save.running.filter(x => !drop.has(x));
    (save.ground[st.roomId] = save.ground[st.roomId] || []).push(...off.filter(o => o.itemId !== itemId));
  }
  // Runs steps; returns 'halt' when a choice is now waiting (or 'stop').
  async function runSteps(zone, world, save, steps, ctx, depth = 0) {
    if (depth > 8) return null;
    save.seq = (save.seq || 0) + 1; // rules may change anything: the last reply can no longer be undone
    const list = Array.isArray(steps) ? steps : [];
    for (let i = 0; i < list.length; i++) {
      const s = list[i] || {};
      const ids = () => whoIds(zone, save, s.who, ctx);
      switch (s.type) {
        case 'image': if (String(s.tag || '').trim()) log(save, sub(s.caption || '', null, person(zone, save.activePersonaId)), 'image', { tag: String(s.tag).trim() }); break;
        case 'text': await say(zone, world, save, s.text || '', !!s.ai); break;
        case 'choice': {
          const opts = (s.options || []).filter(o => String(o.label || '').trim());
          if (!opts.length) break;
          save.pendingChoice = { prompt: sub(s.prompt || '', null, person(zone, save.activePersonaId)), options: opts.map(o => ({ label: o.label, do: o.do || [] })), rest: list.slice(i + 1), ctx, ruleId: ctx.ruleId };
          return 'halt';
        }
        case 'state': for (const id of ids()) if (world.states.some(x => x.id === s.status && (!x.owner || x.owner === id))) {
          save.chars[id].status = s.status;
          if (s.status === 'dead') { const st = save.chars[id]; st.burst = true; save.running = save.running.filter(x => !st.equipped.some(e => e.id === x)); }
        } stopRealPumpIfIdle(world, save); break;
        case 'pose': for (const id of ids()) if (world.poses.some(x => x.id === s.pose)) { save.chars[id].pose = s.pose; save.chars[id].poseOn = s.on || ''; } break;
        case 'mute': for (const id of ids()) save.chars[id].muted = s.on !== false; break;
        case 'activity': for (const id of ids()) save.chars[id].activity = clip(sub(s.text || '', person(zone, id), person(zone, save.activePersonaId)), 120); break;
        case 'restrain': for (const id of ids()) { const st = save.chars[id]; st.restraint = clip(sub(s.text || '', person(zone, id), person(zone, save.activePersonaId)), 160); st.struggles = 0; } break;
        case 'move': if (s.roomId === '_here' || s.roomId === '_back') {
          for (const id of ids()) if (person(zone, id)?.kind === 'char' && !save.chars[id].burst) { if (s.roomId === '_here') comeIn(save, id); else if (canSend(zone, world, save, person(zone, id))) goBack(save, id); }
        } else if (zone.rooms.some(r => r.id === s.roomId)) for (const id of ids()) { const st = save.chars[id]; st.roomId = s.roomId; st.pose = 'standing'; st.poseOn = ''; if (id === save.activePersonaId) { closeTalk(save); welcome(zone, save, s.roomId); } } break;
        case 'give': if (itemOf(world, s.itemId)) for (const id of ids()) save.chars[id].inventory.push({ id: newId('inst'), itemId: s.itemId }); break;
        case 'ground': if (itemOf(world, s.itemId)) { const room = s.roomId || ctx.roomId || save.chars[save.activePersonaId]?.roomId; (save.ground[room] = save.ground[room] || []).push({ id: newId('inst'), itemId: s.itemId }); } break;
        case 'fit': if (itemOf(world, s.itemId)) for (const id of ids()) fitItem(world, save, id, s.itemId); break;
        case 'remove': for (const id of ids()) removeItem(save, id, s.itemId); stopRealPumpIfIdle(world, save); break;
        case 'pump': for (const id of ids()) {
          const st = save.chars[id];
          for (const e of st.equipped) {
            const it = itemOf(world, e.itemId);
            if (!it?.pump || it.pumpKind === 'manual' || (s.itemId && s.itemId !== e.itemId)) continue;
            if (s.on === false) save.running = save.running.filter(x => x !== e.id);
            else { save.running = [...new Set([...save.running, e.id])]; if (it.realDevice && isPlayed(save, person(zone, id))) realOn(save); }
          }
          if (s.on === false && id === save.activePersonaId) stopRealPumpIfIdle(world, save);
        } break;
        case 'manual': for (const id of ids()) {
          const e = save.chars[id].equipped.find(x => itemOf(world, x.itemId)?.pumpKind === 'manual' && (!s.itemId || s.itemId === x.itemId));
          if (!e) continue;
          const it = itemOf(world, e.itemId);
          const T = person(zone, id);
          const count = Math.max(1, Math.min(50, Math.round(Number(s.count) || 1)));
          const cc = count * (Number(it.ccPerUse) || 40);
          const pct = Math.round((cc / volumeOf(T)) * 1000) / 10;
          save.chars[id].capacity = Math.round((save.chars[id].capacity + pct) * 10) / 10;
          const cal = halted.has(save.id) ? 0 : Number(realPumpInfo().calibrationTime) || 0;
          if (isPlayed(save, T) && cal > 0 && it.realDevice !== false) realPump(true, realSecs(cc, cal)).catch(() => {});
        } break;
        case 'capacity': for (const id of ids()) {
          const st = save.chars[id]; const v = Number(s.value) || 0;
          st.capacity = Math.max(0, Math.round((s.op === 'set' ? v : s.op === 'dec' ? st.capacity - v : st.capacity + v) * 10) / 10);
        } break;
        case 'points': for (const id of ids()) save.chars[id].bonusPoints = Math.round(((Number(save.chars[id].bonusPoints) || 0) + (Number(s.value) || 0)) * 100) / 100; break;
        case 'roomState': {
          const room = s.roomId || ctx.roomId || save.chars[save.activePersonaId]?.roomId;
          if (room) { const v = Number(s.value) || 0; save.roomState[room] = s.op === 'inc' ? (save.roomState[room] || 0) + v : v; }
          break;
        }
        case 'completeIx': if (s.ixId) await completeIx(zone, world, save, s.ixId, ''); break;
        case 'toggle': (save.rulesOff = save.rulesOff || {})[s.ruleId] = s.on === false; break;
        case 'stop': return 'stop';
        default: break;
      }
    }
    return null;
  }
  async function fireEvents(zone, world, save, events, depth = 0) {
    if (!events.length || depth > 4) return;
    const rules = (zone.rules || []).filter(r => r.enabled !== false && !(save.rulesOff || {})[r.id]);
    save.rulesFired = save.rulesFired || {};
    for (const e of events) {
      if (save.pendingChoice) break; // wait for the player's pick
      const hits = rules.filter(r => ruleMatches(zone, save, r, e) && conditionsOk(zone, world, save, r.only, e))
        .filter(r => !(r.once !== false && save.rulesFired[r.id]))
        .sort((a, b) => (SCOPE_RANK[a.scope?.type || 'zone'] ?? 2) - (SCOPE_RANK[b.scope?.type || 'zone'] ?? 2));
      let stopAbove = 99;
      for (const r of hits) {
        const rank = SCOPE_RANK[r.scope?.type || 'zone'] ?? 2;
        if (rank > stopAbove) continue;
        if (r.chance && Math.random() * 100 >= Number(r.chance)) continue;
        save.rulesFired[r.id] = (save.rulesFired[r.id] || 0) + 1;
        const ctx = { self: e.who || (r.scope?.type === 'person' ? r.scope.id : null), roomId: e.roomId, ruleId: r.id };
        const res = await runSteps(zone, world, save, r.do, ctx);
        if (r.stopBroader) stopAbove = rank;
        if (res === 'halt') break;
      }
    }
  }
  // After anything changed: fire rules for what happened, then again for what the rules changed.
  // Keep hoses and hands honest after anything moved: a room-bound item whose wearer left pops
  // off and stays in its room; a holder who left, or can't act, lets go (the pump stays on).
  function settle(zone, world, save) {
    for (const c of zone.chars || []) {
      const st = save.chars[c.id];
      if (!st) continue;
      for (const e of [...st.equipped]) {
        if (!st.equipped.includes(e)) continue;
        if (itemOf(world, e.itemId)?.stationary && !e.fixedIn) e.fixedIn = st.roomId; // starting setups
        if (e.fixedIn && e.fixedIn !== st.roomId) {
          const drop = new Set([e.id]);
          for (let grew = true; grew;) { grew = false; for (const x of st.equipped) if (x.on?.item && drop.has(x.on.item) && !drop.has(x.id)) { drop.add(x.id); grew = true; } }
          const off = st.equipped.filter(x => drop.has(x.id));
          st.equipped = st.equipped.filter(x => !drop.has(x.id));
          save.running = save.running.filter(x => !drop.has(x));
          (save.ground[e.fixedIn] = save.ground[e.fixedIn] || []).push(...off.map(x => ({ id: x.id, itemId: x.itemId, ...(x.name ? { name: x.name } : {}) })));
          log(save, `The hose from ${theN(world, e)} pulls free of ${c.name} — it stays in the ${zone.rooms.find(r => r.id === e.fixedIn)?.name || 'room'}.`, 'event');
          if (c.id === save.activePersonaId) stopRealPumpIfIdle(world, save);
          continue;
        }
        if (e.heldBy) {
          const H = person(zone, e.heldBy); const hst = H && save.chars[H.id];
          if (!hst || hst.roomId !== st.roomId || !stateOf(world, hst.status).canAct) {
            if (H && H.id !== c.id) log(save, `${H.name} lets go of ${theN(world, e)} — it stays on ${c.name}.`, 'event');
            delete e.heldBy;
          }
        }
      }
    }
  }
  async function afterChange(zone, world, save, before) {
    settle(zone, world, save);
    let b = before;
    for (let round = 0; round < 4; round++) {
      const events = eventsBetween(zone, world, save, b);
      if (!events.length) break;
      Object.assign(b, snapshot(save)); // in place: `before` always holds what the rules have already seen
      // Interaction capacity checkpoints ("completes when Ivy reaches 120%").
      for (const e of events.filter(x => x.type === 'capacity' && x.to > x.from)) {
        for (const r of zone.rooms || []) for (const x of r.interactions || []) {
          if (save.ixState[x.id]?.done && x.once !== false) continue;
          for (const c of x.completeWhen || []) {
            const who = c.who === 'persona' ? save.activePersonaId : c.who;
            // Your own fullness only counts while you are in that scene, not wherever you happen to fill up.
            if (who === save.activePersonaId && save.interaction?.ixId !== x.id) continue;
            if (who === e.who && e.from < c.percent && e.to >= c.percent) { await completeIx(zone, world, save, x.id, `${person(zone, who)?.name} reached ${c.percent}%`); break; }
          }
        }
      }
      await fireEvents(zone, world, save, events, round);
      settle(zone, world, save);
      const burstEv = [];
      for (const c of live(zone)) checkBurst(zone, world, save, c, burstEv);
      burstEv.forEach(t => log(save, t, 'burst'));
    }
  }
  async function pickChoice(zone, world, save, index) {
    const pc = save.pendingChoice;
    if (!pc) throw new Error('nothing to choose');
    const o = pc.options[Number(index)];
    if (!o) throw new Error('no such choice');
    save.pendingChoice = null;
    log(save, `→ ${o.label}`, 'choice');
    const r = await runSteps(zone, world, save, o.do, pc.ctx);
    if (r !== 'halt' && r !== 'stop' && pc.rest?.length) await runSteps(zone, world, save, pc.rest, pc.ctx);
  }

  // ---------------------------------------------------------------- entry point
  // body: { type, ... } — engine actions, or: start {members}, say {text}, choose {index}, end, intro
  const { parse, available } = createZoneCommands({ person, live, inm, canCall, canSend });
  const TOOLS = new Set(['edit', 'delete', 'swipe', 'regenerate']);
  async function act(zone, world, save, body) {
    clearStop(save);
    try { return await actOnce(zone, world, save, body); }
    finally {
      acting.delete(save.id);
      if (halted.has(save.id)) stopAllPumps(save); // STOP was pressed meanwhile: it has the last word
    }
  }
  async function actOnce(zone, world, save, body) {
    sync(zone, save);
    let b = body || {};
    if (TOOLS.has(b.type)) {
      const before = snapshot(save);
      if (b.type === 'edit') editMsg(save, b.msgId, b.text);
      else if (b.type === 'delete') deleteMsg(world, save, b.msgId);
      else if (b.type === 'swipe') swipeMsg(save, b.msgId, b.dir);
      else { await regenerate(zone, world, save, b.msgId, String(b.guidance || '').trim()); await afterChange(zone, world, save, before); }
      return save;
    }
    if (b.type === 'input') {
      const c = save.pendingChoice ? null : parse(zone, world, save, b.text);
      if (c?.error) throw new Error(c.error);
      if (c?.help) { log(save, c.help, 'help'); return save; }
      if (c?.look) { log(save, lookText(zone, world, save, c.look), 'look'); return save; }
      b = c?.end ? { type: 'end' } : c?.action || { type: 'say', text: b.text, to: b.to };
    }
    if (b.type === 'look') { log(save, lookText(zone, world, save, b.at || { type: 'room' }), 'look'); return save; }
    const before = snapshot(save);
    acting.set(save.id, before);
    if (save.pendingChoice && b.type !== 'ruleChoice' && b.type !== 'switchPersona') throw new Error('make a choice first');
    save.seq = (save.seq || 0) + 1;
    try {
      if (b.type === 'ruleChoice') await pickChoice(zone, world, save, b.index);
      else {
        const pid = save.activePersonaId;
        const got = b.type === 'pickup' ? (save.ground[save.chars[pid]?.roomId] || []).find(x => x.id === b.instId) : null;
        await actInner(zone, world, save, b);
        // Picking something up only costs a turn when one of the author's rules reacts to it.
        if (got) {
          const fired = () => Object.values(save.rulesFired || {}).reduce((n, x) => n + x, 0);
          const was = fired();
          await fireEvents(zone, world, save, [{ type: 'picked_up', who: pid, roomId: save.chars[pid].roomId, itemId: got.itemId }]);
          if (fired() > was) tick(zone, world, save).forEach(t => log(save, t, /💥/.test(t) ? 'burst' : 'event'));
        }
      }
    } catch (e) {
      // The engine part may already have happened (only the AI failed): its rules still run.
      await afterChange(zone, world, save, before);
      throw e;
    }
    await afterChange(zone, world, save, before);
    return save;
  }

  const lc0 = (x) => String(x || '').toLowerCase();
  // ---- Looking: instant, from the engine's own state.
  function lookText(zone, world, save, at) {
    const pid = save.activePersonaId;
    const P = person(zone, pid);
    const roomId = save.chars[pid]?.roomId;
    const room = zone.rooms.find(r => r.id === roomId);
    if (!room) throw new Error('you are nowhere');
    const here = live(zone).filter(c => c.id !== pid && save.chars[c.id]?.roomId === roomId);
    const brief = (c) => { const st = save.chars[c.id]; const s = stateOf(world, st.status); return `${c.name} is here, ${s.id === 'awake' ? '' : `${s.name.toLowerCase()}, `}${poseText(zone, world, st)}${st.activity && s.canAct ? ` — ${st.activity}` : ''}.`; };
    const gear = (st) => st.equipped.map(e => `${inm(world, e)}${save.running.includes(e.id) ? ' (running)' : ''}`).join(', ');
    const fullness = (n) => (n < 5 ? 'flat' : n < 30 ? 'slightly rounded' : n < 60 ? 'clearly swollen' : n < 90 ? 'big and tight' : n <= 100 ? 'packed full' : 'stretched past the limit');
    if (at.type === 'person') {
      const c = person(zone, at.id);
      if (!c || save.chars[c.id]?.roomId !== roomId) throw new Error('they are not here');
      const st = save.chars[c.id];
      return [`${c.name}${c.id === pid ? ' (you)' : ''}`, clip(sub(played(c).description, played(c), P), 420),
        `${stateOf(world, st.status).name}, ${poseText(zone, world, st)}${st.emotion ? `, ${st.emotion}` : ''}. ${st.outfit ? `Wearing ${st.outfit}. ` : ''}${st.restraint ? `Restrained: ${st.restraint}. ` : ''}Belly ${fullness(st.capacity)}${painFor(c, st).n > 1 ? `, pain ${painFor(c, st).label}` : ''}.${c.kind === 'char' && attitudeOf(save, c) ? ` ${attitudeOf(save, c)[0].toUpperCase()}${attitudeOf(save, c).slice(1)} towards you.` : ''}`,
        st.equipped.length ? `Fitted: ${gear(st)}` : ''].filter(Boolean).join('\n');
    }
    if (at.type === 'item' || at.type === 'furniture') {
      const inst = [...(save.ground[roomId] || []), ...Object.values(save.chars).filter(s => s.roomId === roomId).flatMap(s => [...s.inventory, ...s.equipped])].find(i => i.id === at.id);
      const d = at.type === 'furniture' ? room.furniture.find(f => f.id === at.id) : inst && { name: inm(world, inst), description: itemOf(world, inst.itemId)?.description };
      if (!d) throw new Error('that is not here');
      const it = inst && at.type === 'item' ? itemOf(world, inst.itemId) : null;
      const twins = it ? (save.ground[roomId] || []).filter(i => i.itemId === inst.itemId && i.id !== inst.id).map(i => inm(world, i)) : [];
      return [d.name, d.description || 'Nothing unusual about it.', [it && lc0(inm(world, inst)) !== lc0(it.name) ? `${it.name}.` : '', specs(it) ? `Pumps ${specs(it)}.` : '', twins.length ? `Identical to ${twins.length > 1 || twins[0] !== d.name ? twins.join(', ') : 'the other one here'}.` : ''].filter(Boolean).join(' ')].filter(Boolean).join('\n');
    }
    if (at.type === 'inventory') { const st = save.chars[pid]; return `You are carrying: ${st.inventory.map(i => inm(world, i)).join(', ') || 'nothing'}.${st.equipped.length ? `\nFitted to you: ${gear(st)}.` : ''}`; }
    if (at.type === 'who') return here.length ? here.map(brief).join('\n') : 'Nobody else is here.';
    const ground = (save.ground[roomId] || []).map(i => inm(world, i));
    return [room.name, sub(room.description || '', null, P).trim(), here.map(brief).join('\n'),
      room.furniture?.length ? `Furniture: ${room.furniture.map(f => f.name).join(', ')}.` : '', ground.length ? `On the ground: ${ground.join(', ')}.` : '',
      `Exits: ${room.exits.map(x => x.label || zone.rooms.find(r => r.id === x.to)?.name).join(', ') || 'none'}.`].filter(Boolean).join('\n');
  }
  // One line of who is around, shown when you walk in.
  function presence(zone, world, save) {
    const t = lookText(zone, world, save, { type: 'who' });
    if (t !== 'Nobody else is here.') log(save, t, 'look');
  }

  // Someone in the room this was done to, or who did it: they answer. Everything else is instant.
  function reactor(zone, world, save, a) {
    if (!['call', 'equip', 'connect', 'unequip', 'pump', 'manual', 'squeeze', 'mute', 'handOver', 'free'].includes(a.type)) return null;
    const pid = save.activePersonaId;
    const can = (id) => { const c = id && id !== pid ? person(zone, id) : null; return c && c.kind === 'char' && stateOf(world, save.chars[id].status).canAct ? id : null; };
    return can(a.charId) || can(a.by) || can(a.to);
  }

  // Handling your own things is not a turn: nobody reacts and no time passes.
  const FREE = new Set(['pickup', 'drop']);
  async function actInner(zone, world, save, body) {
    const type = body?.type;
    const P = person(zone, save.activePersonaId);
    if (type === 'intro') {
      if (!save.introShown) {
        save.introShown = true;
        const intro = P?.intro?.trim() ? P.intro : zone.intro; // a persona's own intro replaces the zone's
        if (intro) log(save, sub(intro, null, P), 'intro');
        if (save.chars[save.activePersonaId]) { welcome(zone, save, save.chars[save.activePersonaId].roomId); presence(zone, world, save); }
      }
      return save;
    }
    if (type === 'start') { await startInteraction(zone, world, save, Array.isArray(body.members) ? body.members : [], body.ixId); return save; }
    if (type === 'completeIx') {
      // "Mark done" during a written interaction (or any offered one here).
      const ixId = body.ixId || save.interaction?.ixId;
      if (!ixId) throw new Error('no interaction to complete');
      await completeIx(zone, world, save, ixId, 'marked done');
      return save;
    }
    if (type === 'end') { const nm = save.interaction?.ixId && ixOf(zone, save.interaction.ixId)?.ix.name; closeTalk(save); if (nm) log(save, `You leave it there: ${nm}.`, 'system'); return save; }
    if (type === 'force') {
      if (!P) throw new Error('this zone has no persona to play');
      const target = body.to && save.chars[body.to]?.roomId === save.chars[P.id].roomId ? body.to : null;
      const ia = ensureTalk(zone, world, save, target);
      const last = [...talkLines(save, ia)].reverse().find(l => l.kind === 'speech' || l.kind === 'narration');
      await narrate(zone, world, save, last?.kind === 'speech' ? asLine(last) : `The scene carries on; ${P.name} waits. ${target ? person(zone, target).name : 'Someone here'} speaks or does something new that moves things forward.`,
        { target, guidance: String(body.guidance || '').trim().slice(0, 1500) });
      return save;
    }
    if (type === 'say' || (type === 'choose' && save.interaction?.options?.[body.index]?.say)) {
      const st = save.chars[save.activePersonaId];
      if (!P || !st) throw new Error('this zone has no persona to play');
      if (st.status === 'dead') throw new Error(`${P.name} has burst — switch persona or start a new playthrough`);
      let said = String(type === 'say' ? body.text || '' : save.interaction.options[body.index].say).trim().slice(0, 4000);
      if (!said) throw new Error('say something');
      if (!/["“”*]/.test(said)) said = `"${said}"`; // plain text is speech
      if (st.muted && /["“”]/.test(said)) throw new Error(`${P.name} is muted and can't speak. *Actions in asterisks* still work.`);
      const target = body.to && save.chars[body.to]?.roomId === st.roomId ? body.to : null;
      const ia = ensureTalk(zone, world, save, target);
      const line = log(save, said, 'speech', { who: P.name, whoId: P.id, gear: gearHere(zone, world, save), cards: { [P.id]: cardOf(zone, world, P, save.chars[P.id], { now: false }) }, cast: [...ia.members], ...(target ? { to: target, toName: person(zone, target).name } : {}) });
      memory.add(save, { kind: 'moment', text: asLine(line), who: [save.activePersonaId, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id, msgId: line.id });
      // The story moves on: the old set goes, and the reply (or suggest) brings a new one. Back only if the AI fails.
      const had = (ia.options || []).filter(o => o.say !== said && `"${o.say}"` !== said);
      if (ia.members.length) ia.options = [];
      const ev = tick(zone, world, save);
      ev.forEach(t => log(save, t, /💥/.test(t) ? 'burst' : 'event'));
      if (ia.members.length) await narrate(zone, world, save, `${asLine(line)}${ev.length ? `\n${ev.join('\n')}` : ''}`, { target }).catch((e) => { ia.options = had; throw e; });
      return save;
    }
    const action = type === 'choose' ? save.interaction?.options?.[body.index]?.action : body;
    if (!action) throw new Error('that option is gone');
    if (action.type === 'goWith') {
      const no = heldBack(save, action);
      const text = no ? null : goTogether(zone, world, save, action.charId, action.exitId);
      if (!text) throw new Error(no || "you can't go there together right now");
      tick(zone, world, save).forEach(t => log(save, t, /💥/.test(t) ? 'burst' : 'event'));
      await arrive(zone, world, save, text);
      return save;
    }
    if (action.type === 'offer') { await takeOffer(zone, world, save, action.ruleId, type === 'choose' ? save.interaction.options[body.index].label : 'You go along with it.'); return save; }
    const r = apply(zone, world, save, action);
    if (r.noTurn) { log(save, r.text, 'system'); return save; }
    if (type === 'choose' && save.interaction) save.interaction.options = []; // picked: a new set follows
    if (action.type === 'move') {
      log(save, r.text, 'action');
      welcome(zone, save, save.chars[save.activePersonaId].roomId);
      presence(zone, world, save);
      tick(zone, world, save).forEach(t => log(save, t, /💥/.test(t) ? 'burst' : 'event'));
      return save;
    }
    if (FREE.has(action.type)) { log(save, r.text, 'action'); dropStale(zone, world, save); return save; }
    const target = reactor(zone, world, save, action);
    if (target) ensureTalk(zone, world, save, target);
    log(save, r.text, 'action');
    const ev = tick(zone, world, save);
    ev.forEach(t => log(save, t, /💥/.test(t) ? 'burst' : 'event'));
    if (target) await narrate(zone, world, save, [r.text, ...ev].join('\n'), { target });
    else dropStale(zone, world, save);
    return save;
  }

  // What the ticker's rules have already answered is taken out of the action under way, so an
  // "every time" rule fires once per event. a = the action's snapshot, t0 → t1 = what the tick handled.
  function advance(a, t0, t1) {
    const merge = (set, x, y) => { for (const v of y) if (!x.has(v)) set.add(v); for (const v of x) if (!y.has(v)) set.delete(v); };
    for (const id of Object.keys(t1.caps)) {
      if (a.caps[id] === undefined) continue;
      a.caps[id] = Math.round((a.caps[id] + t1.caps[id] - t0.caps[id]) * 100) / 100;
      if (t0.rooms[id] !== t1.rooms[id]) a.rooms[id] = t1.rooms[id];
      if (t0.burst[id] !== t1.burst[id]) a.burst[id] = t1.burst[id];
      merge(a.eq[id], t0.eq[id], t1.eq[id]);
    }
    for (const k of ['running', 'visited', 'ixDone']) merge(a[k], t0[k], t1[k]);
    if (!!t0.ia !== !!t1.ia) a.ia = t1.ia;
    a.turn += t1.turn - t0.turn;
    for (const [k, v] of Object.entries(t1.roomState)) if (t0.roomState[k] !== v) a.roomState[k] = v;
  }

  // Live pump second: step, then fire rules for what changed (capacity checkpoints, bursts).
  async function liveTick(zone, world, save, dt) {
    const before = snapshot(save);
    const was = snapshot(save);
    const evs = liveStep(zone, world, save, dt);
    await afterChange(zone, world, save, before);
    if (acting.has(save.id)) advance(acting.get(save.id), was, before);
    return evs;
  }
  return { newSave, sync, view, act, switchPump, recap, log, impersonate, suggest, idle: (save) => doing.delete(save.id), finishTalks, stop, clearStop, liveStep, liveTick, isLive, stopAllPumps };
};
