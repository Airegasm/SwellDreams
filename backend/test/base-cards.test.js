// Characters and personas that ship with the app: well formed, adults only, art present, and identical to the
// factory backup that a missing or broken one is restored from.
const { test } = require('node:test'); const assert = require('node:assert'); const fs = require('fs'), path = require('path');
const { saveProblem } = require('../lib/minor-check'); const D = path.join(__dirname, '../data');
const read = (kind, json) => fs.readdirSync(path.join(D, kind, 'default')).map(id => ({ id, dir: path.join(D, kind, 'default', id), card: JSON.parse(fs.readFileSync(path.join(D, kind, 'default', id, json), 'utf8')), raw: fs.readFileSync(path.join(D, kind, 'default', id, json), 'utf8') }));
const art = (e, url) => { const m = /^\/api\/images\/\w+\/default\/([\w-]+)\/([\w.-]+)$/.exec(url); assert.ok(m && m[1] === e.id, `${e.id}: ${url}`); assert.ok(fs.existsSync(path.join(e.dir, 'img', m[2])), `${e.id}: ${m[2]} exists`); };
const OLD = ['char-iris', 'char-luna', 'char-scarlett', 'char-vex', 'persona-marcus', 'persona-zara'];
test('base characters', () => {
  const all = read('chars', 'char.json'); assert.ok(all.length >= 16);
  assert.ok(all.filter(e => e.card.multiChar?.enabled).length >= 3, 'group cards');
  for (const e of all) {
    const c = e.card; assert.strictEqual(c.id, e.id); assert.ok(c.name && c.description && c.personality, e.id); art(e, c.avatar); assert.ok(!saveProblem(c), `${e.id}: ${saveProblem(c)}`);
    assert.ok(fs.existsSync(path.join(D, 'factory/chars-default', e.id, 'char.json')), `${e.id} has a factory copy`);
    if (OLD.includes(e.id)) continue;
    assert.strictEqual(fs.readFileSync(path.join(D, 'factory/chars-default', e.id, 'char.json'), 'utf8'), e.raw);
    const people = c.multiChar?.enabled ? c.multiChar.characters : [c]; const s = c.stories[0];
    for (const p of people) assert.match(p.description, /\b(1[89]|[2-9]\d)\b/, `${p.name} has an adult age`);
    if (c.multiChar?.enabled) { assert.ok(people.length > 1); assert.strictEqual(new Set(people.map(p => p.id)).size, people.length); }
    assert.ok(s.scenarios.some(x => x.id === s.activeScenarioId) && s.welcomeMessages.some(x => x.id === s.activeWelcomeMessageId));
    assert.ok(s.constantReminderIds.every(id => c.constantReminders.some(r => r.id === id)) && c.constantReminders.some(r => /stops? the pump/.test(r.text)), `${e.id} respects stop`);
    assert.ok(s.rules.length && s.rules.every(r => r.when.type === 'capacity_reaches' && r.do.every(d => d.type === 'direct')), `${e.id} rules only steer the story`);
  }
});
test('base personas', () => {
  const all = read('personas', 'persona.json'); assert.ok(all.length >= 8);
  for (const e of all) {
    const p = e.card; assert.strictEqual(p.id, e.id); assert.ok(p.displayName && p.appearance && p.personality && p.background, e.id); art(e, p.avatar); assert.ok(!saveProblem(p), e.id);
    assert.ok(fs.existsSync(path.join(D, 'factory/personas-default', e.id, 'persona.json')));
    if (!OLD.includes(e.id)) { assert.strictEqual(fs.readFileSync(path.join(D, 'factory/personas-default', e.id, 'persona.json'), 'utf8'), e.raw); assert.match(p.background, /\b(1[89]|[2-9]\d)-year-old\b/, e.id); }
  }
});
