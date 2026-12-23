/**
 * Zone play engine (plan: .claude/plans/zones-world-2026-12-22.md, phase 2–3).
 *
 * The engine owns every piece of state; the LLM only narrates. A save (playthrough) holds the
 * mutable state of a zone: where everyone is, capacity, equipment, running pumps, squeezes, the
 * zone log, per-character memory notes and the current group interaction (if any).
 *
 * Every action is a "turn": the engine applies it, then running pumps add their rate, then burst
 * is checked. Small actions get an optional ≤60-char flavor line (log only). Inside an interaction
 * the LLM writes a full reply and picks 2–4 suggested responses from the engine's list of legal
 * actions (by id), so a suggestion can never do something the rules don't allow.
 */
const { validTargets, equipPoints } = require('./zones');
const genderTokens = require('./gender-tokens');

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const newId = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const LOG_MAX = 300;
const MEMORY_MAX = 12;

const NO_MEMORY = { add() { return null; }, async recall() { return []; }, latest() { return []; }, openPromises() { return []; }, resolve() { return null; }, zoneSince() { return []; } };

const NO_LORE = { fit: async (t, q, n) => clip(t, n) };

module.exports = function createZoneEngine({ llmService, llmSettings, realPump, realPumpInfo = () => ({ calibrationTime: 0, volume: 8000 }), memory = NO_MEMORY, lore = NO_LORE, libraryPersona = () => null }) {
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
      .map(e => ({ id: map[e.id], itemId: e.itemId, on: e.on?.item ? { item: map[e.on.item] } : { slot: e.on?.slot }, ...(e.name ? { name: e.name } : {}), ...(e.heldBy ? { heldBy: e.heldBy } : {}) }));
    return { roomId: c.roomId, capacity: c.capacity || 0, activity: c.activity || '', inventory: (c.inventory || []).map(i => ({ id: newId('inst'), itemId: i.itemId, ...(i.name ? { name: i.name } : {}) })), equipped: eq, burst: false,
      status: c.status || 'awake', pose: c.pose || 'standing', poseOn: c.poseOn || '', muted: !!c.muted,
      emotion: c.emotion || '', outfit: c.outfit || '', restraint: c.restraint || '' };
  }
  // People added to the zone after the save was made join at their starting state.
  function sync(zone, save) {
    for (const c of zone.chars || []) if (!save.chars[c.id]) save.chars[c.id] = initChar(c);
    for (const r of zone.rooms || []) if (!save.ground[r.id]) save.ground[r.id] = [];
    save.roomState = save.roomState || {}; save.ixState = save.ixState || {};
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
  const engaged = (save, id) => !!save.interaction?.members.includes(id);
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
  function log(save, text, kind = 'event') {
    save.log.push({ t: Date.now(), turn: save.turn, kind, text, roomId: save.chars[save.activePersonaId]?.roomId || '' });
    // Big moments become memories for everyone in the room it happened in.
    if ((kind === 'burst' && /💥/.test(text)) || kind === 'rule') {
      const roomId = save.chars[save.activePersonaId]?.roomId || '';
      const who = Object.entries(save.chars).filter(([, st]) => st.roomId === roomId).map(([id]) => id);
      const zoneWide = kind === 'burst' || /^✔ /.test(text); // a burst / a finished interaction is news everywhere
      memory.add(save, { kind: 'event', scope: zoneWide ? 'zone' : 'room', text, who, roomId, ixId: save.interaction?.ixId || '', iaId: save.interaction?.id || '' });
    }
    if (save.log.length > LOG_MAX) save.log.splice(0, save.log.length - LOG_MAX);
  }
  // cc at 100% for a person: their own setting, else the player's volume (personas) / 8000cc.
  const volumeOf = (c) => (Number(c?.volume) > 0 ? Number(c.volume) : c?.kind === 'persona' ? (Number(realPumpInfo().volume) || 8000) : 8000);
  // Real pump seconds for N cc: cc ÷ your pump's cc/sec, where cc/sec = your volume ÷ calibration
  // time. Uses your real volume (Pump Settings), not a zone persona's story volume.
  const realSecs = (cc, cal) => { const v = Number(realPumpInfo().volume) || 8000; return Math.round((cc / (v / cal)) * 10) / 10; };
  const isPlayed = (save, c) => c && c.kind === 'persona' && c.id === save.activePersonaId;
  function realOn(save) { if (!save._realOn) { save._realOn = true; realPump(true).catch(() => {}); } }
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
      return `${inm(world, e)} (${where}${held}${fixed}${running.has(e.id) ? ', RUNNING' : ''})`;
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
      people[c.id] = { ...st, name: c.name, kind: c.kind, gender: c.gender, avatar: c.avatar, points: points(world, save, c.id), squeezing: save.squeezing.includes(c.id),
        signs: st.capacity > 100 + (Number(c.burstMod) || 0) && !st.burst ? signsFor(world, points(world, save, c.id)) : [],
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
      people, running: save.running, live: isLive(world, save),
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
      need(!save.interaction, 'end the current interaction first');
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
    need(P && pst, 'this zone has no persona to play — add one in the zone editor');
    need(pst.status !== 'dead', `${P.name} has burst — switch persona or start a new playthrough`);
    need(stateOf(world, pst.status).canAct, `${P.name} is ${stateOf(world, pst.status).name.toLowerCase()}`);
    const sameRoom = (id) => save.chars[id] && save.chars[id].roomId === pst.roomId;
    const target = (id) => { const c = person(zone, id || pid); need(c && sameRoom(c.id), 'they are not here'); need(save.chars[c.id].status !== 'dead', `${c.name} is gone`); return c; };

    switch (a.type) {
      case 'wait': return { text: `${P.name} waits a moment.` };
      case 'move': {
        need(!save.interaction, 'end the current interaction first');
        const room = zone.rooms.find(r => r.id === pst.roomId);
        const ex = room?.exits.find(x => x.id === a.exitId);
        need(ex, 'no such exit');
        const to = zone.rooms.find(r => r.id === ex.to);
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
        return { text: `${P.name} ${on ? 'switches on' : 'switches off'} ${theN(world, e)} on ${T.id === pid ? 'themself' : T.name}.` };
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
        tst.capacity = Math.round((tst.capacity + pct) * 10) / 10;
        const cal = Number(realPumpInfo().calibrationTime) || 0;
        if (isPlayed(save, T) && cal > 0 && it.realDevice !== false) realPump(true, realSecs(cc, cal)).catch(() => {});
        const verb = /bike|bicycle|stroke/i.test(it.name) ? (count === 1 ? 'stroke' : 'strokes') : (count === 1 ? 'squeeze' : 'squeezes');
        const into = T.id === by.id ? 'themself' : T.id === pid ? P.name : T.name;
        return { text: `${by.id === pid ? P.name : by.name} works ${theN(world, e)} into ${into} — ${count} ${verb}, ${cc}cc (+${pct}%).` };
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
        if (!st || !stateOf(world, st.status).canAct || engaged(save, c.id) || save.squeezing.includes(c.id) || Math.random() * 100 >= chance) continue;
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
  async function flavor(zone, world, save, text) {
    if (zone.flavorLines === false) return null;
    const pid = save.activePersonaId;
    const room = zone.rooms.find(r => r.id === save.chars[pid]?.roomId);
    try {
      const out = await llm('You write one tiny flavor line for an interactive story. One short sentence, under 60 characters, present tense, no quotes, no names that are not given.',
        `Place: ${room?.name || ''}. What happens: ${text}\nFlavor line:`, 30, 0.9);
      let line = out.split('\n')[0].replace(/^["“]|["”]$/g, '').trim();
      if (line.length > 90) { const end = line.slice(0, 90).search(/[.!?…][^.!?…]*$/); line = end > 20 ? line.slice(0, end + 1) : clip(line, 90); }
      return line || null;
    } catch (e) { return null; }
  }

  // Legal actions the LLM may suggest during an interaction (ids are stable for this turn only).
  function actionMenu(zone, world, save) {
    const pid = save.activePersonaId;
    const pst = save.chars[pid];
    const P = person(zone, pid);
    const ia = save.interaction;
    const out = [];
    const who = [pid, ...ia.members].filter(id => person(zone, id) && save.chars[id] && stateOf(world, save.chars[id].status).meet && save.chars[id].roomId === pst.roomId);
    for (const id of who) {
      const c = person(zone, id);
      const st = save.chars[id];
      const nm = id === pid ? `${P.name} (self)` : c.name;
      for (const inst of pst.inventory) {
        for (const t of validTargets(world, st.equipped, inst.itemId).slice(0, 2)) {
          const where = t.slot ? slotName(world, t.slot) : `on ${inm(world, st.equipped.find(e => e.id === t.item))}`;
          out.push({ label: `Fit ${inm(world, inst)} to ${nm} — ${where}`, action: { type: 'equip', charId: id, instId: inst.id, on: t } });
        }
      }
      for (const e of st.equipped) {
        const it = itemOf(world, e.itemId);
        if (it?.pump && it.pumpKind !== 'manual') out.push({ label: `${save.running.includes(e.id) ? 'Stop' : 'Start'} ${theN(world, e)} on ${nm}`, action: { type: 'pump', charId: id, instId: e.id, on: !save.running.includes(e.id) } });
        if (it?.pump && it.pumpKind === 'manual') {
          const n = (Number(it.ccPerUse) || 40) >= 100 ? 2 : 5;
          out.push({ label: `Work ${theN(world, e)} into ${nm} ×${n}`, action: { type: 'manual', charId: id, instId: e.id, count: n } });
          if (id === pid) for (const mId of ia.members) {
            if (save.chars[mId] && stateOf(world, save.chars[mId].status).canAct) out.push({ label: `Let ${person(zone, mId).name} work ${theN(world, e)} into you ×${n}`, action: { type: 'manual', charId: id, instId: e.id, count: n, by: mId } });
          }
        }
        out.push({ label: `Remove ${inm(world, e)} from ${nm}`, action: { type: 'unequip', charId: id, instId: e.id } });
      }
      if (id !== pid) out.push({ label: `${st.muted ? 'Unmute' : 'Mute'} ${c.name}`, action: { type: 'mute', charId: id, on: !st.muted } });
      if (id !== pid) out.push({ label: `${save.squeezing.includes(id) ? 'Stop squeezing' : 'Squeeze'} ${c.name}`, action: { type: 'squeeze', charId: id, on: !save.squeezing.includes(id) } });
    }
    return out.slice(0, 40).map((x, i) => ({ ...x, id: `A${i + 1}` }));
  }

  function peopleBlock(zone, world, save, ids, rec = {}, texts = {}) {
    const P = person(zone, save.activePersonaId);
    return ids.map(id => {
      const c = person(zone, id);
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
          return `Belly: ${Math.round(st.capacity)}% full${over ? ` (OVER capacity — ${pts}/${zone.burst?.points ?? 5} burst points)` : ''}${save.squeezing.includes(id) ? ', being squeezed' : ''}${st.burst ? ', HAS BURST' : ''}${signs.length ? `\nVisible signs: ${signs.join('; ')}` : ''}`;
        })(),
        [st.emotion && `Feeling: ${st.emotion}`, outfit && `Wearing: ${outfit}`, st.restraint && `Restrained: ${st.restraint}`].filter(Boolean).join(' · '),
        `Gear attached: ${describeLoadout(zone, world, save, id)}`,
        st.activity ? `Was: ${st.activity}` : '',
        mem ? `Remembers:\n${mem}` : '',
      ].filter(Boolean).join('\n');
    }).join('\n\n');
  }

  // ---- Characters acting on their own (zone.npcActions on + person.initiative !== false).
  // Legal moves for each scene member who can act; the AI may pick ONE per reply, and the engine
  // applies it (same rules as the player's moves, incl. the real pump when aimed at the persona).
  function npcMenu(zone, world, save) {
    const ia = save.interaction;
    if (!zone.npcActions || !ia) return [];
    const pid = save.activePersonaId;
    const room = save.chars[pid]?.roomId;
    const inScene = [pid, ...ia.members].filter(id => person(zone, id) && save.chars[id]?.roomId === room && stateOf(world, save.chars[id].status).meet);
    const out = [];
    for (const aId of ia.members) {
      const A = person(zone, aId); const ast = save.chars[aId];
      if (!A || A.initiative === false || !ast || !stateOf(world, ast.status).canAct || ast.roomId !== room) continue;
      for (const tId of inScene) {
        const T = person(zone, tId); const tst = save.chars[tId];
        const tn = tId === pid ? `${T.name} (the player)` : tId === aId ? 'themself' : T.name;
        for (const inst of ast.inventory) for (const t of validTargets(world, tst.equipped, inst.itemId).slice(0, 1)) {
          out.push({ label: `${A.name} fits ${theN(world, inst)} to ${tn}`, action: { type: 'fit', actor: aId, charId: tId, instId: inst.id, on: t } });
        }
        for (const e of tst.equipped) {
          const it = itemOf(world, e.itemId);
          if (it?.pump && it.pumpKind !== 'manual') out.push({ label: `${A.name} ${save.running.includes(e.id) ? 'switches off' : 'switches on'} ${theN(world, e)} on ${tn}`, action: { type: 'pump', actor: aId, charId: tId, instId: e.id, on: !save.running.includes(e.id) } });
          if (it?.pump && it.pumpKind === 'manual') { const n = (Number(it.ccPerUse) || 40) >= 100 ? 2 : 5; out.push({ label: `${A.name} works ${theN(world, e)} into ${tn} ×${n}`, action: { type: 'manual', actor: aId, charId: tId, instId: e.id, count: n } }); }
        }
        if (tId !== aId && !save.squeezing.includes(tId)) out.push({ label: `${A.name} squeezes ${tn}'s belly`, action: { type: 'squeeze', actor: aId, charId: tId, on: true } });
        if (tId !== aId && save.squeezing.includes(tId)) out.push({ label: `${A.name} stops squeezing ${tn}`, action: { type: 'squeeze', actor: aId, charId: tId, on: false } });
      }
    }
    return out.slice(0, 30).map((x, i) => ({ ...x, id: `N${i + 1}` }));
  }
  function npcApply(zone, world, save, a) {
    const A = person(zone, a.actor); const T = person(zone, a.charId);
    if (!A || !T) return null;
    const ast = save.chars[A.id]; const tst = save.chars[T.id];
    const pid = save.activePersonaId;
    const tn = T.id === pid ? T.name : T.id === A.id ? 'themself' : T.name;
    switch (a.type) {
      case 'fit': {
        const i = ast.inventory.findIndex(x => x.id === a.instId);
        if (i < 0 || !validTargets(world, tst.equipped, ast.inventory[i].itemId).some(t => (t.slot && t.slot === a.on?.slot) || (t.item && t.item === a.on?.item))) return null;
        const [inst] = ast.inventory.splice(i, 1);
        tst.equipped.push({ ...inst, on: a.on });
        return `${A.name} fits ${theN(world, inst)} to ${tn}.`;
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
        tst.capacity = Math.round((tst.capacity + pct) * 10) / 10;
        const cal = Number(realPumpInfo().calibrationTime) || 0;
        if (isPlayed(save, T) && cal > 0 && it.realDevice !== false) realPump(true, realSecs(cc, cal)).catch(() => {});
        return `${A.name} works ${theN(world, e)} into ${tn} — ${count}× (${cc}cc, +${pct}%).`;
      }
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
  async function trackScene(zone, world, save, reply) {
    const ia = save.interaction;
    const pid = save.activePersonaId;
    const ids = [pid, ...ia.members].filter(id => person(zone, id) && save.chars[id] && !save.chars[id].burst);
    const room = zone.rooms.find(r => r.id === ia.roomId);
    const furn = room?.furniture || [];
    const states = world.states.filter(s => s.id !== 'dead' && (!s.owner || ids.includes(s.owner)));
    const lines = ids.map(id => {
      const st = save.chars[id];
      return `- ${person(zone, id).name}: state=${stateOf(world, st.status).name}; pose=${poseText(zone, world, st)}; emotion=${st.emotion || 'unknown'}; outfit=${st.outfit || 'unknown'}; restraint=${st.restraint || 'none'}; doing=${st.activity || 'unknown'}`;
    }).join('\n');
    const open = memory.openPromises(save, ids);
    const isPromise = (v) => /\b(promis|bet|wager|deal|dare|owe|swear|vow|agree|bargain|if\b.*\b(then|you'?ll|i'?ll))/i.test(v);
    const keep = (v, who) => !!memory.add(save, { kind: isPromise(v) ? 'promise' : 'fact', text: v, who, roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id });
    const out = await llm('You track the state of a roleplay scene: bodies, clothes, restraints, feelings, and any promise, bet or deal someone makes. Report ONLY what the latest reply clearly states. Never guess. Output only lines in the required format.',
      `People: ${ids.map(id => person(zone, id).name).join(', ')}
Current state:
${lines}
Poses: ${world.poses.map(p => p.name).join(', ')}
Furniture here: ${furn.length ? furn.map(f => f.name).join(', ') : 'none'}
States: ${states.map(s => s.name).join(', ')}
Emotions: ${TRACK_EMOTIONS.join(', ')}
${open.length ? `Open promises/bets:\n${open.map((e, i) => `P${i + 1}: ${e.text}`).join('\n')}\n` : ''}
Latest reply:
"""
${clip(reply, 3000)}
"""

FIRST check the story threads — these matter most and are easy to miss:
- Did anyone make a bet, promise, deal, dare or threat? → Name | remember | the bet in one sentence with names and stakes
- Did something happen that matters BEYOND this room (an explosion, a breakdown, news, someone setting off to do something elsewhere)? → Name | zone | what happened, one sentence
THEN the people's state. For each clear change write one line: Name | field | value
fields: pose (one pose from the list, optionally "on <furniture>" — e.g. "lying on Massage table"), state (one state from the list), emotion (one word from the list), outfit (EVERYTHING they still have on, comma-separated, or "nude"), restraint (how they are restrained, or "none"), doing (what they are doing now, under 8 words), zone (something that happened here that MATTERS BEYOND THIS ROOM — news others would hear, a change that affects other rooms or a later plan, e.g. "the main valve burst and the baths are flooding" or "Luna is now hunting for Sam"; as one short sentence with names), remember (a promise, bet, deal, dare or secret made in this reply that matters later, as one short sentence with names — e.g. "Rena promised Sam a free session if Sam reaches 120%")
${open.length ? 'When the reply settles an open promise/bet (kept, broken, won, lost, called off), write: resolved | P<number>\n' : ''}If nothing changed, write exactly: NONE
Lines:`, 260, 0.2);
    if (!out || /^none\b/i.test(out)) return [];
    const said = reply.toLowerCase();
    const byName = (n) => {
      const k = String(n || '').replace(/[*"]/g, '').trim().toLowerCase();
      return ids.find(id => { const nm = person(zone, id).name.toLowerCase(); return nm === k || nm.split(' ')[0] === k; }) || null;
    };
    const named = (id) => id === pid || said.includes(person(zone, id).name.toLowerCase().split(' ')[0]);
    const lc = (x) => String(x || '').toLowerCase();
    const changes = [];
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
        if (v && memory.add(save, { kind: 'fact', scope: 'zone', text: v, who: ids, roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id })) changes.push(`🌐 ${v}`);
        continue;
      }
      if (parts.length >= 2 && /^resolved$/i.test(parts[0])) {
        for (const ref of parts.slice(1).join(',').split(/[,\s]+/)) { const pr = open[Number(String(ref).replace(/\D/g, '')) - 1]; if (pr && memory.resolve(save, pr.id)) changes.push(`settled: ${pr.text}`); }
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
        changes.push(`${nm}: ${poseText(zone, world, st)}`);
      } else if (field === 'state') {
        const s = states.find(x => lc(x.name) === lc(val) || lc(x.id) === lc(val));
        if (!s || s.id === st.status) continue;
        st.status = s.id;
        if (!stateOf(world, s.id).canAct) { save.squeezing = save.squeezing.filter(x => x !== id); }
        changes.push(`${nm}: ${s.name.toLowerCase()}`);
      } else if (field === 'emotion') {
        const v = lc(val).split(/[\s,]/)[0];
        if (!TRACK_EMOTIONS.includes(v) || v === st.emotion) continue;
        st.emotion = v; changes.push(`${nm}: ${v}`);
      } else if (field === 'outfit') {
        const v = /^(nothing|naked|bare|nude)$/i.test(val) ? 'nude' : clip(val, 160);
        if (lc(v) === lc(st.outfit)) continue;
        st.outfit = v; changes.push(`${nm}: ${v === 'nude' ? 'nude' : `wearing ${v}`}`);
      } else if (field === 'restraint') {
        const v = /^(none|free|no|nothing|unrestrained|released)$/i.test(val) ? '' : clip(val, 160);
        if (v === (st.restraint || '')) continue;
        st.restraint = v; changes.push(`${nm}: ${v ? `restrained — ${v}` : 'free'}`);
      } else if (field === 'doing') {
        const v = clip(val, 80);
        if (lc(v) === lc(st.activity)) continue;
        st.activity = v; // quiet: shows on their card, not worth a note
      } else if (field === 'zone') {
        const v = clip(val, 220);
        if (memory.add(save, { kind: 'fact', scope: 'zone', text: v, who: ids, roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id })) changes.push(`🌐 ${v}`);
      } else if (field === 'remember') {
        const v = clip(val, 200);
        if (keep(v, isPromise(v) ? ids : [id])) changes.push(isPromise(v) ? `🤝 ${v}` : `${nm} remembers: ${v}`);
      }
    }
    if (changes.length) console.log(`[ZoneTrack] ${changes.join(' | ')}`);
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

  async function narrate(zone, world, save, event) {
    const ia = save.interaction;
    const pid = save.activePersonaId;
    const P = person(zone, pid);
    const room = zone.rooms.find(r => r.id === ia.roomId);
    const menu = actionMenu(zone, world, save);
    const nmenu = npcMenu(zone, world, save);
    const convo = ia.messages.slice(-14).map(m => (m.kind === 'speech' ? `${m.who}: "${m.text}"` : m.kind === 'action' ? `[${m.text}]` : m.text)).join('\n\n');
    // Only this room's recent log (other rooms' business reaches the prompt through memory recall instead).
    const recent = save.log.filter(l => !l.roomId || l.roomId === ia.roomId).filter(l => l.kind !== 'intro').slice(-8).map(l => `- ${l.text}`).join('\n');
    // Long scenes: messages that fell out of the window get folded into a running recap.
    const WINDOW = 14;
    const upTo = ia.recapUpTo || 0;
    if (ia.messages.length - WINDOW - upTo >= 8) {
      const old = ia.messages.slice(upTo, ia.messages.length - WINDOW).map(m => (m.kind === 'speech' ? `${m.who}: "${m.text}"` : m.kind === 'action' ? `[${m.text}]` : m.text)).join('\n');
      try {
        const r = await llm('You keep a running recap of a roleplay scene. Concrete, names not pronouns, past tense. Keep every promise, bet, injury, item and change of state.',
          `${ia.recap ? `Recap so far:\n${ia.recap}\n\n` : ''}What happened next:\n${clip(old, 6000)}\n\nWrite the updated recap in at most 6 sentences:`, 260, 0.4);
        if (r) { ia.recap = clip(r, 1500); ia.recapUpTo = ia.messages.length - WINDOW; }
      } catch (e) { /* keep the old recap; try again next reply */ }
    }
    // Long-term memory: per person (relevant + their latest scenes), this room's history, open promises.
    const sceneIds = [pid, ...ia.members];
    const ixName = ia.ixId ? ixOf(zone, ia.ixId)?.ix.name || '' : '';
    const query = [event, ...ia.messages.slice(-3).map(m => m.text), room?.name, ixName, ...sceneIds.map(id => person(zone, id)?.name)].filter(Boolean).join('\n');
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
      const c = person(zone, id);
      if (c) texts[id] = { desc: await L(sub(c.description, c, P), 1600), pers: await L(sub(c.personality, c, P), 700) };
    }
    // Zone level: the running chronicle (overarching storyline across rooms) + relevant zone events.
    await updateChronicle(zone, save);
    const zoneRec = (await memory.recall(save, { query, scope: 'zone', excludeIa: ia.id, limit: 4, skip: used })).filter(e => !(save.chronicle?.text || '').includes(e.text)); // not already in the series text
    const system = `You are the narrator of an interactive inflation roleplay. The player is ${P.name}; address them as "you", present tense. ` +
      'Write what the other characters say and do in response — vivid, in character, 1–3 short paragraphs. ' +
      'Never move anyone to another room, never add, remove, fit or start any item, and never change how full anyone is: the game engine decides all of that and tells you in WHAT JUST HAPPENED' +
      (nmenu.length ? ' — the one exception is the single CHARACTER ACTION you may choose below, which you must then describe happening. ' : '. ') +
      'Do not speak or act for the player beyond what they did. Anyone marked MUTED never says a word.';
    const prompt = [
      `# Zone: ${zone.name}\n${zoneTxt}${personaTxt ? `\n\n${personaTxt}` : ''}`,
      loreTxt ? `# Lore (the parts that matter right now)\n${loreTxt}` : '',
      `# Room: ${room?.name}\n${roomTxt}${room?.furniture?.length ? `\nFurniture: ${room.furniture.map(f => f.name + (f.description ? ` (${clip(f.description, 80)})` : '')).join(', ')}` : ''}`,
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
      nmenu.length ? `# Things the characters can really do this turn\n${nmenu.map(m => `${m.id}: ${m.label}`).join('\n')}\nIf the player asked a character to do one of these, or it is what that character would naturally do right now, pick it — doing beats talking about doing. Otherwise none.` : '',
      menu.length ? `# Actions the player can take next\n${menu.map(m => `${m.id}: ${m.label}`).join('\n')}` : '',
      `# Your reply\n${nmenu.length ? 'First line: ACTION: N<number> or ACTION: none. Then write' : 'Write'} the narration${nmenu.length ? ' (if you picked an action, show it happening; describe pumps as running only if they are RUNNING or you just switched one on)' : ''}. Then on a new line write OPTIONS: followed by 2–4 lines suggesting what the player might do next. Each line is either`,
      menu.length ? '- A<number> | short label   (one of the actions above, by its id)' : '',
      '- S | "a short line the player could say"',
    ].filter(Boolean).join('\n\n');
    let out;
    try { out = await llm(system, prompt, 520); } catch (e) { throw new Error(`LLM: ${e.message}`); }
    if (nmenu.length && process.env.ZONE_DEBUG) console.log('[ZoneNPC] raw tail:', JSON.stringify(out.slice(-500)));
    // A character's own move (validated + applied by the engine).
    let npcDone = null;
    const am = out.match(/(?:^|\n)\s*\**ACTION\**\s*:?\**\s*(N\d+|none)/i);
    if (am && /^N/i.test(am[1])) {
      const pick = nmenu.find(x => x.id.toLowerCase() === am[1].toLowerCase());
      if (pick) npcDone = npcApply(zone, world, save, pick.action);
    }
    // Drop the ACTION line wherever the model put it; the narration ends at OPTIONS.
    const body = out.replace(/(?:^|\n)\s*\**ACTION\**\s*:?\**\s*(?:N\d+|none)[^\n]*/ig, '\n');
    const cutO = out.search(/\n\s*\**OPTIONS\**:?/i);
    const cutB = body.search(/\n\s*\**OPTIONS\**:?/i);
    const text = (cutB >= 0 ? body.slice(0, cutB) : body).replace(/^\s*#+[^\n]*\n+/g, '').trim();
    const options = [];
    if (cutO >= 0) {
      for (const line of out.slice(cutO).split('\n').slice(1)) {
        const m = line.match(/^\s*[-*\d.)]*\s*(A\d+|S)\s*[|:–-]\s*(.+)$/i);
        if (!m) continue;
        if (m[1].toUpperCase() === 'S') {
          const say = clip(m[2].replace(/^["“]|["”]$/g, ''), 160);
          if (say) options.push({ label: `“${say}”`, say });
        } else {
          const a = menu.find(x => x.id.toLowerCase() === m[1].toLowerCase());
          if (a && !options.some(o => o.actionId === a.id)) options.push({ label: clip(m[2], 80) || a.label, action: a.action, actionId: a.id });
        }
        if (options.length >= 4) break;
      }
    }
    ia.messages.push({ kind: 'narration', text: text || '…' });
    if (text) memory.add(save, { kind: 'moment', text: clip(text, 1500), who: [pid, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id });
    if (text && zone.autoTrack !== false) {
      try { const ch = await trackScene(zone, world, save, text); if (ch.length) ia.messages.push({ kind: 'action', text: `📝 ${ch.join(' · ')}` }); }
      catch (e) { console.error('[ZoneTrack]', e?.message || e); }
    }
    if (npcDone) { ia.messages.push({ kind: 'action', text: `⚙ ${npcDone}` }); log(save, npcDone, 'action'); }
    // A character's move may have made some suggestions stale — keep only those still legal.
    const legal = npcDone ? new Set(actionMenu(zone, world, save).map(m => JSON.stringify(m.action))) : null;
    ia.options = legal ? options.filter(o => !o.action || legal.has(JSON.stringify(o.action))) : options;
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
    save.interaction = { id: newId('ia'), members: ok, roomId: pst.roomId, messages: [], options: [], ...(f ? { ixId: f.ix.id } : {}) };
    const names = ok.map(id => person(zone, id).name);
    const acts = [...new Set(ok.map(id => save.chars[id].activity).filter(Boolean))];
    const fv = f && (f.ix.variants || []).find(vv => (vv.only || []).length && conditionsOk(zone, world, save, vv.only, { roomId: pst.roomId }));
    const where = f ? ` — ${f.ix.name}: ${sub(fv?.description || save.ixState[f.ix.id]?.desc || f.ix.description || '', null, person(zone, pid))}` : '';
    await narrate(zone, world, save, `${person(zone, pid).name} approaches ${names.join(' and ')}${acts.length ? ` (${acts.join('; ')})` : ''}${where}. Open the scene.`);
  }

  async function endInteraction(zone, world, save) {
    const ia = save.interaction;
    if (!ia) return;
    const P = person(zone, save.activePersonaId);
    const names = ia.members.map(id => person(zone, id)?.name).filter(Boolean);
    const convo = ia.messages.map(m => (m.kind === 'speech' ? `${m.who}: "${m.text}"` : m.kind === 'action' ? `[${m.text}]` : m.text)).join('\n').slice(-6000);
    let summary = `${P.name} spent time with ${names.join(' and ')}.`;
    const acts = {};
    const f = ia.ixId ? ixOf(zone, ia.ixId) : null;
    let status = '';
    let zoneLine = '';
    try {
      const facts = f ? `\nFacts now: ${ia.members.concat(save.activePersonaId).map(id => `${person(zone, id)?.name} ${Math.round(save.chars[id]?.capacity || 0)}% full, ${stateOf(world, save.chars[id]?.status).name.toLowerCase()}`).join('; ')}.` : '';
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
    } catch (e) { /* keep the plain summary */ }
    // Interaction = chapter of the room's book. Number it, title it, then fold it into the book's synopsis.
    save.books = save.books || {};
    const book = (save.books[ia.roomId] = save.books[ia.roomId] || { text: '', chapters: 0 });
    book.chapters += 1;
    const title = f ? f.ix.name : `With ${names.join(' & ')}`;
    memory.add(save, { kind: 'scene', text: summary, who: [save.activePersonaId, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id, chapter: book.chapters, title });
    try {
      const roomName = zone.rooms.find(r => r.id === ia.roomId)?.name || 'this room';
      const out = await llm('You keep the running synopsis of one room of an interactive roleplay — like the synopsis of one book in a series, each scene being a chapter. Concrete, names not pronouns, past tense. Keep how things stand now, who is involved and open threads. Use ONLY what the chapters say — never invent injuries, damage, consequences or plans.',
        `Room: ${roomName}\n${book.text ? `Synopsis so far:\n${book.text}\n\n` : ''}Chapter ${book.chapters} — "${title}":\n${summary}${zoneLine ? `\n(Beyond the room: ${zoneLine})` : ''}\n\nWrite the updated synopsis of ${roomName} in at most 4 plain sentences — only what the chapters state:`, 200, 0.3);
      if (out) book.text = clip(out, 1600);
    } catch (e) { if (!book.text) book.text = summary; }
    if (zoneLine) memory.add(save, { kind: 'fact', scope: 'zone', text: zoneLine, who: [save.activePersonaId, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id });
    for (const id of [save.activePersonaId, ...ia.members]) {
      if (acts[id] && save.chars[id] && !save.chars[id].burst) save.chars[id].activity = acts[id];
    }
    log(save, summary, 'scene');
    save.interaction = null;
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
      case 'fitted': case 'pump': return !w.itemId || w.itemId === e.itemId;
      case 'ix_done': return !w.ixId || w.ixId === e.ixId;
      case 'room_state': return w.value === undefined || w.value === '' || e.to === Number(w.value);
      case 'turn': return w.at ? e.n === Number(w.at) : w.every ? e.n % Math.max(1, Number(w.every)) === 0 : true;
      default: return true;
    }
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
    if (save.interaction) save.interaction.messages.push({ kind: 'narration', text: t });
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
    const list = Array.isArray(steps) ? steps : [];
    for (let i = 0; i < list.length; i++) {
      const s = list[i] || {};
      const ids = () => whoIds(zone, save, s.who, ctx);
      switch (s.type) {
        case 'text': await say(zone, world, save, s.text || '', !!s.ai); break;
        case 'choice': {
          const opts = (s.options || []).filter(o => String(o.label || '').trim());
          if (!opts.length) break;
          save.pendingChoice = { prompt: sub(s.prompt || '', null, person(zone, save.activePersonaId)), options: opts.map(o => ({ label: o.label, do: o.do || [] })), rest: list.slice(i + 1), ctx, ruleId: ctx.ruleId };
          return 'halt';
        }
        case 'state': for (const id of ids()) if (world.states.some(x => x.id === s.status && (!x.owner || x.owner === id))) { save.chars[id].status = s.status; if (s.status === 'dead') save.chars[id].burst = true; } break;
        case 'pose': for (const id of ids()) if (world.poses.some(x => x.id === s.pose)) { save.chars[id].pose = s.pose; save.chars[id].poseOn = s.on || ''; } break;
        case 'mute': for (const id of ids()) save.chars[id].muted = s.on !== false; break;
        case 'activity': for (const id of ids()) save.chars[id].activity = clip(sub(s.text || '', person(zone, id), person(zone, save.activePersonaId)), 120); break;
        case 'move': if (zone.rooms.some(r => r.id === s.roomId)) for (const id of ids()) { const st = save.chars[id]; st.roomId = s.roomId; st.pose = 'standing'; st.poseOn = ''; if (id === save.activePersonaId) { if (save.interaction) save.interaction = null; welcome(zone, save, s.roomId); } } break;
        case 'give': if (itemOf(world, s.itemId)) for (const id of ids()) save.chars[id].inventory.push({ id: newId('inst'), itemId: s.itemId }); break;
        case 'ground': if (itemOf(world, s.itemId)) { const room = s.roomId || ctx.roomId || save.chars[save.activePersonaId]?.roomId; (save.ground[room] = save.ground[room] || []).push({ id: newId('inst'), itemId: s.itemId }); } break;
        case 'fit': if (itemOf(world, s.itemId)) for (const id of ids()) fitItem(world, save, id, s.itemId); break;
        case 'remove': for (const id of ids()) removeItem(save, id, s.itemId); break;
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
          const cal = Number(realPumpInfo().calibrationTime) || 0;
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
      b = snapshot(save);
      // Interaction capacity checkpoints ("completes when Ivy reaches 120%").
      for (const e of events.filter(x => x.type === 'capacity' && x.to > x.from)) {
        for (const r of zone.rooms || []) for (const x of r.interactions || []) {
          if (save.ixState[x.id]?.done && x.once !== false) continue;
          for (const c of x.completeWhen || []) {
            const who = c.who === 'persona' ? save.activePersonaId : c.who;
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
  async function act(zone, world, save, body) {
    sync(zone, save);
    const before = snapshot(save);
    if (save.pendingChoice && body?.type !== 'ruleChoice' && body?.type !== 'switchPersona') throw new Error('make a choice first');
    if (body?.type === 'ruleChoice') { await pickChoice(zone, world, save, body.index); await afterChange(zone, world, save, before); return save; }
    await actInner(zone, world, save, body);
    await afterChange(zone, world, save, before);
    return save;
  }
  async function actInner(zone, world, save, body) {
    const type = body?.type;
    const P = person(zone, save.activePersonaId);
    if (type === 'intro') {
      if (!save.introShown) {
        save.introShown = true;
        const intro = P?.intro?.trim() ? P.intro : zone.intro; // a persona's own intro replaces the zone's
        if (intro) log(save, sub(intro, null, P), 'intro');
        if (save.chars[save.activePersonaId]) welcome(zone, save, save.chars[save.activePersonaId].roomId);
      }
      return save;
    }
    if (type === 'start') { await startInteraction(zone, world, save, Array.isArray(body.members) ? body.members : [], body.ixId); return save; }
    if (type === 'completeIx') {
      // "Mark done" during a written interaction's scene (or any offered one here).
      const ixId = body.ixId || save.interaction?.ixId;
      if (!ixId) throw new Error('no interaction to complete');
      await completeIx(zone, world, save, ixId, 'marked done');
      return save;
    }
    if (type === 'end') { await endInteraction(zone, world, save); return save; }
    if (type === 'say' || (type === 'choose' && save.interaction?.options?.[body.index]?.say)) {
      const ia = save.interaction;
      if (!ia) throw new Error('talk to someone first — pick a group');
      if (save.chars[save.activePersonaId]?.muted) throw new Error(`${P.name} is muted and can't speak`);
      const said = type === 'say' ? clip(body.text, 600) : ia.options[body.index].say;
      if (!said) throw new Error('say something');
      ia.messages.push({ kind: 'speech', who: P.name, text: said.replace(/^["“]+|["”]+$/g, '') });
      memory.add(save, { kind: 'moment', text: `${P.name} said: "${said.replace(/^["“]+|["”]+$/g, '')}"`, who: [save.activePersonaId, ...ia.members], roomId: ia.roomId, ixId: ia.ixId || '', iaId: ia.id });
      const ev = tick(zone, world, save);
      ev.forEach(t => log(save, t, 'burst'));
      await narrate(zone, world, save, `${P.name} says: "${said}"${ev.length ? `\n${ev.join('\n')}` : ''}`);
      return save;
    }
    const action = type === 'choose' ? save.interaction?.options?.[body.index]?.action : body;
    if (!action) throw new Error('that option is gone');
    const r = apply(zone, world, save, action);
    if (r.noTurn) { log(save, r.text, 'system'); return save; }
    if (action.type === 'move' && !save.interaction) {
      const fl = await flavor(zone, world, save, r.text);
      log(save, fl ? `${r.text} ${fl}` : r.text, 'action');
      welcome(zone, save, save.chars[save.activePersonaId].roomId);
      tick(zone, world, save).forEach(t => log(save, t, /💥/.test(t) ? 'burst' : 'event'));
      return save;
    }
    const ev = tick(zone, world, save);
    if (save.interaction) {
      save.interaction.messages.push({ kind: 'action', text: r.text });
      ev.forEach(t => { save.interaction.messages.push({ kind: 'action', text: t }); log(save, t, 'burst'); });
      await narrate(zone, world, save, [r.text, ...ev].join('\n'));
    } else {
      const fl = r.small ? await flavor(zone, world, save, r.text) : null;
      log(save, fl ? `${r.text} ${fl}` : r.text, 'action');
      ev.forEach(t => log(save, t, 'burst'));
    }
    return save;
  }

  async function enhanceSpeech(zone, save, text) {
    const P = person(zone, save.activePersonaId);
    const voice = personaProfile.voiceBlock(libraryPersona(P), P?.name, (t) => sub(t, P, P)).trim();
    const out = await llm(`Rewrite a line of dialogue so it sounds like ${P?.name || 'the speaker'} would say it. Keep the meaning and roughly the length. Output only the line, no quotes, no narration.`,
      `${P?.personality ? `${P.name}'s personality: ${clip(sub(P.personality, P, P), 600)}\n` : ''}${voice ? `${voice}\n` : ''}Line: ${clip(text, 400)}\nRewritten:`, 90, 0.8);
    return clip(out.split('\n')[0].replace(/^["“]+|["”]+$/g, ''), 400);
  }

  // Live pump second: step, then fire rules for what changed (capacity checkpoints, bursts).
  async function liveTick(zone, world, save, dt) {
    const before = snapshot(save);
    const evs = liveStep(zone, world, save, dt);
    await afterChange(zone, world, save, before);
    return evs;
  }
  return { newSave, sync, view, act, enhanceSpeech, liveStep, liveTick, isLive, stopAllPumps };
};
