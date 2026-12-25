// A thinking model must not print its reasoning as the reply, whatever the completion type is set to.
const { test } = require('node:test'); const assert = require('node:assert'); const http = require('http');
const llm = require('../services/llm-service');
const QWEN = "{{- '<|im_start|>assistant\\n<think>\\n\\n</think>\\n\\n' }}", BARE = "{{- '<|im_start|>assistant\\n' }}{{- '<think>' }}{{- '</think>' }}", PLAIN = "{{- '<|im_start|>assistant\\n' }}";
async function ask(template, settings, stream) {
  let hit; const srv = http.createServer((q, res) => {
    let b = ''; q.on('data', d => { b += d; }).on('end', () => {
      if (q.url === '/props') return res.end(JSON.stringify({ chat_template: template, total_slots: 1 }));
      if (q.method === 'POST') hit = { url: q.url, body: JSON.parse(b) };
      const chat = q.url.includes('chat');
      if (stream) { res.setHeader('content-type', 'text/event-stream'); res.write(`data: ${JSON.stringify(chat ? { choices: [{ delta: { content: 'Hello.' } }] } : { content: 'Hello.', stop: false })}\n\n`); return res.end('data: [DONE]\n\n'); }
      res.end(JSON.stringify(chat ? { choices: [{ message: { content: 'Hello.' } }] } : { content: 'Hello.' }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const o = { systemPrompt: 'S', prompt: 'P', settings: { ...llm.DEFAULT_SETTINGS, endpointStandard: 'llamacpp', llmUrl: `http://127.0.0.1:${srv.address().port}`, ...settings } };
  try { const out = await (stream ? llm.generateStream(o) : llm.generate(o)); assert.strictEqual(out.text, 'Hello.'); } finally { srv.closeAllConnections(); srv.close(); }
  return hit;
}
for (const stream of [false, true]) {
  test(`thinking model, new-install defaults: chat endpoint with thinking off (stream ${stream})`, async () => {
    for (const promptTemplate of ['none', 'chatml']) {
      const h = await ask(QWEN, { promptTemplate }, stream);
      assert.match(h.url, /chat\/completions/); assert.strictEqual(h.body.chat_template_kwargs.enable_thinking, false);
    }
  });
  test(`thinking model, text completion chosen by hand: the reply opens after a closed think block (stream ${stream})`, async () => {
    const a = await ask(QWEN, { apiType: 'text_completion' }, stream); assert.strictEqual(a.url, '/completion'); assert.ok(a.body.prompt.endsWith('assistant\n<think>\n\n</think>\n\n'));
    const b = await ask(BARE, { apiType: 'text_completion', promptTemplate: 'chatml' }, stream); assert.ok(b.body.prompt.endsWith('assistant\n<think></think>'));
  });
  test(`other models are asked exactly as before (stream ${stream})`, async () => {
    const h = await ask(PLAIN, {}, stream); assert.strictEqual(h.url, '/completion'); assert.ok(h.body.prompt.endsWith('assistant\n'));
  });
}
test('new installs start without frequency/presence penalties, which break up spaces and punctuation', () => {
  const t = require('../data/settings.template.json').llm;
  for (const s of [llm.DEFAULT_SETTINGS, t]) { assert.strictEqual(s.frequencyPenalty, 0); assert.strictEqual(s.presencePenalty, 0); }
});
