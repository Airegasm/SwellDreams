const { test } = require('node:test'); const assert = require('node:assert');
const { isPinned, stepAttitude } = require('../lib/story-state');
const createEngine = require('../lib/zone-engine');

test('only restraints that hold someone in place pin them', () => {
  for (const t of ['strapped to the table', 'tied down', 'wrists cuffed to the bed frame', 'ankles cuffed', 'hogtied', 'chained to a wall', 'locked in the stocks', 'arms bound, legs spread']) assert.ok(isPinned(t), t);
  for (const t of ['', 'wrists cuffed', 'hands tied behind her back', 'wrists bound together', 'collar', 'arms strapped to her sides', 'ball gag', 'wrists cuffed to her collar']) assert.ok(!isPinned(t), t);
});
test('attitude moves one step at a time', () => {
  assert.strictEqual(stepAttitude('', 'devoted'), 'warming'); assert.strictEqual(stepAttitude('wary', 'Fond'), 'neutral');
  assert.strictEqual(stepAttitude('fond', 'hostile'), 'warming'); assert.strictEqual(stepAttitude('fond', 'purple'), 'fond');
});

const world = { slots: [{ id: 'anal', name: 'Anal' }], poses: [{ id: 'standing', name: 'Standing' }, { id: 'sitting', name: 'Sitting' }],
  states: [{ id: 'awake', name: 'Awake', canAct: true, meet: true }, { id: 'dead', name: 'Dead', canAct: false, meet: false }],
  items: [{ id: 'bag', name: 'Enema bag', pump: true, pumpKind: 'electric', flow: 80, medium: 'liquid', attachTo: { slots: ['anal'], items: [] } }] };
const eq = (id) => [{ id, itemId: 'bag', on: { slot: 'anal' } }];
const zone = { id: 'z', name: 'Z', startRoomId: 'r1', burst: { points: 5, capPercent: 130 }, autoTrack: true, wanderChance: 100, rules: [],
  rooms: [{ id: 'r1', name: 'Hall', exits: [{ id: 'e1', label: 'Lab', to: 'r2' }], furniture: [], groundItems: [], interactions: [] }, { id: 'r2', name: 'Lab', exits: [], furniture: [], groundItems: [], interactions: [] }],
  chars: [{ id: 'p', kind: 'persona', name: 'Sam', roomId: 'r1', outfit: 'shirt, jeans', equipped: eq('b1') }, { id: 'm', kind: 'char', name: 'Mara', roomId: 'r1', equipped: eq('b2') }] };
function game(replies = []) {
  const prompts = [];
  const eng = createEngine({ llmService: { generate: async (x) => { prompts.push(x.prompt); return { text: replies.shift() ?? 'NONE' }; } }, llmSettings: () => ({}), realPump: async () => {},
    painOf: (c) => ({ n: Math.floor(c / 10), label: 'moderate' }), fluids: { water: { label: 'warm water', feel: 'plain' }, chili_oil: { label: 'chili oil', feel: 'burns inside' } } });
  const save = eng.sync(zone, eng.newSave(zone, 'x'));
  return { eng, save, prompts, st: save.chars, type: (text) => eng.act(zone, world, save, { type: 'input', text }), do: (b) => eng.act(zone, world, save, b) };
}
test('strapped down: no leaving or reaching others, but pumps can be stopped and struggling works in the end', async () => {
  const g = game(); g.st.p.restraint = 'strapped to a chair'; g.save.running = [g.st.m.equipped[0].id];
  await assert.rejects(g.type('go lab'), /restrained/);
  await assert.rejects(g.do({ type: 'squeeze', charId: 'm', on: true }), /can't reach/);
  await g.do({ type: 'pump', charId: 'm', instId: g.st.m.equipped[0].id, on: false }); assert.deepStrictEqual(g.save.running, []);
  await g.do({ type: 'pump', charId: 'p', instId: g.st.p.equipped[0].id, on: true }); assert.strictEqual(g.save.running.length, 1);
  for (let i = 0; i < 6 && g.st.p.restraint; i++) await g.type('struggle');
  assert.strictEqual(g.st.p.restraint, ''); await g.type('go lab'); assert.strictEqual(g.st.p.roomId, 'r2');
});
test('anyone restrained stays put, however it is worded; free them by command', async () => {
  const g = game(); g.st.p.restraint = 'wrists cuffed'; g.st.m.restraint = 'chained to the wall';
  await g.type('wait'); await g.type('wait'); assert.strictEqual(g.st.m.roomId, 'r1');
  await g.type('untie mara'); assert.strictEqual(g.st.m.restraint, '');
  const h = game(); h.st.p.restraint = 'wrists cuffed'; await assert.rejects(h.type('/go lab'), /restrained/); assert.strictEqual(h.st.p.roomId, 'r1');
});
test('the tracker reads what the player wrote, and attitudes belong to the persona played', async () => {
  const g = game(['Mara smirks.', 'Sam | outfit | jeans\nMara | attitude | devoted\nSam | attitude | fond']);
  await g.type('*pulls off my shirt*');
  assert.match(g.prompts[1], /Sam wrote:[\s\S]*pulls off my shirt/);
  assert.strictEqual(g.st.p.outfit, 'jeans'); assert.deepStrictEqual(g.st.m.att, { p: 'warming' }); assert.ok(!g.st.p.att);
  assert.strictEqual(g.eng.view(zone, world, g.save).people.m.attitude, 'warming');
});
test('fluid and pain reach the narrator', async () => {
  const g = game(); g.st.m.restraint = 'chained to the wall'; const id = g.st.m.equipped[0].id;
  await g.do({ type: 'fluid', charId: 'm', instId: id, fluid: 'chili_oil' });
  await assert.rejects(g.do({ type: 'fluid', charId: 'm', instId: id, fluid: 'acid' }), /unknown/);
  g.save.running = [id]; g.eng.liveStep(zone, world, g.save, 40);
  await g.type('hello');
  assert.match(g.prompts.at(-2) || g.prompts[0], /Pain: moderate \(4 of 10\)[\s\S]*burns inside/);
});

test('the tracker takes ties as restraints, not fitted gear or hands', async () => {
  const run = async (v) => { const g = game(['Mara nods.', `Sam | restraint | ${v}`]); await g.type('*waits*'); return g.st.p.restraint || ''; };
  assert.strictEqual(await run('retention nozzle fitted and locked in place'), '');
  assert.strictEqual(await run('held down by Mara'), '');
  assert.strictEqual(await run('strapped to the table'), 'strapped to the table');
});
