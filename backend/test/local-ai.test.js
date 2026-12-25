// The optional AI on this computer, with a fake engine and a fake download server.
const { test, after } = require('node:test'); const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto'); const { execFileSync } = require('child_process');
const init = require('../lib/local-ai'); const real = require('../lib/local-ai-catalog.json');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'lai-')); const wait = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (f, what) => { for (let i = 0; i < 150; i++) { if (await f()) return; await wait(50); } assert.fail(`timed out: ${what}`); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex'); const skip = process.platform === 'win32';
let srv, base, hits = [], drop = 0; const blobs = {};
after(() => { srv?.closeAllConnections(); srv?.close(); fs.rmSync(T, { recursive: true, force: true }); });
async function setup() {
  if (srv) return;
  fs.mkdirSync(path.join(T, 'src/llama-x'), { recursive: true });
  fs.writeFileSync(path.join(T, 'src/llama-x/llama-server'), `#!${process.execPath}
const a = process.argv; if (a.includes('--list-devices')) { console.log('Available devices:\\n  Vulkan0: NVIDIA GeForce RTX 4070 (12282 MiB, 11000 MiB free)'); process.exit(0); }
if (require('fs').readFileSync(a[a.indexOf('-m') + 1], 'utf8').startsWith('HUGE')) { console.error('ggml: failed to allocate buffer'); process.exit(1); }
if (a[a.indexOf('--host') + 1] !== '127.0.0.1') process.exit(2);
const t = Date.now(); require('http').createServer((q, r) => { r.statusCode = Date.now() - t > 300 ? 200 : 503; r.end('{}'); }).listen(+a[a.indexOf('--port') + 1], '127.0.0.1');`, { mode: 0o755 });
  execFileSync('tar', ['-czf', path.join(T, 'e.tgz'), '-C', path.join(T, 'src'), 'llama-x']);
  Object.assign(blobs, { 'e.tar.gz': fs.readFileSync(path.join(T, 'e.tgz')), 'a.gguf': crypto.randomBytes(300000), 'b.gguf': crypto.randomBytes(1000), 'bad.gguf': Buffer.from('evil'), 'huge.gguf': Buffer.from('HUGE') });
  srv = http.createServer((q, r) => {
    const b = blobs[q.url.slice(1)]; hits.push([q.url, q.headers.range || '']); const from = Number(/bytes=(\d+)/.exec(q.headers.range || '')?.[1] || 0);
    r.writeHead(from ? 206 : 200); if (drop-- > 0) { r.write(b.subarray(from, from + 100000)); return setTimeout(() => r.destroy(), 30); } r.end(b.subarray(from));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}/`;
}
function make(dir) {
  const f = (n) => ({ name: n, url: base + n, size: blobs[n].length, sha256: n === 'bad.gguf' ? sha('good') : sha(blobs[n]) });
  const m = (id, ...n) => ({ id, name: id, note: '', family: 'qwen', page: '', license: '', gpuBytes: blobs[n[0]].length, files: n.map(f) });
  const r = {}; const reg = (k) => (p, h) => { r[p] = h; }; const s = { active: 'ag', saved: null, local: true };
  s.ai = init({ app: { get: reg(), post: reg() }, isSameOriginLocal: () => s.local, retryMs: 20, dir, catalog: { engine: { build: 'x', files: { [`${process.platform}-${process.arch}`]: f('e.tar.gz') } }, models: [m('two', 'a.gguf', 'b.gguf'), m('bad', 'bad.gguf'), m('huge', 'huge.gguf')] },
    activeProfileId: () => s.active, activateProfile: (id) => { s.active = id; }, saveAndActivateProfile: (p) => { s.saved = p; s.active = p.id; } });
  s.call = (p, body) => new Promise(ok => { let c = 200; const res = { headersSent: false, status(x) { c = x; return res; }, json(b) { res.headersSent = true; ok({ c, b }); } }; r[`/api/local-ai${p}`]({ body }, res); });
  s.idle = () => until(async () => !(await s.call('')).b.job, 'download'); s.is = (st) => until(async () => (await s.call('')).b.status === st, st); return s;
}
test('install, download, run, switch the connection and switch it back', { skip }, async () => {
  await setup(); const dir = path.join(T, 'one'); const s = make(dir);
  let v = (await s.call('')).b; assert.strictEqual(v.engine.installed, false); assert.strictEqual(hits.length, 0, 'nothing downloads by itself');
  await s.call('/download', { id: 'engine' }); await s.idle(); v = (await s.call('')).b; assert.ok(v.engine.installed, v.error); assert.match(v.hardware.gpus[0].name, /4070/);
  drop = 1; await s.call('/download', { id: 'two' }); await s.idle(); v = (await s.call('')).b; assert.ok(v.models[0].installed, v.error); assert.ok(hits.some(h => h[0] === '/a.gguf' && /bytes=[1-9]/.test(h[1])), 'a dropped download resumes');
  assert.ok(fs.readFileSync(path.join(dir, 'models/a.gguf')).equals(blobs['a.gguf']));
  await s.call('/start', { model: 'two' }); await s.is('running'); assert.strictEqual(s.active, 'local-ai'); assert.match(s.saved.llmUrl, /^http:\/\/127\.0\.0\.1:\d+\/$/); assert.strictEqual(s.saved.apiType, 'chat_completion');
  assert.strictEqual((await s.call('/delete', { id: 'two' })).c, 400, 'a model in use is not deleted');
  const url = s.saved.llmUrl; await s.call('/stop'); assert.strictEqual(s.active, 'ag', 'back to the earlier connection'); await assert.rejects(fetch(url));
  await s.call('/start', { model: 'two' }); await s.is('running'); await s.ai.shutdown(); s.active = 'ag';
  const other = make(dir); await wait(150); assert.strictEqual((await other.call('')).b.status, 'off', 'does not start while another connection is chosen');
});
test('starts again with the app while it is the chosen connection', { skip }, async () => {
  await setup(); const s = make(path.join(T, 'one')); await s.call('/start', { model: 'two' }); await s.is('running'); await s.ai.shutdown();
  const st = path.join(T, 'one/state.json'); assert.strictEqual(JSON.parse(fs.readFileSync(st)).on, true);
  const again = make(path.join(T, 'one')); again.active = 'local-ai'; again.ai.resume(); await again.is('running'); await again.call('/stop'); assert.strictEqual(again.active, 'ag');
});
test('refuses bad files, bad paths and other computers; explains a memory failure', { skip }, async () => {
  await setup(); const s = make(path.join(T, 'one'));
  await s.call('/download', { id: 'bad' }); await s.idle(); let v = (await s.call('')).b; assert.match(v.error, /checksum/); assert.ok(!v.models[1].installed && !v.models[1].partial);
  for (const file of ['relative.gguf', '/etc/passwd', '/nope/x.gguf']) assert.strictEqual((await s.call('/start', { file })).c, 400);
  await s.call('/download', { id: 'huge' }); await s.idle(); await s.call('/start', { model: 'huge' }); await until(async () => (await s.call('')).b.error, 'error'); assert.match((await s.call('')).b.error, /not enough memory/); assert.strictEqual(s.active, 'ag');
  s.local = false; assert.strictEqual((await s.call('/download', { id: 'two' })).c, 403); assert.strictEqual((await s.call('')).b.folder, undefined);
});
test('hardware advice, and a complete catalog', () => {
  const [a, b] = init.parseDevices('  Vulkan0: Intel(R) HD Graphics 620 (KBL GT2) (11806 MiB, 10625 MiB free)\n  Vulkan1: AMD Radeon RX 7900 XTX (24560 MiB, 24000 MiB free)'); assert.ok(a.shared && !b.shared);
  const fit = (id, ram, vram) => init.fitOf(real.models.find(m => m.id === id), { ram: ram * 2 ** 30, gpus: vram ? [{ bytes: vram * 2 ** 30, shared: false }] : [] });
  assert.strictEqual(fit('cydonia-q4', 32, 24), 'fast'); assert.strictEqual(fit('cydonia-q4', 32, 8), 'ok'); assert.strictEqual(fit('cydonia-q4', 32, 0), 'slow'); assert.strictEqual(fit('qwen4-q4', 16, 8), 'no'); assert.strictEqual(fit('qwen4-q4', 64, 16), 'ok');
  for (const f of [...Object.values(real.engine.files), ...real.models.flatMap(m => m.files)]) { assert.match(f.sha256, /^[0-9a-f]{64}$/); assert.match(f.url, /^https:\/\/(github\.com\/ggml-org|huggingface\.co\/[\w./-]+\/resolve\/[0-9a-f]{40})\//); assert.ok(f.size > 1e6); }
});
