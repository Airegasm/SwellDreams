// Chat Completion samplers, forced gender vs. the player's pronouns, import defaults.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const llm = require('../services/llm-service');
const { forceCardGender, genderDirective } = require('../lib/force-gender');
const { applyImportDefaults } = require('../lib/card-enrich');

test('llama.cpp chat mode sends the full sampler set, for streaming and not', async () => {
  const bodies = [];
  const srv = http.createServer((q, r) => {
    let b = ''; q.on('data', c => { b += c; }).on('end', () => {
      const body = JSON.parse(b); bodies.push(body);
      if (body.stream) r.end('data: {"choices":[{"delta":{"content":"Hi."}}]}\n\ndata: [DONE]\n\n');
      else { r.setHeader('content-type', 'application/json'); r.end('{"choices":[{"message":{"content":"Hi."}}]}'); }
    });
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  const settings = { endpointStandard: 'llamacpp', apiType: 'chat_completion', llmUrl: `http://127.0.0.1:${srv.address().port}/`, supportsSystemRole: true,
    maxTokens: 50, temperature: 1, topP: 1, topK: 0, minP: 0.05, repetitionPenalty: 1.05, repPenRange: 2048, dryMultiplier: 0.8, dryPenaltyLastN: 0, stopSequences: ['a:', 'b:', 'c:', 'd:', 'e:'] };
  try {
    await llm.generate({ systemPrompt: 's', prompt: 'p', settings });
    await llm.generateStream({ systemPrompt: 's', prompt: 'p', settings });
  } finally { srv.close(); }
  assert.strictEqual(bodies.length, 2);
  for (const b of bodies) {
    assert.strictEqual(b.dry_multiplier, 0.8); assert.ok(b.dry_penalty_last_n > 0);
    assert.strictEqual(b.min_p, 0.05); assert.strictEqual(b.repeat_penalty, 1.05); assert.strictEqual(b.top_k, 0);
    for (const s of settings.stopSequences) assert.ok(b.stop.includes(s));
    assert.ok(!('prompt' in b)); assert.strictEqual(b.max_tokens, 50); assert.ok(b.messages.length);
  }
  assert.strictEqual(bodies[1].stream, true);
});

const card = (welcome, extra = {}) => ({ name: 'Heather', gender: 'female', description: 'She is shy. Her hair is red. She smiles.', stories: [{ welcomeMessages: [{ text: welcome }], exampleDialogues: [] }], ...extra });
const played = (c, to, p) => forceCardGender(c, to, p).stories[0].welcomeMessages[0].text;

test('a male-reader greeting follows the persona; other people and speech are left alone', () => {
  assert.strictEqual(played(card('*She blushes, not expecting him to notice.*'), 'female', 'she/her'), '*She blushes, not expecting [Gender:them] to notice.*');
  assert.match(played(card("*She blushes at her step-brother's words.*"), 'female', 'she/her'), /step-sister/);
  assert.strictEqual(played(card('*The guard shifted his weight.*'), 'female', 'she/her'), '*The guard shifted his weight.*');
  assert.strictEqual(played(card('*She sighs.* "He dumped me."'), 'female', 'she/her'), '*She sighs.* "He dumped me."');
  assert.strictEqual(played(card('*She met Jack and he laughed.*'), 'female', 'she/her'), '*She met Jack and he laughed.*');
});

test('cards that are mostly about a male player are not misread', () => {
  const c = card('*Her head hurt. He was there. His bag. He waved.*', { description: 'He is your neighbour. He is kind. His door.' });
  assert.match(played(c, 'female', 'she/her'), /Her head/);
  assert.strictEqual(played(card('*She smiles.* "Hi step-bro."'), 'female', 'she/her'), '*She smiles.* "Hi step-sis."');
});

test('forcing male does not drag the player along', () => {
  assert.strictEqual(played(card('*She looks at him.*'), 'male', 'she/her'), '*He looks at [Gender:them].*');
  const c = card('*She looks at him.*'); const before = JSON.stringify(c); forceCardGender(c, 'male', 'she/her');
  assert.strictEqual(JSON.stringify(c), before);
  assert.match(genderDirective(['Rex'], 'female', { name: 'Miranda', pronouns: 'she/her' }), /Miranda, the player, keeps she\/her/);
});

test('imported cards start with auto reply and state tracking on', () => {
  const c = applyImportDefaults({ stories: [{ autoReplyEnabled: false }, {}] });
  assert.ok(c.stories.every(s => s.autoReplyEnabled === true && s.autoTrack === true));
});

test('Thinking is sent as a real boolean, and never for short helper calls', async () => {
  const http = require('node:http'); const seen = [];
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', c => b += c).on('end', () => { if (/chat\/completions/.test(q.url)) seen.push(JSON.parse(b)); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ choices: [{ message: { content: 'Ok.' } }] })); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const svc = require('../services/llm-service');
  const base = { llmUrl: `http://127.0.0.1:${srv.address().port}`, endpointStandard: 'llamacpp', apiType: 'chat_completion', supportsSystemRole: true };
  for (const s of [{ enableThinking: true, maxTokens: 400 }, { enableThinking: true, maxTokens: 160 }, { maxTokens: 400 }, { enableThinking: 'false', maxTokens: 400 }]) await svc.generate({ prompt: 'x', systemPrompt: 'y', settings: { ...base, ...s } });
  srv.close();
  require('node:assert').deepStrictEqual(seen.map(b => b.chat_template_kwargs.enable_thinking), [true, false, false, false]);
});
