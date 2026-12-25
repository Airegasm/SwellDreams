// The campaigns that ship with the app: install once on a fresh copy, every reference resolves, every event and
// scene runs, each finale can be reached and finished, and nothing in them switches a real pump on by itself.
const { test } = require('node:test'); const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { saveProblem } = require('../lib/minor-check'); const createEngine = require('../lib/zone-engine');
const DIR = path.join(__dirname, '../data/factory/zones');
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bi-')); process.on('exit', () => fs.rmSync(DATA, { recursive: true, force: true }));
function boot() {
  const r = {}; const reg = (m) => (p, ...h) => { r[`${m} ${p}`] = h.at(-1); };
  require('../lib/zones')({ app: { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), delete: reg('DELETE') }, DATA_DIR: DATA, factoryZonesDir: DIR, DATA_FILES: {}, loadData: () => null, loadAllCharacters: () => [], loadAllPersonas: () => [], isPerCharStorageActive: () => true, llmService: {}, llmSettings: () => ({}) });
  return (k, params = {}, body = {}) => { let code = 200, out; const res = { status(c) { code = c; return res; }, json(b) { out = b; return res; } }; r[k]({ params, body, query: {} }, res); return { code, out }; };
}
const call = boot(); const world = call('GET /api/world').out;
const zones = files.map(f => call('GET /api/zones/:id', { id: f.zone.id }).out);
const mem = { add: () => ({}), dropMsg() {}, async recall() { return []; }, latest: () => [], openPromises: () => [], zoneSince: () => [], list: () => [] };
function play(zone) {
  const z = { ...zone, autoTrack: false, npcActions: false }; const g = { real: 0, z };
  g.eng = createEngine({ llmService: { generate: async () => { g.during?.(); return { text: 'They smile.\nOPTIONS:\nS | "Okay."' }; } }, llmSettings: () => ({}), realPump: async (on) => { if (on) g.real++; }, realPumpInfo: () => ({ calibrationTime: 0 }), memory: mem });
  g.save = g.eng.sync(z, g.eng.newSave(z, 't')); g.me = g.save.chars[g.save.activePersonaId]; g.act = (b) => g.eng.act(z, world, g.save, b);
  g.pick = async () => { for (let k = 0; g.save.pendingChoice && k < 6; k++) await g.act({ type: 'ruleChoice', index: 0 }); };
  return g;
}
// Put the player where these conditions hold.
function meet(g, only, roomId) {
  g.me.roomId = roomId;
  for (const c of only || []) {
    if (c.type === 'capacity') g.me.capacity = c.op === 'lte' ? Math.min(g.me.capacity, c.value) : Math.max(g.me.capacity, c.value);
    if (c.type === 'restrained' && c.is !== false) g.me.restraint = 'held';
    if (c.type === 'ixDone') g.save.ixState[c.ixId] = { done: c.is !== false };
    if (c.type === 'roomState') g.save.roomState[c.roomId || roomId] = c.value;
    if (c.type === 'inRoom' && c.is !== false) g.me.roomId = c.roomId;
  }
}
test('six campaigns install once, stay deleted, and can be added back', () => {
  assert.strictEqual(files.length, 6); assert.ok(zones.every(Boolean));
  const id = files[2].zone.id;
  call('DELETE /api/zones/:id', { id }); const again = boot();
  assert.strictEqual(again('GET /api/zones/:id', { id }).code, 404);
  assert.deepStrictEqual(again('GET /api/zones/builtin').out.campaigns.filter(c => !c.installed).map(c => c.id), [id]);
  assert.strictEqual(again('POST /api/zones/builtin/:id', { id }).out.name, files[2].zone.name);
  assert.strictEqual(again('POST /api/zones/builtin/:id', { id }).code, 409); // never overwrites
});
for (const zone of zones) {
  test(`${zone.name}: every reference resolves, everyone is an adult`, () => {
    const has = (l) => new Set(l.map(x => x.id)); const rooms = has(zone.rooms), chars = has(zone.chars), ixs = has(zone.rooms.flatMap(r => r.interactions)), furn = has(zone.rooms.flatMap(r => r.furniture)), items = has(world.items), poses = has(world.poses);
    const walk = (o, at) => {
      if (!o || typeof o !== 'object') return;
      if (o.who && !['persona', 'anyone', 'self', 'here', 'scene'].includes(o.who)) assert.ok(chars.has(o.who), `${at} who ${o.who}`);
      if (o.roomId && !['_here', '_back'].includes(o.roomId)) assert.ok(rooms.has(o.roomId), `${at} room ${o.roomId}`);
      if (o.itemId) assert.ok(items.has(o.itemId), `${at} item ${o.itemId}`);
      if (o.ixId) assert.ok(ixs.has(o.ixId), `${at} scene ${o.ixId}`);
      if (o.type === 'pose') { assert.ok(poses.has(o.pose), `${at} pose`); if (o.on) assert.ok(furn.has(o.on), `${at} furniture ${o.on}`); }
      for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`);
    };
    for (const r of zone.rules) { walk(r, r.id); if (r.scope.id) assert.ok(rooms.has(r.scope.id) || chars.has(r.scope.id)); }
    for (const r of zone.rooms) { assert.ok(r.exits.every(x => rooms.has(x.to))); r.interactions.forEach(i => { walk(i, i.id); assert.ok(i.members.length); }); }
    const taken = [...JSON.stringify([zone.rules, zone.rooms]).matchAll(/"who":"persona","roomId":"([\w-]+)"/g)].map(m => m[1]); // rooms an event takes you to
    const seen = new Set([zone.chars.find(c => c.kind === 'persona').roomId, ...taken]); for (const id of seen) zone.rooms.find(r => r.id === id).exits.forEach(x => seen.add(x.to));
    assert.strictEqual(seen.size, zone.rooms.length, 'every room can be reached');
    for (const c of zone.chars) { assert.strictEqual(saveProblem(c), '', c.name); if (c.kind === 'char' && c.name !== 'HALCYON') assert.match(c.description, /\b(1[89]|[2-9]\d)\b/, `${c.name} has an adult age`); }
  });
  test(`${zone.name}: every event works and none starts a real pump`, async () => {
    for (const r of zone.rules.filter(x => x.when.type === 'option')) {
      const g = play(zone); const home = r.scope.type === 'room' ? r.scope.id : r.scope.type === 'person' ? g.save.chars[r.scope.id].roomId : zone.rooms[0].id;
      meet(g, r.only, home);
      const out = (r.only || []).find(c => c.type === 'inRoom' && c.is === false && c.roomId === g.me.roomId); if (out) g.me.roomId = zone.rooms.find(x => x.id !== out.roomId).id;
      if (r.scope.type === 'person') g.save.chars[r.scope.id].roomId = g.me.roomId;
      g.save.interaction = { id: 'ia', members: zone.chars.filter(c => c.kind === 'char' && g.save.chars[c.id].roomId === g.me.roomId).map(c => c.id), roomId: g.me.roomId, options: [{ label: r.name, action: { type: 'offer', ruleId: r.id } }] };
      await g.act({ type: 'choose', index: 0 }).catch(e => assert.fail(`${r.id}: ${e.message}`)); await g.pick();
      if (r.do.some(d => d.type === 'pump' && d.on !== false)) assert.ok(g.save.running.length, `${r.id}: pump runs`);
      for (const d of r.do.filter(x => x.type === 'fit')) assert.ok(g.me.equipped.some(e => e.itemId === d.itemId), `${r.id}: ${d.itemId} fitted`);
      assert.strictEqual(g.real, 0, r.id);
    }
  });
  test(`${zone.name}: played through from the door to the finale`, async () => {
    const g = play(zone); await g.act({ type: 'intro' }); await g.pick();
    const all = zone.rooms.flatMap(room => room.interactions.map(x => ({ x, room }))); const last = all.filter(o => o.x.minState !== null); const count = (o) => g.save.roomState[o.room.id] || 0;
    const run = async ({ x, room }) => {
      meet(g, (x.only || []).filter(c => c.type !== 'ixDone' && c.type !== 'roomState'), room.id);
      await g.act({ type: 'start', ixId: x.id }).catch(e => assert.fail(`${x.id}: ${e.message}`)); await g.pick();
      const goal = x.completeWhen[0];
      if (!g.save.ixState[x.id]?.done && goal) { const st = goal.who === 'persona' ? g.me : g.save.chars[goal.who]; st.capacity = Math.min(st.capacity, goal.percent - 5); g.during = () => { st.capacity = goal.percent + 1; g.during = null; }; await g.act({ type: 'say', text: 'go on' }); await g.pick(); }
      if (!goal && !g.save.ixState[x.id]?.done) await g.act({ type: 'completeIx', ixId: x.id });
      assert.ok(g.save.ixState[x.id]?.done, `${x.id} finishes`); await g.act({ type: 'end' }).catch(() => {}); g.me.restraint = ''; await g.pick();
    };
    // Scenes the author gated behind others come last.
    for (const o of all.filter(o => o.x.minState === null).sort((a, b) => (a.x.only || []).filter(c => c.type === 'ixDone').length - (b.x.only || []).filter(c => c.type === 'ixDone').length)) if (!(o.room.id === 'bw-lab')) await run(o);
    // The casino's chips can also be won at the wheel.
    const wheel = zone.rules.find(r => r.id === 'vw-red');
    if (wheel) for (let i = 0; i < 300 && count(last[0]) < last[0].x.minState; i++) { g.me.roomId = wheel.scope.id; g.me.capacity = 20; g.save.interaction = { id: `w${i}`, members: [], roomId: wheel.scope.id, options: [{ label: 'bet', action: { type: 'offer', ruleId: wheel.id } }] }; await g.act({ type: 'choose', index: 0 }); }
    for (const o of last) { assert.ok(count(o) >= o.x.minState, `${o.x.id}: opened by play (${count(o)}/${o.x.minState})`); await run(o); }
    for (const o of all.filter(o => o.room.id === 'bw-lab')) await run(o);
    assert.strictEqual(g.real, 0);
  });
}
