const { test } = require('node:test'); const assert = require('node:assert');
const { blockedTag, cardProblem, saveProblem, queryProblem } = require('../lib/minor-check');
test('tags that mean under 18 are blocked however they are written', () => {
  for (const t of ['Teen', 'TEENAGER', 'High School', 'high-school', 'under-age', 'Loli', 'shotacon', 'Young', '16yo', '15 years old', 'ロリ', '未成年', 'aged up']) assert.ok(blockedTag([t]), t);
  for (const t of ['Female', 'Young Adult', 'childhood friend', 'college', 'lollipop', 'MILF', 'kidnapping', 'canteen', '18yo', '21 years old', 'torpedo', 'Goth']) assert.strictEqual(blockedTag([t]), '', t);
});
test('a card is refused for its tags or its text', () => {
  const v2 = (d) => ({ spec: 'chara_card_v2', data: { name: 'A', description: 'A 25-year-old nurse.', tags: [], ...d } });
  assert.strictEqual(cardProblem(v2({})), '');
  assert.ok(cardProblem(v2({ tags: ['Female', 'Teenager'] }))); // an adult age in the text never excuses the tag
  assert.ok(cardProblem({ name: 'A', extensions: { original: { tags: ['underage'] } } }));
  for (const description of ['Age("16")', '**Age:** 17', '[Age = 15]', 'Age: 14', 'a sixteen-year-old', 'a teen girl']) assert.ok(cardProblem(v2({ description })), description);
  for (const description of ['Age: 1,000', 'Age: 12 centuries', 'Age("24")', 'age: 18', 'average: 5', 'a teen idol once, now 30 years old']) assert.strictEqual(cardProblem(v2({ description })), '', description);
});
test('saves and searches are checked too', () => {
  assert.ok(saveProblem({ name: 'A', tags: ['teen'] })); assert.ok(saveProblem({ multiChar: { characters: [{ name: 'B', description: 'Age: 15' }] } }));
  assert.strictEqual(saveProblem({ name: 'A', autoReply: true }), '');
  assert.ok(queryProblem('teen girl', [])); assert.ok(queryProblem('', ['Loli'])); assert.ok(queryProblem('high school', []));
  assert.strictEqual(queryProblem('young adult nurse', ['Female']), '');
});
test('the import route refuses a blocked card before saving it, and takes an adult one', async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  let handler; const saved = [];
  require('../lib/card-import')({ app: { post: (p, mw, h) => { handler = h; } }, cardUpload: { single: () => null }, cleanupUpload: () => {},
    characterConverter: { detectFormat: () => 'v2', convertV2ToSwellD: (c) => ({ id: 'x', name: c.data.name, description: c.data.description, stories: [] }) },
    saveCharacterAsync: async (c) => saved.push(c.name), loadData: () => ({}), DATA_FILES: {}, isPerCharStorageActive: () => true, broadcastCharacterDelta: () => {}, uuidv4: () => 'x', llmService: null });
  const send = async (data, { raw, mimetype = 'application/json' } = {}) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-')), 'card.json'); fs.writeFileSync(file, JSON.stringify(raw || { spec: 'chara_card_v2', data }));
    let code = 200, body; const res = { status(c) { code = c; return res; }, json(b) { body = b; } };
    await handler({ file: { path: file, mimetype, originalname: 'card.json' } }, res); fs.rmSync(path.dirname(file), { recursive: true });
    return { code, body };
  };
  const bad = await send({ name: 'Bad', description: 'A nurse.', tags: ['Teenager'] });
  assert.strictEqual(bad.code, 422); assert.match(bad.body.error, /blocked/); assert.deepStrictEqual(saved, []);
  const good = await send({ name: 'Good', description: 'A 25-year-old nurse.', tags: ['Female'] });
  assert.strictEqual(good.code, 200, JSON.stringify(good.body)); assert.deepStrictEqual(saved, ['Good']);
  // Untyped uploads (community cards, .swelld) are recognised by their contents; our own JSON keeps every story.
  assert.strictEqual((await send({ name: 'Untyped', description: 'A 30-year-old.', tags: [] }, { mimetype: 'application/octet-stream' })).code, 200);
  const own = await send(null, { mimetype: 'application/octet-stream', raw: { type: 'swelldreams-character', data: { id: 'o', name: 'Own', description: 'A 40-year-old.', stories: [{ id: 'a', welcomeMessages: [{ id: 'w', text: 'Hi' }] }, { id: 'b' }] } } });
  assert.strictEqual(own.code, 200, JSON.stringify(own.body)); assert.strictEqual(own.body.character.stories.length, 2); assert.strictEqual(own.body.character.stories[0].welcomeMessages[0].text, 'Hi');
});
