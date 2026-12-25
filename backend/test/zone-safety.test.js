// Pump safety, STOP, one-event-one-firing, deleted playthroughs, adults-only play, backups.
const { test } = require('node:test'); const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const createEngine = require('../lib/zone-engine');
const world = { slots: [{ id: 'anal', name: 'Anal' }], poses: [{ id: 'standing', name: 'Standing' }],
  items: [{ id: 'epump', name: 'Electric pump', pump: true, pumpKind: 'electric', flow: 50, realDevice: true, attachTo: { slots: ['anal'], items: [] } }],
  states: [{ id: 'awake', name: 'Awake', canAct: true, meet: true }, { id: 'dead', name: 'Dead', canAct: false, meet: false }] };
const mkZone = (rules = []) => ({ id: 'z', name: 'Clinic', startRoomId: 'r1', burst: { points: 99, capPercent: 900 }, autoTrack: false, rules,
  rooms: [{ id: 'r1', name: 'Reception', exits: [], furniture: [], groundItems: [], interactions: [] }, { id: 'r2', name: 'Recovery', exits: [], furniture: [], groundItems: [], interactions: [] }],
  chars: [{ id: 'p', kind: 'persona', name: 'Sam', gender: 'female', roomId: 'r1', equipped: [{ id: 'e1', itemId: 'epump', on: { slot: 'anal' } }] }, { id: 'm', kind: 'char', name: 'Nurse Mara', gender: 'female', roomId: 'r1' }] });
function setup(rules, generate) {
  const zone = mkZone(rules); const pump = []; const h = {};
  const memory = { add: () => ({}), dropMsg() {}, async recall() { return []; }, latest: () => [], openPromises: () => [], zoneSince: () => [], list: () => [] };
  const eng = createEngine({ llmService: { generate: (a) => generate(a, h) }, llmSettings: () => ({}), realPump: async (on) => { pump.push(on); }, realPumpInfo: () => ({ calibrationTime: 100 }), memory });
  const save = eng.sync(zone, eng.newSave(zone, 'Run'));
  save.chars.p.equipped = [{ id: 'e1', itemId: 'epump', on: { slot: 'anal' } }];
  Object.assign(h, { eng, save, zone, pump, act: (b) => eng.act(zone, world, save, b), tick: (dt) => eng.liveTick(zone, world, save, dt) });
  return h;
}
const REPLY = 'Mara nods.\nOPTIONS:\nS | "Okay."';
const cap = (percent, steps, once) => ({ id: 'r', enabled: true, once, scope: { type: 'zone' }, when: { type: 'capacity', who: 'persona', op: 'gte', percent, value: percent }, do: steps });

for (const [name, step] of [['takes the pump away', { type: 'remove', who: 'persona', itemId: 'epump' }], ['ends the player', { type: 'state', who: 'persona', status: 'dead' }]]) {
  test(`the real pump stops when a rule ${name}`, async () => {
    const g = setup([{ id: 'r', enabled: true, scope: { type: 'zone' }, when: { type: 'pump', who: 'anyone' }, do: [step] }], async () => ({ text: REPLY }));
    await g.eng.switchPump(g.zone, world, g.save, { charId: 'p', instId: 'e1', on: true });
    assert.deepStrictEqual(g.pump, [true, false]); assert.ok(!g.save._realOn); assert.deepStrictEqual(g.save.running, []);
  });
}
test('STOP pressed while a recap is written stops the reply and keeps the pump off', async () => {
  const g = setup([], async ({ systemPrompt }, h) => { if (/running recap/.test(systemPrompt) && !h.stopped) { h.eng.stopAllPumps(h.save); h.eng.stop(h.save, { pumps: true }); h.stopped = true; throw new Error('aborted'); } h.after = h.stopped; return { text: REPLY }; });
  let err; for (let i = 0; i < 16 && !err; i++) await g.act({ type: 'say', text: `line ${i}` }).catch(e => { err = e; });
  assert.ok(g.stopped, 'a recap was written'); assert.match(err.message, /Stopped/); assert.ok(!g.after, 'no reply was asked for'); assert.ok(!g.save._realOn);
  await g.act({ type: 'say', text: 'and on' }); // the next turn works again
  await g.eng.switchPump(g.zone, world, g.save, { charId: 'p', instId: 'e1', on: true }); assert.strictEqual(g.pump.at(-1), true);
});
test('a rule that ends the conversation while the AI writes does not break the turn', async () => {
  const g = setup([], async (a, h) => { if (!h.done) { h.done = true; h.save.interaction = null; h.save.chars.p.roomId = 'r2'; } return { text: REPLY }; });
  await g.act({ type: 'say', text: 'hello' });
  assert.ok(g.save.log.some(l => l.kind === 'narration'));
});
test('an every-time rule fires once when the ticker crosses its mark during a reply', async () => {
  const g = setup([], async (a, h) => { if (!h.done) { h.done = true; await h.tick(3); } return { text: REPLY }; });
  const base = cap(50, [{ type: 'capacity', who: 'persona', op: 'inc', value: 10 }], false);
  g.zone.rules = [base]; g.save.chars.p.capacity = 48;
  await g.eng.switchPump(g.zone, world, g.save, { charId: 'p', instId: 'e1', on: true });
  await g.act({ type: 'say', text: 'hello' });
  assert.strictEqual(g.save.rulesFired.r, 1); assert.strictEqual(g.save.chars.p.capacity, 61);
});
test('your own fullness completes a scene only while you are in it', async () => {
  const g = setup([], async (a, h) => { h.save.chars.p.capacity += 60; return { text: REPLY }; });
  g.zone.rooms[0].interactions = [{ id: 'ix', name: 'Fitting', members: ['m'], once: true, completeWhen: [{ who: 'persona', percent: 50 }], onComplete: [], only: [], variants: [] }];
  await g.act({ type: 'say', text: 'just chatting' }); assert.ok(!g.save.ixState.ix?.done);
  g.save.chars.p.capacity = 0;
  await g.act({ type: 'start', ixId: 'ix' }); assert.ok(g.save.ixState.ix?.done);
});
test('weight 0 switches a random path off', () => {
  const src = fs.readFileSync(path.join(__dirname, '../services/rules-engine.js'), 'utf8');
  const pick = new Function(`${src.slice(src.indexOf('  const weightOf'), src.indexOf('  const itemInUse'))}; return pickWeighted;`)();
  for (let i = 0; i < 200; i++) assert.strictEqual(pick([{ id: 'off', weight: 0 }, { id: 'on', weight: 1 }, { id: 'z', weight: '0' }]).id, 'on');
  assert.strictEqual(pick([{ weight: 0 }]), undefined);
});
test('"get free" is a struggle, not picking something up', async () => {
  const g = setup([], async () => ({ text: REPLY }));
  g.save.chars.p.restraint = 'leather cuffs';
  await g.act({ type: 'input', text: '/get free' }).catch(e => assert.doesNotMatch(e.message, /to take/));
});

// ---- The real routes, on a throwaway data folder
function routes(init) { const r = {}; const reg = (m) => (p, ...h) => { r[`${m} ${p}`] = h.at(-1); }; const app = { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), delete: reg('DELETE') }; init(app);
  return async (k, { params = {}, body = {}, query = {} } = {}) => { let code = 200, out; const res = { status(c) { code = c; return res; }, json(b) { out = b; return res; }, setHeader() {} }; await r[k]({ params, body, query }, res); return { code, out }; }; }
test('nobody under 18 can be brought in or played with; a deleted playthrough stays deleted', async (t) => {
  const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zs-')); t.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));
  let gate = null; const chars = [{ id: 'kid', name: 'Bad', description: 'Age: 15' }, { id: 'ok', name: 'Mara', description: 'A 30-year-old nurse.' }];
  const call = routes((app) => require('../lib/zones')({ app, DATA_DIR, DATA_FILES: {}, loadData: () => null, saveData() {}, loadAllCharacters: () => chars, loadAllPersonas: () => [], isPerCharStorageActive: () => true, uuidv4: () => 'u',
    atomicWriteJson: (f, d) => fs.writeFileSync(f, JSON.stringify(d)), llmService: { generate: async () => { if (gate) await gate; return { text: REPLY }; } }, llmSettings: () => ({}) }));
  const z = (await call('POST /api/zones', { body: { name: 'T' } })).out; const P = { id: z.id };
  assert.strictEqual((await call('POST /api/zones/:id/import', { params: P, body: { kind: 'char', sourceId: 'kid' } })).code, 422);
  const good = await call('POST /api/zones/:id/import', { params: P, body: { kind: 'char', sourceId: 'ok' } }); assert.strictEqual(good.code, 200, JSON.stringify(good.out));
  const zone = (await call('POST /api/zones/:id/people', { params: P, body: { kind: 'persona', name: 'Sam' } })).out.zone;
  const sv = (await call('POST /api/zones/:id/saves', { params: P, body: { name: 'run' } })).out; const SP = { ...P, sid: sv.id };
  // Written straight into the zone later: play refuses, and says who.
  const bad = { ...zone, chars: zone.chars.map(c => (c.name === 'Mara' ? { ...c, description: 'Age: 14' } : c)) };
  await call('PUT /api/zones/:id', { params: P, body: bad });
  const r = await call('POST /api/zones/:id/play/:sid/act', { params: SP, body: { type: 'say', text: 'hi' } }); assert.strictEqual(r.code, 422); assert.match(r.out.error, /Mara/);
  assert.strictEqual((await call('POST /api/zones/:id/saves', { params: P, body: {} })).code, 422);
  await call('PUT /api/zones/:id', { params: P, body: zone });
  let open; gate = new Promise(res => { open = res; });
  const turn = call('POST /api/zones/:id/play/:sid/act', { params: SP, body: { type: 'say', text: 'hi' } });
  await new Promise(res => setTimeout(res, 20));
  assert.strictEqual((await call('DELETE /api/zones/:id/saves/:sid', { params: SP })).code, 200);
  open(); await turn; await new Promise(res => setTimeout(res, 450));
  assert.deepStrictEqual(fs.readdirSync(path.join(DATA_DIR, 'zones', z.id, 'saves')), []);
  const mem = path.join(DATA_DIR, 'zones', z.id, 'memory'); assert.deepStrictEqual(fs.existsSync(mem) ? fs.readdirSync(mem) : [], []);
});
test('the JSON backup holds no keys, at any depth', async () => {
  let sent; const settings = { theme: 'dark', openRouterApiKey: 'K1', llm: { openRouterApiKey: 'K2', hordeApiKey: 'K3', maxTokens: 300, model: 'm' }, wyze: { password: 'K4' }, tuyaAccessId: 'K5' };
  const call = routes((app) => require('../lib/card-transfer')({ app, DATA_FILES: { settings: 's' }, EXPORT_VERSION: '1', DATA_DIR: os.tmpdir(), cardUpload: { single: () => null }, isPerCharStorageActive: () => true, isPerFlowStorageActive: () => true, loadAllCharacters: () => [], loadAllPersonas: () => [], loadFlowsIndex: () => [], loadFlows: () => [], loadData: () => settings }));
  sent = (await call('GET /api/export/backup')).out;
  assert.doesNotMatch(JSON.stringify(sent), /K[1-5]/); assert.strictEqual(sent.data.settings.llm.maxTokens, 300); assert.strictEqual(sent.data.settings.theme, 'dark');
});
test('the zip backup really holds the data, and restoring puts it back', async (t) => {
  const express = require('express'); const AdmZip = require('adm-zip'); const multer = require('multer');
  const D = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-')); const up = fs.mkdtempSync(path.join(os.tmpdir(), 'up-'));
  t.after(() => { fs.rmSync(D, { recursive: true, force: true }); fs.rmSync(up, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(D, 'zones')); fs.writeFileSync(path.join(D, 'zones/a.json'), '{"a":1}');
  const app = express();
  require('../lib/card-transfer')({ app, DATA_FILES: {}, DATA_DIR: D, _jsonCache: new Map(), cardUpload: multer({ dest: up }), cleanupUpload() {}, isLocalRequest: () => true, runDataMigrations() {}, loadData: () => ({}),
    isPerCharStorageActive: () => true, loadCharacter: () => ({ id: 'abc', name: 'A' }), characterExporter: { exportCharacterPNG: async () => Buffer.from('png') }, listCharMedia: () => ({ image: [] }), CHAR_MEDIA_TYPES: ['image'], charMediaDir: () => D, loadMiniGames: () => [] });
  const srv = app.listen(0, '127.0.0.1'); await new Promise(r => srv.once('listening', r)); t.after(() => srv.close());
  const url = `http://127.0.0.1:${srv.address().port}`;
  const buf = Buffer.from(await (await fetch(`${url}/api/backup`)).arrayBuffer());
  assert.ok(new AdmZip(buf).getEntry('zones/a.json'));
  fs.writeFileSync(path.join(D, 'zones/a.json'), '{"a":2}');
  const form = new FormData(); form.append('file', new Blob([buf]), 'b.zip');
  assert.strictEqual((await fetch(`${url}/api/backup/restore`, { method: 'POST', body: form })).status, 200);
  assert.strictEqual(fs.readFileSync(path.join(D, 'zones/a.json'), 'utf8'), '{"a":1}');
  const zip = await fetch(`${url}/api/export/character/abc/zip`); assert.strictEqual(zip.status, 200); await zip.arrayBuffer();
});
