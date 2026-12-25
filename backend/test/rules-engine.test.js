const test = require('node:test');
const assert = require('node:assert');
const { createRulesEngine } = require('../services/rules-engine');

const settle = () => new Promise(r => setImmediate(r));
function rig(rules) {
  const s = { capacity: 0, activeDevices: [], rules: null };
  const steers = []; const used = [];
  const eng = createRulesEngine({
    sessionState: s, broadcast() {}, log() {}, getActive: () => ({ card: { name: 'C' }, story: { rules } }), getLibraryRules: () => [],
    exec: async (t) => { await null; used.push(t); s.activeDevices = s.activeDevices.filter(d => d.on !== t.who); s.activeDevices.push({ deviceId: t.value, on: t.who, total: t.rounds ?? 3, used: 0 }); },
    deliverInReply() {}, addSteer: (t) => steers.push(t), sub: t => t, evalCondition: () => true, capacityOf: () => s.capacity,
    peopleOf: () => [{ key: 'player', name: 'P' }], pickByChar: async () => [0], setVariable() {}, getSettings: () => ({}), llmOptions: async () => [], loadGame: () => null });
  return { s, eng, steers, used };
}
const item = (id, pct) => ({ id, when: { type: 'capacity_reaches', who: 'player', percent: pct }, onlyIf: { repeat: 'once' }, do: [{ id: `i-${id}`, type: 'item', who: 'player', item: id, queue: true, replies: 4 }] });

test('queued items take turns instead of replacing each other', async () => {
  const { s, eng, used } = rig([item('a', 10), item('b', 20), item('c', 30)]);
  await eng.tick();
  s.capacity = 50; await eng.tick(); await settle();
  assert.deepEqual(used.map(u => u.value), ['a']);
  assert.equal(used[0].rounds, 4);
  await eng.onReplyTurn(); await eng.tick(); await settle();
  assert.equal(used.length, 1, 'still in use');
  s.activeDevices = [];
  await eng.tick(); await settle();
  assert.equal(used.length, 1, 'waits for the next reply');
  await eng.onReplyTurn(); await eng.tick(); await eng.tick(); await settle();
  assert.deepEqual(used.map(u => u.value), ['a', 'b'], 'only one comes off the queue');
});

test('a newcomer cannot jump the queue while the spot is free', async () => {
  const { s, eng, used } = rig([item('a', 10), item('b', 20), item('c', 30)]);
  await eng.tick();
  s.capacity = 25; await eng.tick(); await settle();
  s.activeDevices = []; await eng.tick();
  s.capacity = 40; await eng.tick(); await settle(); // c arrives in the gap
  assert.deepEqual(used.map(u => u.value), ['a']);
  await eng.onReplyTurn(); await eng.tick(); await settle();
  assert.deepEqual(used.map(u => u.value), ['a', 'b']);
});

test('random with noRepeat deals every path before repeating', async () => {
  const opts = ['w', 'x', 'y', 'z'].map(k => ({ id: k, weight: 1, do: [{ id: `d${k}`, type: 'direct', text: k }] }));
  const { eng, steers } = rig([{ id: 'r', when: { type: 'every_n_replies', n: 1 }, onlyIf: { repeat: 'always' }, do: [{ id: 'deck', type: 'random', mode: 'one', noRepeat: true, options: opts }] }]);
  for (let i = 0; i < 40; i++) { await eng.onReplyTurn(); await settle(); }
  assert.equal(steers.length, 40);
  for (let i = 0; i < 40; i += 4) if (i === 0) assert.equal(new Set(steers.slice(0, 4)).size, 4);
  for (let i = 1; i < 40; i++) assert.notEqual(steers[i], steers[i - 1]);
});
