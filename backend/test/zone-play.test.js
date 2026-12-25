// Campaign play: typed commands, talking without scenes, message tools.
const { test } = require('node:test');
const assert = require('node:assert');
const createEngine = require('../lib/zone-engine');

const world = {
  slots: [{ id: 'anal', name: 'Anal' }, { id: 'navel', name: 'Navel' }],
  items: [
    { id: 'nozzle', name: 'Retention nozzle', attachTo: { slots: ['anal'], items: [] } },
    { id: 'bulb', name: 'Hand bulb', pump: true, pumpKind: 'manual', ccPerUse: 40, attachTo: { slots: [], items: ['nozzle'] } },
    { id: 'cup', name: 'Suction cup', description: 'Rubber cup.', attachTo: { slots: ['navel'], items: [] } }],
  poses: [{ id: 'standing', name: 'Standing' }, { id: 'sitting', name: 'Sitting' }, { id: 'lying', name: 'Lying' }],
  states: [{ id: 'awake', name: 'Awake', canAct: true, meet: true }, { id: 'dead', name: 'Dead', canAct: false, meet: false }],
};
const zone = {
  id: 'z', name: 'Clinic', startRoomId: 'r1', burst: { points: 5, capPercent: 130 }, npcActions: true, autoTrack: false, rules: [],
  rooms: [
    { id: 'r1', name: 'Reception', description: 'Pastel walls.', exits: [{ id: 'e1', label: 'Lab', to: 'r2' }], furniture: [{ id: 'f1', name: 'Couch' }], groundItems: [{ itemId: 'cup' }], interactions: [] },
    { id: 'r2', name: 'Lab', description: 'Machines hum.', exits: [{ id: 'e2', label: '', to: 'r1' }], furniture: [], groundItems: [], interactions: [] }],
  chars: [
    { id: 'p', kind: 'persona', name: 'Sam', gender: 'female', roomId: 'r1' },
    { id: 'm', kind: 'char', name: 'Nurse Mara', gender: 'female', description: 'Mara is brisk.', roomId: 'r1', inventory: [{ id: 'i1', itemId: 'nozzle' }] }],
};
function setup(replies = []) {
  const prompts = []; const mem = [];
  const next = async ({ systemPrompt, prompt }) => { prompts.push({ systemPrompt, prompt }); const r = replies.length ? replies.shift() : 'Mara nods.\nOPTIONS:\nS | "Okay."'; if (r instanceof Error) throw r; return { text: r }; };
  const memory = { add(s, e) { const x = { ...e, id: `${mem.length}` }; mem.push(x); return x; }, dropMsg(s, id) { for (let i = mem.length - 1; i >= 0; i--) if (mem[i].msgId === id) mem.splice(i, 1); }, async recall() { return []; }, latest: () => [], openPromises: () => [], resolve() {}, zoneSince: () => [] };
  const eng = createEngine({ llmService: { generate: next }, llmSettings: () => ({}), realPump: async () => {}, memory });
  const save = eng.sync(zone, eng.newSave(zone, 'Run'));
  return { eng, save, prompts, mem, do: (b) => eng.act(zone, world, save, b), type: (text, o = {}) => eng.act(zone, world, save, { type: 'input', text, ...o }) };
}
const kinds = (s) => s.log.map(l => l.kind);

test('commands run instantly without the AI', async () => {
  const g = setup();
  await g.type('look mara'); assert.match(g.save.log.at(-1).text, /Nurse Mara[\s\S]*brisk/);
  await g.type('take cup'); assert.strictEqual(g.save.chars.p.inventory.length, 1);
  await g.type('sit on couch'); assert.strictEqual(g.save.chars.p.poseOn, 'f1');
  await g.type('lie down'); assert.strictEqual(g.save.chars.p.pose, 'lying');
  await g.type('inventory'); assert.match(g.save.log.at(-1).text, /Suction cup/);
  await g.type('lab'); assert.strictEqual(g.save.chars.p.roomId, 'r2');
  await g.type('go reception'); assert.strictEqual(g.save.chars.p.roomId, 'r1');
  assert.strictEqual(g.prompts.length, 0);
});

test('roleplay that starts like a command stays roleplay; "/" insists', async () => {
  const g = setup();
  for (const t of ['take it easy', 'look at me', 'Wait!', '"go lab"', 'stop']) await g.type(t);
  assert.deepStrictEqual(kinds(g.save).filter(k => k === 'speech').length, 5);
  assert.strictEqual(g.save.chars.p.roomId, 'r1');
  await assert.rejects(g.type('/go kitchen'), /no way/);
});

test('talk opens by itself, walking out closes it and queues its memory', async () => {
  const g = setup();
  await g.type('hello there', { to: 'm' });
  assert.deepStrictEqual(kinds(g.save), ['speech', 'narration']);
  assert.strictEqual(g.save.log[0].text, '"hello there"');
  assert.match(g.prompts[0].prompt, /Nurse Mara answers/);
  assert.deepStrictEqual(g.save.interaction.members, ['m']);
  await g.type('go lab');
  assert.strictEqual(g.save.interaction, null);
  assert.strictEqual(g.save.closing.length, 1);
  assert.strictEqual(await g.eng.finishTalks(zone, world, g.save), true);
  assert.strictEqual(g.save.closing.length, 0);
  assert.ok(g.mem.some(e => e.kind === 'scene' && e.who.includes('p')));
});

test('an interrupted summary is kept for later', async () => {
  const g = setup();
  await g.type('hello'); await g.type('go lab');
  const g2 = setup([new Error('aborted')]); g2.save.log = g.save.log; g2.save.closing = g.save.closing;
  await assert.rejects(g2.eng.finishTalks(zone, world, g2.save));
  assert.strictEqual(g2.save.closing.length, 1);
});

test('rerolling the last reply takes back what it did; versions can be browsed', async () => {
  const g = setup(['ACTION: N1\nMara fits it.', 'ACTION: none\nMara waits.']);
  await g.type('do it');
  assert.strictEqual(g.save.chars.m.inventory.length, 0);
  const id = g.save.log.find(l => l.kind === 'narration').id;
  await g.do({ type: 'regenerate', msgId: id, guidance: 'be patient' });
  assert.strictEqual(g.save.chars.m.inventory.length, 1);
  assert.ok(!g.save.log.some(l => l.kind === 'action'));
  assert.match(g.prompts.at(-1).prompt, /be patient/);
  const e = g.save.log.find(l => l.id === id);
  assert.strictEqual(e.text, 'Mara waits.');
  await g.do({ type: 'swipe', msgId: id, dir: 'back' }); assert.strictEqual(e.text, 'Mara fits it.');
  assert.strictEqual(g.mem.filter(m => m.msgId === id).length, 1);
});

test('a failed reroll changes nothing, and later actions are never undone', async () => {
  const g = setup(['ACTION: N1\nMara fits it.', new Error('offline'), 'Rewritten.']);
  await g.type('do it');
  const id = g.save.log.find(l => l.kind === 'narration').id;
  await assert.rejects(g.do({ type: 'regenerate', msgId: id }), /didn't answer/);
  assert.strictEqual(g.save.chars.m.inventory.length, 0);
  assert.ok(g.save.log.some(l => l.kind === 'action'));
  await g.type('take cup');
  await g.do({ type: 'regenerate', msgId: id });
  assert.strictEqual(g.save.chars.p.inventory.length, 1);
  assert.strictEqual(g.save.chars.m.inventory.length, 0);
  assert.strictEqual(g.save.log.find(l => l.id === id).text, 'Rewritten.');
});

test('edit, delete, force response, impersonate', async () => {
  const g = setup();
  await g.type('hi');
  const [me, mara] = g.save.log;
  await g.do({ type: 'edit', msgId: mara.id, text: 'Mara grins.' }); assert.strictEqual(mara.text, 'Mara grins.');
  await g.do({ type: 'delete', msgId: me.id }); assert.ok(!g.save.log.includes(me));
  await g.do({ type: 'force', to: 'm', guidance: 'offers a seat' });
  assert.strictEqual(g.save.log.at(-1).kind, 'narration'); assert.match(g.prompts.at(-1).prompt, /offers a seat/);
  const t = await g.eng.impersonate(zone, world, g.save, 'ask about the lab');
  assert.ok(t.length); assert.match(g.prompts.at(-1).prompt, /ask about the lab/);
});

test('a failed reply keeps what you said', async () => {
  const g = setup([new Error('offline')]);
  await assert.rejects(g.type('hello'), /didn't answer/);
  assert.deepStrictEqual(kinds(g.save), ['speech']);
});

test('doing something to someone gets an answer; older saves carry over', async () => {
  const g = setup();
  await g.type('squeeze mara'); assert.deepStrictEqual(kinds(g.save), ['action', 'narration']);
  g.save.interaction.messages = [{ kind: 'speech', who: 'Sam', text: 'old line' }];
  g.eng.sync(zone, g.save);
  assert.ok(g.save.log.some(l => l.text === 'old line' && l.id)); assert.ok(!g.save.interaction.messages);
});

test('a player on the receiving end is never offered the equipment; the staff handles it in order', async () => {
  const z = (role, over = {}) => ({ ...zone, rooms: [{ ...zone.rooms[0], exits: [] }, zone.rooms[1]], chars: [{ ...zone.chars[0], role, inventory: [{ id: 'b1', itemId: 'bulb' }], ...over }, zone.chars[1]] });
  const run = async (zn, replies, lines) => { const g = setup(replies); const save = g.eng.sync(zn, g.eng.newSave(zn, 'R')); for (const t of lines) await g.eng.act(zn, world, save, { type: 'input', text: t }); return { ...g, save }; };
  const opts = 'Mara looks up.\nOPTIONS:\nA1 | Squeeze her\nS | "Hi."\nD | Sit down on your couch\nD | Fit the bulb to yourself';
  const a = await run(z(''), [opts], ['hello there']);
  assert.deepStrictEqual(a.save.interaction.options.map(o => o.say || o.action.type), ['Hi.', '*I sit down on my couch.*']);
  assert.doesNotMatch(a.prompts[0].prompt, /Actions the player can take|fits the|Mute/); // first words: too early for gear
  assert.match(a.prompts[0].systemPrompt, /receiving end/);
  // Said "ready": the nurse may fit her nozzle, then the bulb Sam brought.
  const b = await run(z(''), ['ACTION: N1\nShe fits it.', 'ACTION: N1\nShe hooks it up.'], ["I'm ready", 'go on']);
  assert.match(b.prompts[0].prompt, /N1: Nurse Mara fits the Retention nozzle to Sam/);
  assert.deepStrictEqual(b.save.chars.p.equipped.map(e => e.itemId), ['nozzle', 'bulb']);
  assert.strictEqual(b.save.chars.p.equipped[1].heldBy, 'm'); assert.strictEqual(b.save.chars.p.inventory.length, 0);
  const c = await run(z('gives'), [opts], ["I'm ready"]);
  assert.match(c.prompts[0].prompt, /A1: Squeeze Nurse Mara/); assert.doesNotMatch(c.prompts[0].prompt, /to Sam/);
  const d = await run(z('', { equipped: [{ id: 'n1', itemId: 'nozzle', on: { slot: 'anal' } }] }), [], ['hello']);
  assert.match(d.prompts[0].prompt, /already wearing it on arrival/);
});

test('options are found without their heading and never leak into the story; gender is as played', async () => {
  const g = setup(['Mara smiles.\n\nS | "Hello."\n- D | Sit down']);
  await g.type('hi');
  assert.strictEqual(g.save.log.find(l => l.kind === 'narration').text, 'Mara smiles.');
  assert.deepStrictEqual(g.save.interaction.options.map(o => o.label), ['“Hello.”', 'Sit down']);
  assert.strictEqual(g.eng.view(zone, world, g.save).people.m.gender, 'female');
});

test('the command panel lists only what works now, and a new line clears the old suggestions', async () => {
  const g = setup(['Mara smiles.\nOPTIONS:\nS | "Where do I sit?"\nS | "Nice plants."', 'Mara shrugs.']);
  const cmds = () => g.eng.view(zone, world, g.save).commands;
  assert.deepStrictEqual(cmds(), ['go lab', 'look', 'sit on couch', 'look nurse mara', 'take suction cup', 'wait']);
  await g.type('/take suction cup'); await g.type('/sit on couch');
  assert.deepStrictEqual(cmds(), ['go lab', 'look', 'stand', 'look nurse mara', 'inventory', 'wait']);
  await g.type('hi'); assert.strictEqual(g.save.interaction.options.length, 2);
  await g.do({ type: 'choose', index: 0 });
  assert.deepStrictEqual(g.save.interaction.options.map(o => o.say), []);
  g.save.chars.p.restraint = 'strapped to the couch'; assert.strictEqual(cmds()[0], 'struggle'); assert.ok(!cmds().includes('go lab'));
});

test('a reply without suggestions gets some from a follow-up', async () => {
  const g = setup(['Mara nods.', 'S | "What now?"\nD | Look at your hands']);
  await g.type('hi'); assert.strictEqual(g.save.interaction.options.length, 0);
  assert.strictEqual(await g.eng.suggest(zone, world, g.save), true);
  assert.deepStrictEqual(g.save.interaction.options.map(o => o.say), ['What now?', '*I look at my hands.*']);
  assert.strictEqual(await g.eng.suggest(zone, world, g.save), false); // already has some
});

test('looking, taking and dropping cost no turn, unless a rule reacts to the pickup', async () => {
  const g = setup();
  for (const t of ['/look', '/look nurse mara', '/take suction cup', '/inventory', '/look suction cup', '/drop suction cup']) await g.type(t);
  assert.strictEqual(g.save.turn, 0); assert.strictEqual(g.prompts.length, 0);
  const z = { ...zone, rules: [{ id: 'r', name: 'Alarm', scope: { type: 'zone' }, when: { type: 'picked_up', itemId: 'cup' }, once: true, do: [{ type: 'text', text: 'An alarm blares.' }] }] };
  const h = setup(); h.save = h.eng.sync(z, h.eng.newSave(z, 'R'));
  const type = (text) => h.eng.act(z, world, h.save, { type: 'input', text });
  await type('/take suction cup'); assert.strictEqual(h.save.turn, 1); assert.ok(h.save.log.some(l => l.text === 'An alarm blares.'));
  await type('/drop suction cup'); await type('/take suction cup'); assert.strictEqual(h.save.turn, 1); // once only
  await type('/wait'); assert.strictEqual(h.save.turn, 2);
});

test('impersonate streams into its own channel, never the story, and says what it is doing', async () => {
  let g; const seen = [];
  const eng = createEngine({ llmSettings: () => ({ streaming: true }), realPump: async () => {}, llmService: { generate: async () => ({ text: '' }),
    generateStream: async ({ onToken }) => { onToken('x', '"Hello'); const v = eng.view(zone, world, g); seen.push([v.typing, v.drafting, v.doing]); return { text: '"Hello there."' }; } } });
  g = eng.sync(zone, eng.newSave(zone, 'R'));
  assert.strictEqual(await eng.impersonate(zone, world, g, ''), '"Hello there."');
  assert.deepStrictEqual(seen, [['', '"Hello', "Writing Sam's next line"]]);
  await eng.act(zone, world, g, { type: 'input', text: 'hi' });
  assert.deepStrictEqual(seen[1], ['"Hello', '', 'Nurse Mara is writing']);
  eng.idle(g); assert.strictEqual(eng.view(zone, world, g).doing, '');
});

test('messages keep a name line: fullness, clothes and activity as they were then', async () => {
  const g = setup();
  g.save.chars.m.capacity = 67; g.save.chars.m.outfit = 'nude'; g.save.chars.m.activity = 'sorting forms';
  await g.type('hello');
  const said = g.save.log.find(l => l.kind === 'speech'), reply = g.save.log.find(l => l.kind === 'narration');
  assert.match(said.cards[said.whoId].full, /^0% full/);
  assert.match(reply.cards.m.full, /^67% full/); assert.strictEqual(reply.cards.m.wear, 'completely nude'); assert.match(reply.cards.m.doing, /sorting forms/);
  g.save.chars.m.capacity = 90; g.save.chars.m.outfit = 'a robe';
  assert.match(reply.cards.m.full, /^67% full/);
  await g.eng.act(zone, world, g.save, { type: 'regenerate', msgId: reply.id });
  assert.match(reply.cards.m.full, /^90% full/);
  await g.eng.act(zone, world, g.save, { type: 'swipe', msgId: reply.id, dir: 'back' });
  assert.match(reply.cards.m.full, /^67% full/); // the old version keeps its own
});

test('the pump switch uses no turn, asks no AI, and shows cc', async () => {
  const w = { ...world, items: [...world.items, { id: 'air', name: 'Air pump', pump: true, pumpKind: 'electric', flow: 80, attachTo: { slots: [], items: ['nozzle'] } }] };
  const g = setup(); const eng = g.eng;
  g.save.chars.m.equipped = [{ id: 'n1', itemId: 'nozzle', on: { slot: 'anal' } }, { id: 'a1', itemId: 'air', on: { item: 'n1' } }];
  await eng.switchPump(zone, w, g.save, { charId: 'm', instId: 'a1', on: true });
  assert.deepStrictEqual(g.save.running, ['a1']);
  await eng.liveTick(zone, w, g.save, 10);
  const v = eng.view(zone, w, g.save).people.m; assert.strictEqual(v.capacity, 10); assert.strictEqual(v.cc, 800);
  await eng.switchPump(zone, w, g.save, { charId: 'm', instId: 'a1', on: false });
  assert.deepStrictEqual(g.save.running, []); assert.strictEqual(g.save.turn, 0); assert.strictEqual(g.prompts.length, 0);
  assert.match(g.save.log.at(-1).text, /switches off the Air pump on Nurse Mara/i);
});

test('identical items are told apart by nobody: Look says so, and the AI is told', async () => {
  const z = { ...zone, rooms: [{ ...zone.rooms[0], groundItems: [{ itemId: 'cup', name: 'Cup A' }, { itemId: 'cup', name: 'Cup B' }] }, zone.rooms[1]] };
  const g = setup(); g.save = g.eng.sync(z, g.eng.newSave(z, 'R'));
  await g.eng.act(z, world, g.save, { type: 'input', text: '/look cup a' });
  assert.match(g.save.log.at(-1).text, /Suction cup\. Identical to Cup B/);
  await g.eng.act(z, world, g.save, { type: 'input', text: 'hello' });
  assert.match(g.prompts[0].prompt + g.prompts[0].systemPrompt, /2 identical ones of: Suction cup \(called "Cup A", "Cup B"\)/);
});

test('nude stays nude on the name line, and switching a pump leaves only a quiet line', async () => {
  const g = setup(); g.save.chars.m.outfit = 'nude, retention nozzle';
  assert.strictEqual(g.eng.view(zone, world, g.save).people.m.card.wear, 'completely nude');
  assert.match(g.eng.view(zone, world, g.save).people.m.about, /brisk/);
  const w = { ...world, items: [...world.items, { id: 'air', name: 'Air pump', pump: true, pumpKind: 'electric', flow: 80, attachTo: { slots: ['anal'], items: [] } }] };
  g.save.chars.m.equipped = [{ id: 'a1', itemId: 'air', on: { slot: 'anal' } }];
  await g.eng.switchPump(zone, w, g.save, { charId: 'm', instId: 'a1', on: true });
  assert.strictEqual(g.save.log.at(-1).quiet, true);
});

test('background filler is not written twice, speech is kept', async () => {
  const opt = '\nOPTIONS:\nS | "Okay."';
  const g = setup([`Nurse Mara smiles. "Hello, Sam."\n\nNurse Mara wrenches something behind them with a metallic clang, utterly unbothered.${opt}`,
    `Nurse Mara sits. "Ready?"\n\nNurse Mara wrenches something behind them, metallic clang swallowed by the regulator's roar.${opt}`]);
  await g.type('hello'); await g.type('hi again');
  const r = g.save.log.filter(l => l.kind === 'narration').map(l => l.text);
  assert.match(r[0], /wrenches/); assert.strictEqual(r[1], 'Nurse Mara sits. "Ready?"');
});
test('a choice can show an image, and the recap is written once', async () => {
  const z = { ...zone, rules: [{ id: 'r', name: 'Pick', scope: { type: 'zone' }, when: { type: 'picked_up' }, once: true, do: [{ type: 'choice', prompt: 'Which?', options: [{ label: 'Red', do: [{ type: 'image', tag: 'red', caption: 'The red door' }] }, { label: 'Blue', do: [] }] }] }] };
  const g = setup(['- You took the cup.\n- You picked red.']); g.save = g.eng.sync(z, g.eng.newSave(z, 'R'));
  await g.eng.act(z, world, g.save, { type: 'input', text: '/take suction cup' });
  await g.eng.act(z, world, g.save, { type: 'ruleChoice', index: 0 });
  const im = g.save.log.find(l => l.kind === 'image'); assert.strictEqual(im.tag, 'red'); assert.strictEqual(im.text, 'The red door');
  assert.strictEqual(await g.eng.recap(z, world, g.save), 'You took the cup.\nYou picked red.');
  await g.eng.recap(z, world, g.save); assert.strictEqual(g.prompts.length, 1); assert.strictEqual(g.save.turn, 1);
});

test('suggestions always include ways to change direction, asked for when missing', async () => {
  const g = setup(['Mara nods.\nOPTIONS:\nS | "Okay."\nD | Sit down\nT | "No. I want to leave."\nT | Ask Mara about her tattoo']);
  await g.type('hello');
  const o = g.save.interaction.options;
  assert.deepStrictEqual(o.map(x => !!x.turn), [false, false, true, true]);
  assert.strictEqual(o[2].say, 'No. I want to leave.'); assert.strictEqual(o[3].say, '*I ask Mara about her tattoo.*');
  const h = setup(['Mara nods.\nOPTIONS:\nS | "Okay."', 'T | "Stop."\nT | Walk to the window']);
  await h.type('hello'); await h.eng.suggest(zone, world, h.save);
  assert.deepStrictEqual(h.save.interaction.options.map(x => !!x.turn), [false, true, true]);
  await h.eng.suggest(zone, world, h.save); assert.strictEqual(h.prompts.length, 2);
});

test('picking any suggestion replaces the whole set; it comes back if the AI fails', async () => {
  const g = setup(['Mara nods.\nOPTIONS:\nS | "One."\nS | "Two."\nT | "Three."', 'Mara waits.']);
  await g.type('hello');
  await g.do({ type: 'choose', index: 0 });
  assert.strictEqual(g.save.interaction.options.length, 0); // the endpoint's follow-up fills it
  const h = setup(['Mara nods.\nOPTIONS:\nS | "One."\nS | "Two."', new Error('down')]);
  await h.type('hello'); await assert.rejects(h.do({ type: 'choose', index: 0 }));
  assert.deepStrictEqual(h.save.interaction.options.map(o => o.say), ['Two.']);
});

const callZone = (over = {}) => ({ ...zone, ...over, chars: [...zone.chars.map(c => (c.id === 'm' ? { ...c, roomId: 'r1' } : c)), { id: 'v', kind: 'char', name: 'Dr. Vale', gender: 'female', roomId: 'r2', callBy: 'anyone' }] });
test('people can be called in and sent back, by you or by a character', async () => {
  const z = callZone();
  const g = setup(['Mara nods.']); g.save = g.eng.sync(z, g.eng.newSave(z, 'R'));
  await g.eng.act(z, world, g.save, { type: 'input', text: 'hello' });
  assert.match(g.prompts[0].prompt, /Nurse Mara calls Dr\. Vale in from the Lab/); assert.match(g.prompts[0].prompt, /Ask for Dr\. Vale to come in/);
  const id = g.prompts[0].prompt.match(/(N\d+): Nurse Mara calls/)[1];
  const h = setup([`ACTION: ${id}\nMara waves the doctor over.\nOPTIONS:\nS | "Hi."`, 'ACTION: none\nMara shrugs.\nOPTIONS:\nS | "Fine."']);
  h.save = h.eng.sync(z, h.eng.newSave(z, 'R')); const go = (b) => h.eng.act(z, world, h.save, b);
  await go({ type: 'input', text: 'hello' });
  assert.strictEqual(h.save.chars.v.roomId, 'r1'); assert.ok(h.save.interaction.members.includes('v'));
  const came = h.save.log.find(l => /Dr\. Vale comes in/.test(l.text)); assert.ok(came.shown);
  await go({ type: 'regenerate', msgId: h.save.log.find(l => l.kind === 'narration').id }); // undone with the reply
  assert.strictEqual(h.save.chars.v.roomId, 'r2'); assert.ok(!h.save.interaction.members.includes('v'));
  await go({ type: 'input', text: '/call dr. vale' }); assert.strictEqual(h.save.chars.v.roomId, 'r1');
  await go({ type: 'input', text: '/send vale back' }); assert.strictEqual(h.save.chars.v.roomId, 'r2');
  const shut = { ...z, chars: z.chars.map(c => ({ ...c, callBy: '' })) };
  await assert.rejects(h.eng.act(shut, world, h.save, { type: 'input', text: '/call vale' }), /can't call/);
});
test('a campaign rule offered as an option runs its steps, and the reply is told what happened', async () => {
  const z = callZone({ rules: [{ id: 'hold', scope: { type: 'person', id: 'm' }, when: { type: 'option', idea: 'Let Mara strap you down' }, only: [{ type: 'capacity', who: 'persona', op: 'lte', value: 50 }], once: true,
    do: [{ type: 'move', who: 'v', roomId: '_here' }, { type: 'restrain', who: 'persona', text: 'strapped to the couch' }] }] });
  const h = setup(['Mara nods.\nOPTIONS:\nA1 | ★ Hold out your wrists for the straps\nS | "Ok."', 'The straps close.\nOPTIONS:\nS | "Oh."']);
  h.save = h.eng.sync(z, h.eng.newSave(z, 'R')); const go = (b) => h.eng.act(z, world, h.save, b);
  await go({ type: 'input', text: 'hello' });
  assert.match(h.prompts[0].prompt, /A1: ★ Let Mara strap you down/);
  const o = h.save.interaction.options[0]; assert.strictEqual(o.label, 'Hold out your wrists for the straps');
  await go({ type: 'choose', index: 0 });
  assert.strictEqual(h.save.chars.p.restraint, 'strapped to the couch'); assert.strictEqual(h.save.chars.v.roomId, 'r1');
  assert.match(h.prompts[1].prompt, /really happened now[\s\S]*Sam is now restrained: strapped to the couch[\s\S]*Dr\. Vale comes in from the Lab/);
  assert.doesNotMatch(h.prompts[1].prompt, /★ Let Mara/); // once
  await assert.rejects(go({ type: 'offer', ruleId: 'hold' }), /not possible/);
});

test('a character can take you to another room, and restrained people never move', async () => {
  const z = callZone();
  const p0 = setup(['Mara nods.']); p0.save = p0.eng.sync(z, p0.eng.newSave(z, 'R')); await p0.eng.act(z, world, p0.save, { type: 'input', text: 'hello' });
  const lead = p0.prompts[0].prompt.match(/(N\d+): Nurse Mara takes Sam \(the player\) to the Lab/)[1];
  assert.match(p0.prompts[0].prompt, /only ones[\s\S]*- Lab \(Dr\. Vale is there\)/);
  const h = setup([`Casting: Mara is a woman.\n\nACTION: ${lead}\nMara opens the door.\nOPTIONS:\nS | "Ok."`, 'Vale looks up.\nOPTIONS:\nS | "Hi, doctor."\nD | Stand up and walk to the bench\nT | "Stop."']);
  h.save = h.eng.sync(z, h.eng.newSave(z, 'R')); const go = (b) => h.eng.act(z, world, h.save, b);
  await go({ type: 'input', text: 'take me to the lab' });
  assert.strictEqual(h.save.chars.p.roomId, 'r2'); assert.strictEqual(h.save.chars.m.roomId, 'r2');
  assert.deepStrictEqual([...h.save.interaction.members].sort(), ['m', 'v']); assert.strictEqual(h.save.log.filter(l => l.kind === 'narration').length, 2);
  assert.ok(!h.save.log.some(l => /Casting/.test(l.text)));
  assert.ok(h.save.interaction.options.some(o => /walk to the bench/i.test(o.label)));
  // Restrained, however it is worded: no exits, poses, leading or walking suggestions.
  const r = setup(['Mara nods.\nOPTIONS:\nS | "Ok."\nD | Stand up and walk to the bench\nT | "Let me go."\nT | Get up and leave']);
  r.save = r.eng.sync(z, r.eng.newSave(z, 'R')); r.save.chars.p.restraint = 'hands cuffed behind her back';
  await r.eng.act(z, world, r.save, { type: 'input', text: 'hello' });
  assert.doesNotMatch(r.prompts[0].prompt, /takes Sam|Go with/); assert.match(r.prompts[0].prompt, /never suggest standing/);
  assert.deepStrictEqual(r.save.interaction.options.map(o => o.label), ['“Ok.”', '“Let me go.”']);
  assert.ok(!r.eng.view(z, world, r.save).commands.some(c => /^(go|sit|stand)/.test(c)));
  await assert.rejects(r.eng.act(z, world, r.save, { type: 'input', text: '/go lab' }), /restrained/);
  // A restrained character neither leads, nor calls in, nor can be called.
  const c = setup(['Mara nods.']); c.save = c.eng.sync(z, c.eng.newSave(z, 'R')); c.save.chars.m.restraint = 'cuffed'; c.save.chars.v.restraint = 'cuffed';
  await c.eng.act(z, world, c.save, { type: 'input', text: 'hello' });
  assert.doesNotMatch(c.prompts[0].prompt, /takes Sam|Go with|calls Dr|Ask for Dr/);
});

test('fitted gear is recorded per message, and the moment of fitting is marked', async () => {
  const z = { ...zone, rooms: [{ ...zone.rooms[0], exits: [] }, zone.rooms[1]] };
  const probe = setup(['Mara nods.']); probe.save = probe.eng.sync(z, probe.eng.newSave(z, 'R')); await probe.eng.act(z, world, probe.save, { type: 'input', text: "I'm ready, fit me" });
  const id = probe.prompts[0].prompt.match(/(N\d+): Nurse Mara fits the Retention nozzle to Sam/)[1];
  const g = setup([`ACTION: ${id}\nMara slides the nozzle in.\nOPTIONS:\nS | "Oh."`]); g.save = g.eng.sync(z, g.eng.newSave(z, 'R'));
  await g.eng.act(z, world, g.save, { type: 'input', text: "I'm ready, fit me" });
  assert.deepStrictEqual(g.save.log.find(l => l.kind === 'speech').gear, []); // not yet
  assert.deepStrictEqual(g.save.log.find(l => l.kind === 'narration').gear.map(x => [x.name, x.who]), [['Retention nozzle', 'p']]);
  const b = g.save.log.find(l => l.badge); assert.strictEqual(b.badge, 'Retention nozzle fitted to you (anal)'); assert.ok(b.shown);
});

test('talk of leaving always comes with a real way to go, and it moves you both', async () => {
  const z = callZone(); const g = setup(['"Back room. Now," Mara says.\nOPTIONS:\nS | "Make me."', 'Vale waves.\nOPTIONS:\nS | "Hi."']);
  g.save = g.eng.sync(z, g.eng.newSave(z, 'R')); await g.eng.act(z, world, g.save, { type: 'input', text: 'hello' });
  const i = g.save.interaction.options.findIndex(o => o.action?.type === 'goWith'); assert.strictEqual(i, 0);
  await g.eng.act(z, world, g.save, { type: 'choose', index: i });
  assert.strictEqual(g.save.chars.p.roomId, 'r2'); assert.strictEqual(g.save.chars.m.roomId, 'r2');
  const h = setup(['Mara smiles.\nOPTIONS:\nS | "Hi."']); h.save = h.eng.sync(z, h.eng.newSave(z, 'R')); await h.eng.act(z, world, h.save, { type: 'input', text: 'hello' });
  assert.ok(!h.save.interaction.options.some(o => o.action?.type === 'goWith'));
});

test('a suggested deed becomes clean first person, one sentence long', async () => {
  const g = setup(['Mara nods.\nOPTIONS:\nD | Sit down and cross your arms. You\'re enjoying this too much to be trusted.\nD | Tell Dr. Vale you\'re ready and you\'ll hold still for yourself']);
  await g.type('hello', { to: 'm' });
  const says = g.save.interaction.options.map(o => o.say);
  assert.ok(says.includes('*I sit down and cross my arms.*'), says.join()); assert.ok(says.includes("*I tell Dr. Vale I'm ready and I'll hold still for myself.*"), says.join());
});
