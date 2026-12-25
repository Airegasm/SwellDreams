/**
 * Zones & World (MUD-style campaigns). Plan: .claude/plans/zones-world-2026-12-22.md
 *
 * World  (data/world.json)           — global equip slots + reusable items.
 * Zone   (data/zones/<id>/zone.json) — scenario, intro, burst rules, master equip list, rooms
 *                                      (exits, furniture, ground items) and zone characters
 *                                      (copies of library cards/personas with inventory + equipment).
 *
 * Items attach to body slots or to other items (electric pump → retention nozzle → anal). Every
 * equipped instance is { id, itemId, on: { slot } | { item: <instanceId> } }; a slot or an item
 * holds one thing. The engine owns this state; the LLM only narrates (phase 2).
 */
const fs = require('fs');
const { ATTITUDES } = require('./story-state');
const path = require('path');
const { saveProblem, refusal } = require('./minor-check');
const { atomicWriteJson } = require('../utils/atomic-write');

const SLOT_SEED = [
  ['breasts', 'Breasts'], ['upper-belly', 'Upper belly'], ['lower-belly', 'Lower belly'],
  ['side-belly', 'Side belly'], ['navel', 'Navel'], ['anal', 'Anal'],
].map(([id, name]) => ({ id, name }));

const ITEM_SEED = [
  { id: 'nipple-clamps', name: 'Nipple clamps', attachTo: { slots: ['breasts'], items: [] }, burstPoints: 0 },
  { id: 'ratchet-strap', name: 'Ratchet isolation strap', description: 'Cinches the belly into segments; tighter means riskier.', attachTo: { slots: ['upper-belly', 'lower-belly'], items: [] }, burstPoints: 0.5 },
  { id: 'inflatable-corset', name: 'Inflatable corset', attachTo: { slots: ['upper-belly', 'lower-belly'], items: [] }, burstPoints: 0.5 },
  { id: 'peritoneal-catheter', name: 'Peritoneal catheter', attachTo: { slots: ['side-belly'], items: [] }, burstPoints: 0 },
  { id: 'vacuum-cylinder', name: 'Vacuum cylinder', description: 'Navel suction cup.', attachTo: { slots: ['navel'], items: [] }, burstPoints: 1, activeOnly: true, pump: true, pumpKind: 'electric', flow: 0 },
  { id: 'retention-nozzle', name: 'Retention nozzle', attachTo: { slots: ['anal'], items: [] }, burstPoints: 0 },
  { id: 'electric-pump', name: 'Electric pump', attachTo: { slots: [], items: ['retention-nozzle', 'peritoneal-catheter'] }, burstPoints: 0, pump: true, pumpKind: 'electric', flow: 25, realDevice: true },
  { id: 'hand-pump', name: 'Hand bulb', attachTo: { slots: [], items: ['retention-nozzle', 'peritoneal-catheter'] }, burstPoints: 0, pump: true, pumpKind: 'manual', ccPerUse: 40 },
  { id: 'bicycle-pump', name: 'Bicycle pump', attachTo: { slots: [], items: ['retention-nozzle', 'peritoneal-catheter'] }, burstPoints: 0, pump: true, pumpKind: 'manual', ccPerUse: 200 },
];

// States: canAct = can take actions / wander; meet = can be in a scene. 'awake' and 'dead' always
// exist (dead is what a burst sets) — they can be renamed but not deleted.
const STATE_SEED = [
  { id: 'awake', name: 'Awake', canAct: true, meet: true },
  { id: 'asleep', name: 'Asleep', canAct: false, meet: true },
  { id: 'unconscious', name: 'Unconscious', canAct: false, meet: true },
  { id: 'dead', name: 'Dead', canAct: false, meet: false },
];
// What the belly looks/feels like at each burst-risk score. Cumulative: at 2 points the prompt gets
// the 1-point sign AND the 2-point sign.
const SIGN_SEED = [
  [1, 'navel bulging outward'], [2, 'stretch marks spreading across the skin'], [3, 'skin shiny and drum-tight'],
  [4, 'veins showing, deep creaking and sharp aches'], [4.5, 'trembling on the edge — any more and it gives'],
].map(([points, text]) => ({ points, text }));
const POSE_SEED = ['standing', 'sitting', 'lying', 'kneeling'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1) }));
const str = (v, max) => String(v ?? '').slice(0, max);
const num = (v, def, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const newId = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const ids = (arr, max = 200) => (Array.isArray(arr) ? arr : []).map(x => str(x, 64)).filter(x => SAFE_ID.test(x)).slice(0, max);

// ---------------------------------------------------------------- World
// Item types (for sorting/display and the AI's sense of what a thing is). Pumps are always 'pump'.
const ITEM_KINDS = ['pump', 'connector', 'restraint', 'clothing', 'toy', 'tool', 'other'];
function guessKind(it) {
  const t = `${it?.id || ''} ${it?.name || ''}`.toLowerCase();
  if (/nozzle|catheter|cylinder|plug|tube|hose|valve|adapter|splitter/.test(t)) return 'connector';
  if (/strap|corset|cuff|gag|clamp|belt|harness|rope|collar|restrain|chastity/.test(t)) return 'restraint';
  if (/suit|dress|shirt|pants|top|bra|panties|outfit|corset/.test(t)) return 'clothing';
  if (/vibe|vibrator|dildo|toy/.test(t)) return 'toy';
  return 'other';
}
function cleanItem(it) {
  if (it?.kind) it = { ...it, pump: it.kind === 'pump' };
  const id = SAFE_ID.test(String(it?.id || '')) ? String(it.id) : (slug(it?.name) || newId('item'));
  return {
    id, name: str(it?.name || 'Item', 80), description: str(it?.description, 1000),
    attachTo: { slots: ids(it?.attachTo?.slots, 50), items: ids(it?.attachTo?.items, 50) },
    burstPoints: num(it?.burstPoints, 0, 0, 100),
    activeOnly: !!it?.activeOnly,   // points count only while it's running/in use
    pump: it?.kind ? it.kind === 'pump' : !!it?.pump,
    // electric: on/off, runs in real time at `flow` cc/sec (on the played persona with realDevice it
    // latches the real pump and fills at its calibrated rate). manual: each squeeze/stroke = ccPerUse;
    // used on the played persona it runs the real pump for exactly that share (calibration).
    pumpKind: it?.pump ? (it?.pumpKind === 'manual' ? 'manual' : 'electric') : '',
    flow: it?.pump && it?.pumpKind !== 'manual' ? num(it?.flow, 25, 0, 2000) : 0,
    ccPerUse: it?.pump && it?.pumpKind === 'manual' ? num(it?.ccPerUse, 40, 1, 5000) : 0,
    // Drives the real pump when used on the persona you play; off = stage prop (story only).
    // Manual pumps always did, so they default on.
    // (Items saved before types existed stored false for every manual pump — those stay real.)
    realDevice: !!it?.pump && (it?.pumpKind === 'manual' ? (it?.kind ? it?.realDevice !== false : true) : !!it?.realDevice),
    kind: ITEM_KINDS.includes(it?.kind) ? it.kind : it?.pump ? 'pump' : guessKind(it),
    medium: it?.pump ? (['gas', 'liquid'].includes(it?.medium) ? it.medium : 'air') : '', // liquid pumps carry a fluid
    // Stays in the room: can't be picked up; hooked up by hose from where it stands (tanks, wall taps).
    stationary: it?.stationary !== undefined ? !!it.stationary : ['helium_tank', 'fluid_pump', 'shower_hose'].includes(String(it?.id)),
    // Prose the AI uses (from the old Story Devices library + Scene-tab pump devices):
    usage: str(it?.usage, 1000),          // how it's put on / used
    roundNotes: str(it?.roundNotes, 2000), // one line per reply while in use (story item)
    endText: str(it?.endText, 1000),       // when it comes off
    operate: str(it?.operate, 500),        // pumps: how it's worked
    never: str(it?.never, 500),            // pumps: what it never does (keeps the AI honest)
  };
}
function cleanWorld(w) {
  const seenS = new Set(); const seenI = new Set();
  const slots = (Array.isArray(w?.slots) ? w.slots : []).map(s => ({ id: SAFE_ID.test(String(s?.id || '')) ? String(s.id) : (slug(s?.name) || newId('slot')), name: str(s?.name || 'Slot', 60) }))
    .filter(s => !seenS.has(s.id) && seenS.add(s.id)).slice(0, 100);
  const items = (Array.isArray(w?.items) ? w.items : []).map(cleanItem).filter(i => !seenI.has(i.id) && seenI.add(i.id)).slice(0, 1000);
  const seenSt = new Set(); const seenP = new Set();
  const states = (Array.isArray(w?.states) ? w.states : STATE_SEED).map(x => ({ id: SAFE_ID.test(String(x?.id || '')) ? String(x.id) : (slug(x?.name) || newId('state')), name: str(x?.name || 'State', 40), canAct: !!x?.canAct, meet: !!x?.meet }))
    .filter(x => !seenSt.has(x.id) && seenSt.add(x.id)).slice(0, 50);
  for (const req of ['awake', 'dead']) if (!seenSt.has(req)) states.push({ ...STATE_SEED.find(x => x.id === req) });
  const aw = states.find(x => x.id === 'awake'); aw.canAct = true; aw.meet = true;
  const dd = states.find(x => x.id === 'dead'); dd.canAct = false; dd.meet = false;
  const poses = (Array.isArray(w?.poses) ? w.poses : POSE_SEED).map(x => ({ id: SAFE_ID.test(String(x?.id || '')) ? String(x.id) : (slug(x?.name) || newId('pose')), name: str(x?.name || 'Pose', 40) }))
    .filter(x => !seenP.has(x.id) && seenP.add(x.id)).slice(0, 50);
  if (!poses.some(x => x.id === 'standing')) poses.unshift({ id: 'standing', name: 'Standing' });
  // Drop references to slots/items that no longer exist.
  for (const it of items) {
    it.attachTo.slots = it.attachTo.slots.filter(s => seenS.has(s));
    it.attachTo.items = it.attachTo.items.filter(i => seenI.has(i) && i !== it.id);
  }
  const signs = (Array.isArray(w?.burstSigns) ? w.burstSigns : SIGN_SEED)
    .map(x => ({ points: num(x?.points, 1, 0, 100), text: str(x?.text, 200) })).filter(x => x.text.trim()).slice(0, 50)
    .sort((a, b) => a.points - b.points);
  // Universal furniture: defined once here, placed in any room (rooms link it by furnId).
  const seenF = new Set();
  const furniture = (Array.isArray(w?.furniture) ? w.furniture : []).map(x => ({ id: SAFE_ID.test(String(x?.id || '')) ? String(x.id) : newId('wf'), name: str(x?.name || 'Furniture', 80), description: str(x?.description, 1000) }))
    .filter(x => !seenF.has(x.id) && seenF.add(x.id)).slice(0, 300);
  return { slots, items, states, poses, burstSigns: signs, furniture };
}

// ---------------------------------------------------------------- Equipment rules (shared by editor + engine)
// Valid places to put `itemId` on a character: free matching slots, and equipped instances of an
// accepted parent item that don't already carry something.
function validTargets(world, equipped, itemId) {
  const item = world.items.find(i => i.id === itemId);
  if (!item) return [];
  const usedSlots = new Set(equipped.filter(e => e.on?.slot).map(e => e.on.slot));
  const usedParents = new Set(equipped.filter(e => e.on?.item).map(e => e.on.item));
  const out = [];
  for (const s of item.attachTo.slots) if (!usedSlots.has(s)) out.push({ slot: s });
  for (const e of equipped) if (item.attachTo.items.includes(e.itemId) && !usedParents.has(e.id)) out.push({ item: e.id });
  return out;
}
// Keep only attachments that are still valid (item exists, target free and accepted), in order,
// so a parent must precede its children. Invalid ones go back to the inventory.
function cleanLoadout(world, equippedIn, inventoryIn, allowed) {
  const ok = (itemId) => world.items.some(i => i.id === itemId) && (!allowed || allowed.has(itemId));
  // Optional per-instance name ("Helium Tank 1") and, for pumps on someone, who is holding it.
  const extra = (x) => ({ ...(String(x?.name || '').trim() ? { name: String(x.name).trim().slice(0, 60) } : {}), ...(x?.heldBy ? { heldBy: String(x.heldBy).slice(0, 64) } : {}) });
  const inventory = (Array.isArray(inventoryIn) ? inventoryIn : []).filter(x => ok(x?.itemId)).map(x => ({ id: SAFE_ID.test(String(x.id || '')) ? String(x.id) : newId('inst'), itemId: String(x.itemId), ...extra(x), heldBy: undefined }));
  const equipped = [];
  for (const e of (Array.isArray(equippedIn) ? equippedIn : [])) {
    if (!ok(e?.itemId)) continue;
    const inst = { id: SAFE_ID.test(String(e.id || '')) ? String(e.id) : newId('inst'), itemId: String(e.itemId), ...extra(e) };
    const want = e.on?.slot ? { slot: String(e.on.slot) } : e.on?.item ? { item: String(e.on.item) } : null;
    const fits = want && validTargets(world, equipped, inst.itemId).some(t => (t.slot && t.slot === want.slot) || (t.item && t.item === want.item));
    if (fits) equipped.push({ ...inst, on: want }); else inventory.push(inst);
  }
  return { equipped, inventory: inventory.slice(0, 200) };
}
// Burst risk points from equipment (active-only items count only while running). Capacity never adds points.
function equipPoints(world, equipped, running = new Set()) {
  let p = 0;
  for (const e of equipped) {
    const it = world.items.find(i => i.id === e.itemId);
    if (it && (!it.activeOnly || running.has(e.id))) p += it.burstPoints;
  }
  return Math.round(p * 100) / 100;
}

// ---------------------------------------------------------------- Zone rules
// Rules are free-form step trees (see zone-engine.js); keep them bounded: plain data, clipped
// strings, limited depth/size. Rules scoped to a room/person that no longer exists are dropped.
function cleanData(v, depth = 0) {
  if (depth > 12) return null;
  if (typeof v === 'string') return v.slice(0, 4000);
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 60).map(x => cleanData(x, depth + 1));
  if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v).slice(0, 40)) if (/^[a-zA-Z_]\w{0,30}$/.test(k)) o[k] = cleanData(x, depth + 1); return o; }
  return null;
}
function cleanRules(rules, roomIds, charIds) {
  return (Array.isArray(rules) ? rules : []).slice(0, 300).map(r => {
    const c = cleanData(r) || {};
    const t = c.scope?.type;
    const scope = t === 'room' && roomIds.has(c.scope.id) ? { type: 'room', id: c.scope.id } : t === 'person' && charIds.has(c.scope.id) ? { type: 'person', id: c.scope.id } : t === 'room' || t === 'person' ? null : { type: 'zone' };
    if (!scope) return null;
    return { ...c, id: SAFE_ID.test(String(c.id || '')) ? String(c.id) : newId('zr'), name: str(c.name || 'Rule', 80), scope, when: c.when && typeof c.when === 'object' ? c.when : { type: 'enter' }, do: Array.isArray(c.do) ? c.do : [] };
  }).filter(Boolean);
}

// ---------------------------------------------------------------- Zones
function cleanZone(z, world) {
  const allowed = null; // any World item can be placed (the old per-zone equip list is gone)
  const rooms = (Array.isArray(z?.rooms) ? z.rooms : []).slice(0, 200).map(r => ({
    id: SAFE_ID.test(String(r?.id || '')) ? String(r.id) : newId('room'),
    name: str(r?.name || 'Room', 80), subScenario: str(r?.subScenario, 30000),
    stateStart: num(r?.stateStart, 0, -1000, 1000), // the room's state number at the start of a playthrough
    // Written interactions: a named scene with set people, offered while the room state allows,
    // judged done against its goal when the scene ends (one-time ones then stop being offered).
    interactions: (Array.isArray(r?.interactions) ? r.interactions : []).slice(0, 40).map(x => ({
      id: SAFE_ID.test(String(x?.id || '')) ? String(x.id) : newId('ix'),
      name: str(x?.name || 'Interaction', 80), short: str(x?.short, 40), description: str(x?.description, 2000),
      // Capacity checkpoints that complete it: someone (a member or the persona) reaching N%.
      completeWhen: (Array.isArray(x?.completeWhen) ? x.completeWhen : []).slice(0, 10).map(c => ({ who: str(c?.who || 'persona', 64), percent: num(c?.percent, 100, 1, 300) })),
      members: ids(x?.members, 20), once: x?.once !== false,
      minState: x?.minState === '' || x?.minState === null || x?.minState === undefined ? null : num(x.minState, 0, -1000, 1000),
      maxState: x?.maxState === '' || x?.maxState === null || x?.maxState === undefined ? null : num(x.maxState, 0, -1000, 1000),
      onComplete: Array.isArray(x?.onComplete) ? cleanData(x.onComplete) : [],
      // Only offered while these hold (same conditions as rules: capacity, state, room state, done).
      only: Array.isArray(x?.only) ? cleanData(x.only).slice(0, 10) : [],
      // How it reads in the list/menu under conditions (first match wins), e.g. persona ≥ 100%.
      variants: (Array.isArray(x?.variants) ? x.variants : []).slice(0, 10).map(v => ({ only: Array.isArray(v?.only) ? cleanData(v.only).slice(0, 10) : [], description: str(v?.description, 2000), short: str(v?.short, 40) })),
    })),
    // Shown to the player on entering: welcome on the first visit only, description every time.
    // (Old "show welcome every time" rooms become a description.)
    welcome: r?.welcomeEvery && !r?.description ? '' : str(r?.welcome, 4000),
    description: str(r?.description || (r?.welcomeEvery ? r?.welcome : ''), 4000),
    exits: (Array.isArray(r?.exits) ? r.exits : []).slice(0, 20).map(x => ({ id: SAFE_ID.test(String(x?.id || '')) ? String(x.id) : newId('exit'), label: str(x?.label, 60), to: str(x?.to, 64) })),
    furniture: (Array.isArray(r?.furniture) ? r.furniture : []).slice(0, 50).map(f => {
      const base = { id: SAFE_ID.test(String(f?.id || '')) ? String(f.id) : newId('furn'), name: str(f?.name || 'Furniture', 80), description: str(f?.description, 1000) };
      const wf = f?.furnId && (world.furniture || []).find(x => x.id === f.furnId);
      // Linked to World furniture: name/description follow the World copy (kept here as a snapshot).
      return wf ? { ...base, furnId: wf.id, name: wf.name, description: wf.description } : base;
    }),
    groundItems: cleanLoadout(world, [], r?.groundItems, allowed).inventory,
  }));
  const roomIds = new Set(rooms.map(r => r.id));
  for (const r of rooms) r.exits = r.exits.filter(x => roomIds.has(x.to));
  const chars = (Array.isArray(z?.chars) ? z.chars : []).slice(0, 100).map(c => {
    // A person's own states (only they can be in them), alongside the World list.
    const own = (Array.isArray(c?.states) ? c.states : []).slice(0, 30).map(s => ({
      id: /^own-[a-z0-9_-]{1,60}$/i.test(String(s?.id || '')) ? String(s.id) : newId('own'),
      name: str(s?.name || 'State', 40), canAct: !!s?.canAct, meet: s?.meet !== false,
    })).filter((s, i, a) => !world.states.some(w => w.id === s.id) && a.findIndex(x => x.id === s.id) === i);
    const lo = cleanLoadout(world, c?.equipped, c?.inventory, allowed);
    return {
      id: SAFE_ID.test(String(c?.id || '')) ? String(c.id) : newId('zc'),
      kind: c?.kind === 'persona' ? 'persona' : 'char', sourceId: str(c?.sourceId, 100),
      name: str(c?.name || 'Character', 80), description: str(c?.description, 60000), personality: str(c?.personality, 20000),
      gender: ['female', 'male', 'nonbinary'].includes(c?.gender) ? c.gender : '',
      avatar: str(c?.avatar, 400), capacity: num(c?.capacity, 0, 0, 200),
      roomId: roomIds.has(c?.roomId) ? c.roomId : (rooms[0]?.id || ''),
      activity: str(c?.activity, 200), ...lo,
      enabled: c?.enabled !== false,
      muted: !!c?.muted, // starts unable to speak (set/unset in play)
      callBy: ['anyone', 'player'].includes(c?.callBy) || SAFE_ID.test(String(c?.callBy || '')) ? String(c.callBy) : '', // who may call them into another room
      initiative: c?.initiative !== false, // may act on their own in scenes (when the zone allows it)
      emotion: str(c?.emotion, 30), outfit: str(c?.outfit, 200), restraint: str(c?.restraint, 200), // starting scene state
      attitude: ATTITUDES.includes(c?.attitude) ? c.attitude : '', // starting attitude towards the player
      painTolerance: ['very_low', 'low', 'high', 'very_high'].includes(c?.painTolerance) ? c.painTolerance : '',
      states: own,
      ...(c?.kind === 'persona' ? { role: ['gives', 'both'].includes(c?.role) ? c.role : '', scenario: str(c?.scenario, 20000), intro: str(c?.intro, 8000) } : {}), // persona: their side of the story
      status: world.states.some(x => x.id === c?.status) || own.some(x => x.id === c?.status) ? c.status : 'awake',
      pose: world.poses.some(x => x.id === c?.pose) ? c.pose : 'standing',
      burstMod: num(c?.burstMod, 0, -50, 50),
      volume: num(c?.volume, 0, 0, 100000), // cc at 100% (0 = default: the player's volume setting for personas, 8000 for characters) // personal ±% on both burst thresholds (sturdier / more fragile)
      poseOn: str(c?.poseOn, 64), // furniture id in their room ('' = the floor)
    };
  });
  for (const c of chars) {
    const room = rooms.find(r => r.id === c.roomId);
    if (!room?.furniture.some(f => f.id === c.poseOn)) c.poseOn = '';
  }
  return {
    id: z.id, name: str(z?.name || 'New zone', 80), scenario: str(z?.scenario, 60000), lore: str(z?.lore, 200000), intro: str(z?.intro, 8000),
    burst: { points: num(z?.burst?.points, 5, 0.5, 100), capPercent: num(z?.burst?.capPercent, 130, 100, 300) },
    npcActions: !!z?.npcActions,
    autoTrack: z?.autoTrack !== false,                  // read each scene reply and keep people's state in step (default on)                        // characters may take one real action per scene reply
    wanderChance: num(z?.wanderChance, 0, 0, 100),        // % per turn an idle awake character moves rooms
    realPumpSeconds: num(z?.realPumpSeconds, 3, 1, 30),   // real pump run per turn while a real pump item runs on the persona
    startPersonaId: str(z?.startPersonaId, 64),
    startRoomId: roomIds.has(z?.startRoomId) ? z.startRoomId : (rooms[0]?.id || ''),
    rooms: (() => { const cid = new Set(chars.map(c => c.id)); for (const r of rooms) for (const x of r.interactions) x.members = x.members.filter(m => cid.has(m)); return rooms; })(),
    chars, rules: cleanRules(z?.rules, roomIds, new Set(chars.map(c => c.id))), createdAt: num(z?.createdAt, Date.now(), 0, 9e15), updatedAt: Date.now(),
  };
}

module.exports = function initZones(ctx) {
  const { app, DATA_DIR, loadAllCharacters, loadAllPersonas, isPerCharStorageActive, loadData, DATA_FILES } = ctx;
  const WORLD_PATH = path.join(DATA_DIR, 'world.json');
  const ZONES_DIR = path.join(DATA_DIR, 'zones');

  const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } };
  // ---- rev 3: World items become THE device list (Scene-tab pump devices + Story Devices merged in).
  function renameRefs(map) {
    if (!Object.keys(map).length || !fs.existsSync(ZONES_DIR)) return;
    const r = (id) => map[id] || id;
    const inst = (x) => (x && x.itemId ? { ...x, itemId: r(x.itemId) } : x);
    for (const d of fs.readdirSync(ZONES_DIR).filter(x => SAFE_ID.test(x))) {
      const z = readJson(zonePath(d));
      if (z) {
        z.masterItems = (z.masterItems || []).map(r);
        for (const room of z.rooms || []) room.groundItems = (room.groundItems || []).map(inst);
        for (const c of z.chars || []) { c.inventory = (c.inventory || []).map(inst); c.equipped = (c.equipped || []).map(inst); }
        atomicWriteJson(zonePath(d), z);
      }
      const sd = path.join(ZONES_DIR, d, 'saves');
      if (!fs.existsSync(sd)) continue;
      for (const f of fs.readdirSync(sd).filter(x => x.endsWith('.json'))) {
        const sv = readJson(path.join(sd, f));
        if (!sv) continue;
        for (const st of Object.values(sv.chars || {})) { st.inventory = (st.inventory || []).map(inst); st.equipped = (st.equipped || []).map(inst); }
        for (const k of Object.keys(sv.ground || {})) sv.ground[k] = (sv.ground[k] || []).map(inst);
        atomicWriteJson(path.join(sd, f), sv);
      }
    }
  }
  function consolidate(w) {
    const items = w.items || (w.items = []);
    const map = {};
    const rename = (from, to) => {
      const it = items.find(i => i.id === from);
      if (!it || items.some(i => i.id === to)) return;
      it.id = to; map[from] = to;
      for (const o of items) if (o.attachTo?.items) o.attachTo.items = o.attachTo.items.map(x => (x === from ? to : x));
    };
    // My seeded pumps take the Scene-tab ids so cards/rules that store those ids keep resolving.
    rename('hand-pump', 'bulb'); rename('bicycle-pump', 'bike'); rename('electric-pump', 'electric_fixed');
    const ports = ['retention-nozzle', 'peritoneal-catheter'].filter(id => items.some(i => i.id === id));
    const PD = ctx.PUMP_DEVICES || {};
    const kindOf = { bulb: ['manual', 40], bike: ['manual', 200] };
    const flowOf = { electric_fixed: 25, electric: 25, enema_bag: 4, fluid_pump: 8, shower_hose: 10, helium_tank: 30 };
    const mediumOf = { enema_bag: 'liquid', fluid_pump: 'liquid', shower_hose: 'liquid', helium_tank: 'gas' };
    for (const [id, d] of Object.entries(PD)) {
      let it = items.find(i => i.id === id);
      const nm = { electric_fixed: 'Electric air pump (on/off)', electric: 'Electric air pump (speed dial)', bulb: 'Hand bulb', bike: 'Bicycle pump' }[id] || (d.label[0].toUpperCase() + d.label.slice(1));
      if (!it) {
        it = { id, name: nm, attachTo: { slots: [], items: ports }, burstPoints: 0, pump: true };
        if (kindOf[id]) { it.pumpKind = 'manual'; it.ccPerUse = kindOf[id][1]; } else { it.pumpKind = 'electric'; it.flow = flowOf[id] ?? 25; it.realDevice = id === 'electric_fixed' || id === 'electric'; }
        items.push(it);
      }
      if (id === 'electric_fixed' && it.name === 'Electric pump') it.name = nm;
      it.description = it.description || d.desc || '';
      it.operate = it.operate || d.operate || '';
      it.never = it.never || d.never || '';
      it.medium = it.medium || mediumOf[id] || 'air';
    }
    // Story Devices library → items (prose kept). Same name (ignoring case / plural) = one item,
    // keeping the Story Device id so stories and rules that point at it still work.
    const norm = (n) => String(n || '').toLowerCase().trim().replace(/s$/, '');
    for (const dv of (ctx.storyDevicesFile ? readJson(ctx.storyDevicesFile) : null) || []) {
      if (!dv?.id || !dv?.name) continue;
      let it = items.find(i => i.id === dv.id) || items.find(i => !i.pump && norm(i.name) === norm(dv.name));
      if (it && it.id !== dv.id && SAFE_ID.test(dv.id)) rename(it.id, dv.id);
      if (!it) { it = { id: dv.id, name: dv.name, attachTo: { slots: [], items: [] }, burstPoints: 0 }; items.push(it); }
      for (const k of ['description', 'usage', 'roundNotes', 'endText']) if (!it[k] && dv[k]) it[k] = dv[k];
    }
    renameRefs(map);
    if (Object.keys(map).length) console.log('[World] consolidated device lists; renamed', map);
  }

  function loadWorld() {
    const w0 = readJson(WORLD_PATH);
    const w3 = w0 ? migrateTo3(w0) : null;
    if (w3) return w3;
    const seeded = { ...cleanWorld({ slots: SLOT_SEED, items: ITEM_SEED }), rev: 2 };
    return migrateTo3(seeded) || seeded;
  }
  function migrateTo3(w) {
    if ((w.rev || 1) >= 3) return { ...cleanWorld(w), rev: 3 };
    if ((w.rev || 1) < 2) {
      // rev 2: pumps get a kind (electric/manual) + cc values; the seeded hand pump becomes a 40cc bulb.
      for (const it of w.items || []) {
        if (!it.pump || it.pumpKind) continue;
        const manual = /hand|bulb|bike|bicycle|manual/i.test(`${it.id} ${it.name}`);
        it.pumpKind = manual ? 'manual' : 'electric';
        if (manual) { it.ccPerUse = /bike|bicycle/i.test(it.name) ? 200 : 40; if (it.id === 'hand-pump' && it.name === 'Hand pump') it.name = 'Hand bulb'; }
        else it.flow = it.id === 'vacuum-cylinder' ? 0 : 25;
      }
      if (!(w.items || []).some(i => i.id === 'bicycle-pump') && (w.items || []).some(i => i.id === 'hand-pump')) w.items.push(ITEM_SEED.find(i => i.id === 'bicycle-pump'));
    }
    consolidate(w);
    const out = { ...cleanWorld(w), rev: 3 };
    atomicWriteJson(WORLD_PATH, out);
    return out;
  }
  // Story-item view of the World (what Story Rules / Scene tab / Creator used to read from the
  // Story Devices library): every item that isn't a pump.
  function storyDevices() {
    return loadWorld().items.filter(i => !i.pump).map(i => ({ id: i.id, name: i.name, description: i.description, usage: i.usage, endText: i.endText, roundNotes: i.roundNotes }));
  }
  // Save from the old Story Devices editors: update/add those items; non-pump items missing from
  // the list are deleted (it's the full list, as before).
  function putStoryDevices(list) {
    const w = loadWorld();
    const keep = new Set();
    for (const d of list) {
      if (!d?.id || !String(d.name || '').trim()) continue;
      const id = SAFE_ID.test(String(d.id)) ? String(d.id) : newId('item');
      keep.add(id);
      const it = w.items.find(i => i.id === id);
      const prose = { name: String(d.name).trim(), description: d.description || '', usage: d.usage || '', endText: d.endText || '', roundNotes: d.roundNotes || '' };
      if (it) Object.assign(it, prose); else w.items.push({ id, ...prose, attachTo: { slots: [], items: [] }, burstPoints: 0 });
    }
    w.items = w.items.filter(i => i.pump || keep.has(i.id));
    const out = { ...cleanWorld(w), rev: 3 };
    atomicWriteJson(WORLD_PATH, out);
    return storyDevices();
  }
  // Pump device info for the chat prompts (Scene tab "pump device" ids are World item ids).
  function pumpDevice(id) {
    const it = loadWorld().items.find(i => i.id === id && i.pump);
    return it ? { key: it.id, label: it.name.toLowerCase(), desc: it.description || it.name, operate: it.operate || '', never: it.never || '', medium: it.medium, pumpKind: it.pumpKind, ccPerUse: it.ccPerUse } : null;
  }
  const zonePath = (id) => path.join(ZONES_DIR, id, 'zone.json');
  function loadZone(id) {
    const z = SAFE_ID.test(String(id || '')) ? readJson(zonePath(id)) : null;
    if (!z) return z;
    // Linked furniture always shows the World's current name/description.
    const wf = new Map((loadWorld().furniture || []).map(f => [f.id, f]));
    if (wf.size) for (const r of z.rooms || []) r.furniture = (r.furniture || []).map(f => (f.furnId && wf.has(f.furnId) ? { ...f, name: wf.get(f.furnId).name, description: wf.get(f.furnId).description } : f));
    return z;
  }
  function saveZone(z) { fs.mkdirSync(path.dirname(zonePath(z.id)), { recursive: true }); atomicWriteJson(zonePath(z.id), z); return z; }
  function listZones() {
    if (!fs.existsSync(ZONES_DIR)) return [];
    return fs.readdirSync(ZONES_DIR).filter(d => SAFE_ID.test(d)).map(loadZone).filter(Boolean)
      .map(z => ({ id: z.id, name: z.name, rooms: (z.rooms || []).length, chars: (z.chars || []).length, updatedAt: z.updatedAt }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  // ---- Built-in campaigns: data/factory/zones/<name>.json = { zone, items } (items = World items it uses).
  // Each is installed once. After that it is the user's: never overwritten, and not put back if deleted
  // (the Zones tab offers to add missing ones again).
  const FACTORY_ZONES = ctx.factoryZonesDir || path.join(DATA_DIR, 'factory', 'zones');
  const INSTALLED = path.join(DATA_DIR, '.campaigns-installed.json');
  const builtIns = () => (fs.existsSync(FACTORY_ZONES) ? fs.readdirSync(FACTORY_ZONES).filter(f => f.endsWith('.json')).sort().map(f => readJson(path.join(FACTORY_ZONES, f))) : [])
    .filter(b => b?.zone && SAFE_ID.test(String(b.zone.id || '')));
  function installBuiltIn(b) {
    const w = loadWorld();
    const missing = (b.items || []).filter(i => i?.id && !w.items.some(x => x.id === i.id));
    if (missing.length) { w.items.push(...missing); atomicWriteJson(WORLD_PATH, { ...cleanWorld(w), rev: 3 }); }
    return saveZone(cleanZone({ ...b.zone, createdAt: Date.now() }, loadWorld()));
  }
  try {
    const done = new Set(readJson(INSTALLED) || []);
    const fresh = builtIns().filter(b => !done.has(b.zone.id));
    for (const b of fresh) { if (!fs.existsSync(zonePath(b.zone.id))) installBuiltIn(b); done.add(b.zone.id); }
    if (fresh.length) { atomicWriteJson(INSTALLED, [...done]); console.log(`[Zones] built-in campaigns ready: ${fresh.map(b => b.zone.name).join(', ')}`); }
  } catch (e) { console.error('[Zones] built-in campaigns:', e.message); }
  // Before /api/zones/:id, or "builtin" would be read as a zone id.
  app.get('/api/zones/builtin', (req, res) => res.json({ campaigns: builtIns().map(b => ({ id: b.zone.id, name: b.zone.name, installed: fs.existsSync(zonePath(b.zone.id)) })) }));
  app.post('/api/zones/builtin/:id', (req, res) => {
    const b = builtIns().find(x => x.zone.id === req.params.id);
    if (!b) return res.status(404).json({ error: 'no such built-in campaign' });
    if (fs.existsSync(zonePath(b.zone.id))) return res.status(409).json({ error: `${b.zone.name} is already here. Delete it first to get the original back.` });
    res.json(installBuiltIn(b));
  });

  app.get('/api/world', (req, res) => res.json(loadWorld()));
  app.put('/api/world', (req, res) => {
    const w = { ...cleanWorld(req.body || {}), rev: 3 };
    atomicWriteJson(WORLD_PATH, w);
    res.json(w);
  });

  app.get('/api/zones', (req, res) => res.json({ zones: listZones() }));
  app.post('/api/zones', (req, res) => {
    const world = loadWorld();
    const room = { id: newId('room'), name: 'Entrance', subScenario: '', exits: [], furniture: [], groundItems: [] };
    res.json(saveZone(cleanZone({ id: newId('zone'), name: req.body?.name || 'New zone', rooms: [room], createdAt: Date.now() }, world)));
  });
  app.get('/api/zones/:id', (req, res) => {
    const z = loadZone(req.params.id);
    if (!z) return res.status(404).json({ error: 'zone not found' });
    res.json(z);
  });
  app.put('/api/zones/:id', (req, res) => {
    const z = loadZone(req.params.id);
    if (!z) return res.status(404).json({ error: 'zone not found' });
    const saved = saveZone(cleanZone({ ...req.body, id: z.id, createdAt: z.createdAt }, loadWorld()));
    // Pre-embed long authored text in the background (only new/changed paragraphs) so play is warm.
    try { lore.warm([saved.scenario, saved.lore, ...(saved.rooms || []).map(r => r.subScenario), ...(saved.chars || []).flatMap(c => [c.description, c.personality, c.scenario])]); } catch (e) { /* best effort */ }
    res.json(saved);
  });
  app.delete('/api/zones/:id', (req, res) => {
    if (!loadZone(req.params.id)) return res.status(404).json({ error: 'zone not found' });
    for (const k of [...cache.keys()]) if (k.startsWith(`${req.params.id}/`)) { const sv = cache.get(k); sv._deleted = true; engine.stop(sv, { pumps: true }); engine.stopAllPumps(sv); cache.delete(k); seen.delete(k); }
    fs.rmSync(path.join(ZONES_DIR, req.params.id), { recursive: true, force: true });
    res.json({ success: true });
  });

  // A brand-new person made right in the zone (not from the library).
  app.post('/api/zones/:id/people', (req, res) => {
    const z = loadZone(req.params.id);
    if (!z) return res.status(404).json({ error: 'zone not found' });
    const kind = req.body?.kind === 'persona' ? 'persona' : 'char';
    const c = { id: newId('zc'), kind, sourceId: '', name: str(req.body?.name || (kind === 'persona' ? 'New persona' : 'New character'), 80),
      description: '', personality: '', gender: '', avatar: '', roomId: z.startRoomId, capacity: 0, activity: '', inventory: [], equipped: [] };
    res.json({ zone: saveZone(cleanZone({ ...z, chars: [...(z.chars || []), c] }, loadWorld())), added: 1 });
  });

  // Copy a library character or persona into a zone. The zone scenario + room sub-scenario replace
  // the card's own scenario; the library card is never modified.
  app.post('/api/zones/:id/import', (req, res) => {
    const z = loadZone(req.params.id);
    if (!z) return res.status(404).json({ error: 'zone not found' });
    const { kind, sourceId, roomId } = req.body || {};
    let c;
    if (kind === 'persona') {
      const p = loadAllPersonas().find(x => x.id === sourceId);
      if (!p) return res.status(404).json({ error: 'persona not found' });
      const pr = String(p.pronouns || '').toLowerCase();
      c = { kind: 'persona', sourceId: p.id, name: p.displayName || 'Persona', avatar: p.avatar || '',
        description: [p.appearance, p.background].filter(Boolean).join('\n\n'), personality: p.personality || '',
        gender: pr.startsWith('she') ? 'female' : pr.startsWith('he') ? 'male' : pr.startsWith('they') ? 'nonbinary' : '' };
    } else {
      const all = isPerCharStorageActive() ? loadAllCharacters() : (loadData(DATA_FILES.characters) || []);
      const ch = all.find(x => x.id === sourceId);
      if (!ch) return res.status(404).json({ error: 'character not found' });
      const av = (v) => (typeof v === 'string' && !v.startsWith('data:') ? v : '');
      const mm = ch.multiChar?.enabled ? (ch.multiChar.characters || []).slice(1).filter(m => m?.name) : [];
      if (mm.length) {
        // Group card: in a zone the room is the group, so every member becomes their own person.
        // The card's own text is the shared setup → zone scenario if the zone has none yet.
        const people = mm.map(m => ({ kind: 'char', sourceId: `${ch.id}:${m.id}`, name: m.name, avatar: av(m.portrait) || av(ch.avatar),
          description: m.description || '', personality: m.personality || '', gender: m.gender || '', burstMod: (Number(ch.charBurstPercent) || 100) - 100 }));
        const no = underage(people);
        if (no) return res.status(422).json({ error: no, blocked: true });
        const added = people.map(p => ({ ...p, id: newId('zc'), roomId: roomId || z.startRoomId, capacity: 0, activity: '', inventory: [], equipped: [] }));
        const saved = saveZone(cleanZone({ ...z, scenario: z.scenario || ch.description || '', chars: [...(z.chars || []), ...added] }, loadWorld()));
        return res.json({ zone: saved, added: added.length });
      }
      c = { kind: 'char', sourceId: ch.id, name: ch.name, avatar: av(ch.avatar), burstMod: (Number(ch.charBurstPercent) || 100) - 100,
        description: ch.description || '', personality: ch.personality || '', gender: ch.gender || '' };
    }
    const no = underage([c]);
    if (no) return res.status(422).json({ error: no, blocked: true });
    const added = { ...c, id: newId('zc'), roomId: roomId || z.startRoomId, capacity: 0, activity: '', inventory: [], equipped: [] };
    const saved = saveZone(cleanZone({ ...z, chars: [...(z.chars || []), added] }, loadWorld()));
    res.json({ zone: saved, added: 1 });
  });

  // ---------------------------------------------------------------- playthroughs (save states)
  const memory = require('./zone-memory')({ zonesDir: ZONES_DIR, embed: ctx.embed || null });
  const lore = require('./zone-lore')({ zonesDir: ZONES_DIR, embed: ctx.embed || null });
  const engine = require('./zone-engine')({ llmService: ctx.llmService, llmSettings: ctx.llmSettings, forcedGender: ctx.forcedGender, realPump: ctx.realPump || (async () => {}), realPumpInfo: ctx.realPumpInfo, painOf: ctx.painOf, fluids: ctx.fluids, memory, lore,
    // A zone persona is a copy; its live library persona supplies limits, call-me, likes and voice.
    libraryPersona: (c) => (c?.kind === 'persona' && c.sourceId ? (loadAllPersonas() || []).find(x => x.id === c.sourceId) || null : null) });
  const savesDir = (zid) => path.join(ZONES_DIR, zid, 'saves');
  const savePath = (zid, sid) => path.join(savesDir(zid), `${sid}.json`);
  // Saves stay in memory while in use so the real-time pump ticker and actions share one object.
  const cache = new Map();
  const loadSave = (zid, sid) => {
    if (!SAFE_ID.test(String(sid || ''))) return null;
    const k = `${zid}/${sid}`;
    if (cache.has(k)) return cache.get(k);
    const sv = readJson(savePath(zid, sid));
    if (sv) cache.set(k, sv);
    return sv;
  };
  function writeSave(sv) { if (sv._deleted) return sv; sv.updatedAt = Date.now(); fs.mkdirSync(savesDir(sv.zoneId), { recursive: true }); atomicWriteJson(savePath(sv.zoneId, sv.id), sv); cache.set(`${sv.zoneId}/${sv.id}`, sv); return sv; }

  // Real-time ticker: electric pumps fill people every second while the playthrough is open. If the
  // page stops polling for 30s, every pump in that playthrough is switched off (incl. the real one).
  const seen = new Map(); // save key → last time a client looked
  const LIVE_TIMEOUT = 30000;
  let ticking = false;
  setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try { await liveLoop(); } catch (e) { console.error('[Zones] live tick:', e.message); } finally { ticking = false; }
  }, 1000).unref?.();
  async function liveLoop() {
    for (const [k, t] of seen) {
      const [zid, sid] = k.split('/');
      const z0 = loadZone(zid);
      const sv = z0 && loadSave(zid, sid);
      const z = castZone(z0, sv);
      if (!sv) { seen.delete(k); continue; }
      const world = worldFor(z);
      if (Date.now() - t > LIVE_TIMEOUT) {
        if (sv.running.length || sv._realOn) { engine.stopAllPumps(sv); engine.log(sv, 'Pumps switched off — the playthrough was closed.', 'system'); writeSave(sv); }
        seen.delete(k);
        continue;
      }
      if (!engine.isLive(world, sv)) continue;
      const evs = await engine.liveTick(z, world, sv, 1);
      for (const text of evs) engine.log(sv, text, /💥/.test(text) ? 'burst' : 'event');
      writeSave(sv);
    }
  }
  // Playing as somebody from the persona library: they step into the campaign's persona slot (its room,
  // gear, role and story stay). The zone itself is never changed; every play call uses this copy.
  const fromLibrary = (p) => {
    const pr = String(p.pronouns || '').toLowerCase();
    return { sourceId: p.id, name: p.displayName || 'Persona', avatar: p.avatar || '', description: [p.appearance, p.background].filter(Boolean).join('\n\n'), personality: p.personality || '',
      gender: pr.startsWith('she') ? 'female' : pr.startsWith('he') ? 'male' : pr.startsWith('they') ? 'nonbinary' : '', painTolerance: '', outfit: '' };
  };
  const castZone = (z, sv) => {
    if (!z || !sv?.playAs) return z;
    const p = (loadAllPersonas() || []).find(x => x.id === sv.playAs.libraryId);
    const as = p ? fromLibrary(p) : sv.playAs.last; // deleted since: carry on as they were
    if (!as) return z;
    const slot = (z.chars || []).find(c => c.id === sv.playAs.slot);
    return { ...z, chars: slot ? z.chars.map(c => (c === slot ? { ...c, ...as } : c)) : [...(z.chars || []), { id: sv.playAs.slot, kind: 'persona', enabled: true, roomId: z.startRoomId, capacity: 0, inventory: [], equipped: [], status: 'awake', pose: 'standing', poseOn: '', ...as }] };
  };
  const playAs = (z, libraryId, slotId) => {
    const p = (loadAllPersonas() || []).find(x => x.id === libraryId);
    if (!p) throw new Error('persona not found');
    const ps = (z.chars || []).filter(c => c.kind === 'persona' && c.enabled !== false);
    const slot = ps.find(c => c.id === slotId) || ps.find(c => c.id === z.startPersonaId) || ps[0];
    return { libraryId: p.id, slot: slot?.id || 'zc-you', last: fromLibrary(p) };
  };
  // Adults only: checked when somebody is brought in and before every play turn (not while typing in the
  // editor, which autosaves). Returns the message, or ''.
  const underage = (people) => {
    for (const c of people || []) {
      const why = c.enabled === false ? '' : saveProblem({ name: c.name, description: c.description, personality: c.personality, stories: [{ scenarios: [c.scenario, c.intro] }] });
      if (why) return refusal(why, `“${c.name || 'Someone'}”`);
    }
    return '';
  };
  const locks = new Map(); // one action at a time per save
  const LOG_SENT = 250; // newest log lines sent with every answer; the rest on request (?all=1)
  // A conversation you walked out of is summarised into memory after your answer went out.
  const wrapUp = (z, world, sv) => { engine.finishTalks(z, world, sv).then(did => { if (did) writeSave(sv); }).catch(e => { writeSave(sv); console.log('[Zones] summary postponed:', e.message); }); };
  // The World, plus every person's own states (tagged with their owner) — what play runs on.
  const worldFor = (zone) => { const w = loadWorld(); return { ...w, states: [...w.states, ...(zone.chars || []).flatMap(c => (c.states || []).map(s => ({ ...s, owner: c.id })))] }; };
  const payload = (zone, world, sv) => ({ zone, world, save: { ...sv, _realOn: undefined, undo: undefined, closing: undefined, log: sv.log.slice(-LOG_SENT), logTotal: sv.log.length }, view: engine.view(zone, world, sv) });

  app.get('/api/zones/:id/saves', (req, res) => {
    if (!loadZone(req.params.id)) return res.status(404).json({ error: 'zone not found' });
    const dir = savesDir(req.params.id);
    const saves = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => readJson(path.join(dir, f))).filter(Boolean)
      .map(sv => ({ id: sv.id, name: sv.name, turn: sv.turn, updatedAt: sv.updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt) : [];
    res.json({ saves });
  });
  app.post('/api/zones/:id/saves', (req, res) => {
    const z = loadZone(req.params.id);
    if (!z) return res.status(404).json({ error: 'zone not found' });
    if (req.body?.copyOf) {
      const src = loadSave(z.id, req.body.copyOf);
      if (!src) return res.status(404).json({ error: 'save not found' });
      const cp = writeSave({ ...JSON.parse(JSON.stringify(src)), id: newId('save'), name: str(req.body?.name || `${src.name} (copy)`, 80), createdAt: Date.now(), _realOn: false });
      memory.copy(src, cp); // the copy remembers everything the original did, then goes its own way
      return res.json(cp);
    }
    try {
      const as = req.body?.libraryId ? playAs(z, String(req.body.libraryId), req.body?.personaId) : null;
      const no = underage(castZone(z, { playAs: as })?.chars);
      if (no) return res.status(422).json({ error: no, blocked: true });
      const sv = engine.newSave(castZone(z, { playAs: as }), req.body?.name, as ? as.slot : req.body?.personaId);
      if (as) sv.playAs = as;
      res.json(writeSave(sv));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.patch('/api/zones/:id/saves/:sid', (req, res) => {
    const sv = loadSave(req.params.id, req.params.sid);
    if (!sv) return res.status(404).json({ error: 'save not found' });
    if (req.body?.name) sv.name = str(req.body.name, 80);
    res.json(writeSave(sv));
  });
  app.delete('/api/zones/:id/saves/:sid', (req, res) => {
    const p = SAFE_ID.test(req.params.sid) ? savePath(req.params.id, req.params.sid) : null;
    if (!p || !fs.existsSync(p)) return res.status(404).json({ error: 'save not found' });
    const sv = loadSave(req.params.id, req.params.sid);
    if (sv) { sv._deleted = true; engine.stop(sv, { pumps: true }); engine.stopAllPumps(sv); memory.drop(sv); }
    cache.delete(`${req.params.id}/${req.params.sid}`); seen.delete(`${req.params.id}/${req.params.sid}`);
    fs.rmSync(p, { force: true });
    res.json({ success: true });
  });
  app.get('/api/zones/:id/play/:sid', (req, res) => {
    const z0 = loadZone(req.params.id);
    const sv = z0 && loadSave(z0.id, req.params.sid);
    if (!sv) return res.status(404).json({ error: 'playthrough not found' });
    const z = castZone(z0, sv);
    const world = worldFor(z);
    seen.set(`${z.id}/${sv.id}`, Date.now());
    const out = payload(z, world, engine.sync(z, sv));
    out.busy = !!locks.get(`${z.id}/${sv.id}`);
    if (req.query.all) out.save.log = sv.log;
    res.json(out);
  });
  // ---- A playthrough's long-term memory (view / settle a promise / forget one)
  const memSave = (req, res) => { const z = loadZone(req.params.id); const sv = z && loadSave(z.id, req.params.sid); if (!sv) res.status(404).json({ error: 'playthrough not found' }); return sv; };
  const memOut = (sv) => ({ entries: memory.list(sv).map(({ vec, ...e }) => ({ ...e, embedded: !!vec })) });
  app.get('/api/zones/:id/play/:sid/memory', (req, res) => { const sv = memSave(req, res); if (sv) res.json(memOut(sv)); });
  app.post('/api/zones/:id/play/:sid/memory/:mid/resolve', (req, res) => { const sv = memSave(req, res); if (!sv) return; memory.resolve(sv, req.params.mid); res.json(memOut(sv)); });
  app.post('/api/zones/:id/play/:sid/memory/:mid/scope', (req, res) => { const sv = memSave(req, res); if (!sv) return; memory.setScope(sv, req.params.mid, req.body?.scope); res.json(memOut(sv)); });
  app.delete('/api/zones/:id/play/:sid/memory/:mid', (req, res) => { const sv = memSave(req, res); if (!sv) return; memory.remove(sv, req.params.mid); res.json(memOut(sv)); });
  app.post('/api/zones/:id/play/:sid/act', async (req, res) => {
    const key = `${req.params.id}/${req.params.sid}`;
    if (locks.get(key)) return res.status(409).json({ error: 'still working on the last action' });
    locks.set(key, 'act');
    try {
      const z0 = loadZone(req.params.id);
      const sv = z0 && loadSave(z0.id, req.params.sid);
      if (!sv) return res.status(404).json({ error: 'playthrough not found' });
      let z = castZone(z0, sv);
      const world = worldFor(z);
      seen.set(`${z.id}/${sv.id}`, Date.now());
      if (req.body?.type !== 'playAs') { const no = underage(z.chars); if (no) return res.status(422).json({ error: no, blocked: true }); }
      // Saved even when the AI failed or was stopped: what you said and did has happened.
      if (req.body?.type === 'playAs') {
        // Somebody else from the library takes over the body you're playing: same place, gear and story.
        sv.playAs = playAs(z0, String(req.body.libraryId || ''), sv.activePersonaId);
        z = castZone(z0, sv);
        engine.sync(z, sv);
        sv.activePersonaId = sv.playAs.slot;
        engine.log(sv, `You are now playing ${sv.playAs.last.name}.`, 'system');
        writeSave(sv);
        return res.json(payload(z, world, sv));
      }
      try {
        await engine.act(z, world, sv, req.body || {});
        if (['input', 'say', 'choose', 'force', 'regenerate'].includes(req.body?.type)) await engine.suggest(z, world, sv).catch(() => {}); // nice to have
      } finally { engine.idle(sv); writeSave(sv); }
      res.json(payload(z, world, sv));
      wrapUp(z, world, sv);
    } catch (e) {
      res.status(400).json({ error: e.message });
    } finally { locks.delete(key); }
  });
  // Quick pump switch: no turn, no reply, and it doesn't wait for the AI to finish.
  app.post('/api/zones/:id/play/:sid/pump', async (req, res) => {
    try {
      const z0 = loadZone(req.params.id);
      const sv = z0 && loadSave(z0.id, req.params.sid);
      if (!sv) return res.status(404).json({ error: 'playthrough not found' });
      const z = castZone(z0, sv);
      const key = `${z.id}/${sv.id}`;
      seen.set(key, Date.now());
      const { charId, instId, on } = req.body || {};
      try { await engine.switchPump(z, worldFor(z), sv, { charId: String(charId || ''), instId: String(instId || ''), on: !!on }, locks.get(key) !== 'act'); } finally { writeSave(sv); }
      res.json({ success: true });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.post('/api/zones/:id/play/:sid/recap', async (req, res) => {
    const key = `${req.params.id}/${req.params.sid}`;
    if (locks.get(key)) return res.status(409).json({ error: 'still working on the last action' });
    locks.set(key, true);
    try {
      const z0 = loadZone(req.params.id);
      const sv = z0 && loadSave(z0.id, req.params.sid);
      if (!sv) return res.status(404).json({ error: 'playthrough not found' });
      const z = castZone(z0, sv);
      seen.set(key, Date.now());
      try { res.json({ text: await engine.recap(z, worldFor(z), engine.sync(z, sv)) }); } finally { engine.idle(sv); writeSave(sv); }
    } catch (e) { res.status(400).json({ error: e.message }); } finally { locks.delete(key); }
  });
  // Writes your next line for you (from optional notes) and hands it back for the text box.
  app.post('/api/zones/:id/play/:sid/impersonate', async (req, res) => {
    const key = `${req.params.id}/${req.params.sid}`;
    if (locks.get(key)) return res.status(409).json({ error: 'still working on the last action' });
    locks.set(key, true);
    try {
      const z0 = loadZone(req.params.id);
      const sv = z0 && loadSave(z0.id, req.params.sid);
      if (!sv) return res.status(404).json({ error: 'playthrough not found' });
      let z = castZone(z0, sv);
      const no = underage(z.chars);
      if (no) return res.status(422).json({ error: no, blocked: true });
      engine.clearStop(sv);
      seen.set(key, Date.now());
      try { res.json({ text: await engine.impersonate(z, worldFor(z), engine.sync(z, sv), String(req.body?.guidance || '').trim(), { target: req.body?.to || null }) }); } finally { engine.idle(sv); }
    } catch (e) { res.status(400).json({ error: e.message }); } finally { locks.delete(key); }
  });
  app.post('/api/zones/:id/play/:sid/stop', (req, res) => {
    const sv = loadSave(req.params.id, req.params.sid);
    if (!sv) return res.status(404).json({ error: 'playthrough not found' });
    if (req.body?.pumps) { engine.stopAllPumps(sv); engine.log(sv, 'Emergency stop: every pump is off.', 'system'); writeSave(sv); }
    if (locks.get(`${req.params.id}/${req.params.sid}`)) { engine.stop(sv, { pumps: !!req.body?.pumps }); ctx.llmService?.abortAllRequests?.(); }
    res.json({ success: true });
  });

  app.post('/api/campaigns/:id/to-zone', (req, res) => {
    const camp = (loadData(DATA_FILES.campaigns) || []).find(c => c.id === req.params.id);
    if (!camp) return res.status(404).json({ error: 'campaign not found' });
    const all = isPerCharStorageActive() ? loadAllCharacters() : (loadData(DATA_FILES.characters) || []);
    const room = { id: newId('room'), name: 'Main room', subScenario: '', exits: [], furniture: [], groundItems: [] };
    const chars = [];
    for (const cid of camp.characterIds || []) {
      const ch = all.find(x => x.id === cid);
      if (!ch) continue;
      const mm = ch.multiChar?.enabled ? (ch.multiChar.characters || []).slice(1).filter(m => m?.name) : [];
      const src = mm.length ? mm.map(m => ({ name: m.name, description: m.description, personality: m.personality, gender: m.gender, avatar: m.portrait || ch.avatar, sourceId: `${ch.id}:${m.id}` }))
        : [{ name: ch.name, description: ch.description, personality: ch.personality, gender: ch.gender, avatar: ch.avatar, sourceId: ch.id }];
      for (const x of src) chars.push({ ...x, avatar: typeof x.avatar === 'string' && !x.avatar.startsWith('data:') ? x.avatar : '', kind: 'char', id: newId('zc'), roomId: room.id, inventory: [], equipped: [] });
    }
    const st = loadData(DATA_FILES.settings) || {};
    const p = st.activePersonaId && loadAllPersonas().find(x => x.id === st.activePersonaId);
    if (p) {
      const pr = String(p.pronouns || '').toLowerCase();
      chars.push({ kind: 'persona', sourceId: p.id, id: newId('zc'), roomId: room.id, name: p.displayName || 'Persona', avatar: p.avatar || '', personality: p.personality || '',
        description: [p.appearance, p.background].filter(Boolean).join('\n\n'), gender: pr.startsWith('she') ? 'female' : pr.startsWith('he') ? 'male' : pr.startsWith('they') ? 'nonbinary' : '', inventory: [], equipped: [] });
    }
    const no = underage(chars);
    if (no) return res.status(422).json({ error: no, blocked: true });
    const z = saveZone(cleanZone({ id: newId('zone'), name: camp.name, scenario: camp.premise || '', rooms: [room], chars, createdAt: Date.now() }, loadWorld()));
    res.json(z);
  });

  return { loadWorld, loadZone, saveZone, validTargets, cleanLoadout, equipPoints, storyDevices, putStoryDevices, pumpDevice };
};
module.exports.validTargets = validTargets;

module.exports.equipPoints = equipPoints;
