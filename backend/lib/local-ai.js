// Run the AI on this computer (optional). Nothing is downloaded until the player asks for it. Engine: llama.cpp's
// llama-server, a pinned build checked against its published checksum; models come straight from their authors'
// Hugging Face pages, also checked. Files live outside data/ so app updates and backups never touch them.
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), crypto = require('crypto');
const { spawn, spawnSync, execFile } = require('child_process');

const PROFILE_ID = 'local-ai';
const CTX = 16384, WORK_BYTES = 3e9; // room for the conversation on top of the model itself
const BASE = {
  apiType: 'auto', endpointStandard: 'llamacpp', promptTemplate: 'none', supportsSystemRole: true, maxTokens: 400, contextTokens: CTX, streaming: true,
  trimIncompleteSentences: true, enableThinking: false, impersonateMaxTokens: 200, overrideSamplers: true, frequencyPenalty: 0, presencePenalty: 0, typicalP: 1, topA: 0, tfs: 1,
  temperature: 0.8, topK: 0, topP: 0.95, minP: 0.05, repetitionPenalty: 1.05, repPenRange: 2048, temperatureLast: true, dryMultiplier: 0, xtcProbability: 0,
  stopSequences: ['\n[Player]:', '\n[Char]:', '\nUser:', '\nAssistant:'],
};
const FAMILY = {
  cydonia: { apiType: 'text_completion', promptTemplate: 'mistral-tekken', temperature: 1, topP: 1, minP: 0.05, repetitionPenalty: 1.05, dryMultiplier: 0.8, dryBase: 1.75, dryAllowedLength: 2, dryPenaltyLastN: 0, drySequenceBreakers: ['\n', ':', '"', '*'], impersonateMaxTokens: 175 },
  qwen: { apiType: 'chat_completion', promptTemplate: 'chatml', temperature: 0.7, topK: 20, topP: 0.95, minP: 0, repetitionPenalty: 1 },
};
const defaultDir = () => process.env.SWELLDREAMS_AI_DIR || (process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'SwellDreams', 'local-ai')
  : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'SwellDreams', 'local-ai'));

// Graphics chips that borrow normal memory: they report most of it as their own, so it must not count twice.
const SHARED_GPU = /Intel.*(HD|UHD|Iris|Graphics)(?!.*Arc)|Radeon(\(TM\))? (Vega \d+ |\d+M )?Graphics|llvmpipe/i;
function parseDevices(text) {
  return String(text).split('\n').map(l => /^\s*\w+\d+:\s*(.+?)\s*\((\d+) MiB, (\d+) MiB free\)/.exec(l)).filter(Boolean)
    .map(m => ({ name: m[1], bytes: Number(m[2]) * 1048576, shared: SHARED_GPU.test(m[1]) }));
}
// fast: the model fits on the graphics card. ok: at least half of it does. slow: mostly on the processor. no: not enough memory.
function fitOf(model, hw) {
  const total = model.files.reduce((s, f) => s + f.size, 0) + WORK_BYTES;
  const vram = hw.gpus.filter(g => !g.shared).reduce((m, g) => m + g.bytes, 0);
  if (total > vram + hw.ram * 0.8) return 'no';
  if (vram >= model.gpuBytes + WORK_BYTES * 0.8) return 'fast';
  return vram >= model.gpuBytes / 2 ? 'ok' : 'slow';
}

module.exports = function initLocalAi(ctx) {
  const { app, isSameOriginLocal } = ctx;
  const catalog = ctx.catalog || require('./local-ai-catalog.json');
  const DIR = ctx.dir || defaultDir(), MODELS = path.join(DIR, 'models'), STATE = path.join(DIR, 'state.json');
  const pkg = catalog.engine.files[`${process.platform}-${process.arch}`] || null;
  const ENGINE = path.join(DIR, 'engine', catalog.engine.build);
  const EXE = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const readState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return {}; } };
  const writeState = (patch) => { fs.mkdirSync(DIR, { recursive: true }); const next = { ...readState(), ...patch }; fs.writeFileSync(`${STATE}.tmp`, JSON.stringify(next, null, 2)); fs.renameSync(`${STATE}.tmp`, STATE); return next; };
  const enginePath = () => { const p = path.join(ENGINE, EXE); return fs.existsSync(p) ? p : null; };
  const modelById = (id) => catalog.models.find(m => m.id === id);
  const fileAt = (f) => path.join(MODELS, f.name);
  const sizeOf = (p) => { try { return fs.statSync(p).size; } catch (e) { return 0; } };
  const hasModel = (m) => m.files.every(f => sizeOf(fileAt(f)) === f.size);

  let hardware = null, job = null, error = '', status = 'off', child = null, port = 0, running = null, log = [];

  function readHardware() {
    if (hardware) return Promise.resolve(hardware);
    const base = { ram: os.totalmem(), gpus: [] }; const exe = enginePath();
    if (!exe) return Promise.resolve(base);
    return new Promise(resolve => execFile(exe, ['--list-devices'], { cwd: ENGINE, timeout: 20000, windowsHide: true }, (e, out, err) => { hardware = { ...base, gpus: parseDevices(`${out}\n${err}`) }; resolve(hardware); }));
  }

  // ---- Downloads: one at a time, resumable, checked against the published SHA-256 before use.
  async function fetchFile(f, dest, j) {
    if (sizeOf(dest) === f.size) { j.done += f.size; return; }
    const part = `${dest}.part`; const before = j.done;
    for (let tries = 0; ; tries++) {
      let have = sizeOf(part); if (have > f.size) { fs.unlinkSync(part); have = 0; }
      try {
        if (have < f.size) {
          const res = await fetch(f.url, { signal: j.abort.signal, headers: have ? { Range: `bytes=${have}-` } : {} });
          if (!res.ok) throw Object.assign(new Error(`the download server answered ${res.status}`), { final: res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408 });
          if (have && res.status !== 206) have = 0; // the server ignored the range: start over
          j.done = before + have;
          const out = await fs.promises.open(part, have ? 'a' : 'w');
          try { for await (const chunk of res.body) { await out.write(chunk); j.done += chunk.length; } } finally { await out.close(); }
        }
        if (sizeOf(part) !== f.size) throw new Error('the connection dropped');
        break;
      } catch (e) {
        if (j.abort.signal.aborted) throw new Error('cancelled');
        if (e.final || e.code === 'ENOSPC' || tries >= 5) throw e;
        await new Promise(r => setTimeout(r, ctx.retryMs ?? 3000));
      }
    }
    j.step = 'checking';
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(part, { highWaterMark: 1 << 20 })) { if (j.abort.signal.aborted) throw new Error('cancelled'); hash.update(chunk); }
    if (hash.digest('hex') !== f.sha256) { fs.unlinkSync(part); throw new Error(`${f.name} did not match its checksum and was deleted. Try again.`); }
    fs.renameSync(part, dest); j.done = before + f.size; j.step = 'downloading';
  }
  function runJob(id, files, dirOf, after) {
    const j = job = { id, done: 0, total: files.reduce((s, f) => s + f.size, 0), step: 'downloading', abort: new AbortController() }; error = '';
    return (async () => {
      const dir = path.dirname(dirOf(files[0])); fs.mkdirSync(dir, { recursive: true });
      const left = files.reduce((s, f) => s + (sizeOf(dirOf(f)) === f.size ? 0 : f.size - sizeOf(`${dirOf(f)}.part`)), 0);
      const st = fs.statfsSync(dir); const free = st.bavail * st.bsize;
      if (left + 1e9 > free) throw new Error(`not enough disk space: ${(left / 1e9 + 1).toFixed(0)} GB needed, ${(free / 1e9).toFixed(0)} GB free`);
      for (const f of files) await fetchFile(f, dirOf(f), j);
      if (after) { j.step = 'installing'; await after(); }
    })().catch(e => { if (e.message !== 'cancelled') { error = e.message; console.error(`[LocalAI] ${id}:`, e.message); } }).finally(() => { if (job === j) job = null; });
  }
  function installEngine() {
    const archive = path.join(DIR, 'engine', pkg.name);
    return runJob('engine', [pkg], () => archive, async () => {
      const tmp = `${ENGINE}.tmp`; fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
      if (pkg.name.endsWith('.zip')) new (require('adm-zip'))(archive).extractAllTo(tmp, true);
      else await new Promise((ok, no) => execFile('tar', ['-xzf', archive, '-C', tmp], e => (e ? no(new Error(`could not unpack the engine: ${e.message}`)) : ok())));
      const root = fs.existsSync(path.join(tmp, EXE)) ? tmp : path.join(tmp, fs.readdirSync(tmp).find(d => fs.existsSync(path.join(tmp, d, EXE))) || '');
      if (!fs.existsSync(path.join(root, EXE))) throw new Error('the engine download did not contain the AI server');
      fs.rmSync(ENGINE, { recursive: true, force: true }); fs.renameSync(root, ENGINE); fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(archive, { force: true });
      hardware = null; await readHardware();
    });
  }

  // ---- The engine process
  const freePort = (want) => new Promise((resolve) => {
    const s = net.createServer(); s.once('error', () => (want ? resolve(freePort(0)) : resolve(0)));
    s.listen(want, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  // A hard kill of the app (power cut, Task Manager) can leave the engine holding the graphics memory.
  function clearLeftover() {
    const pid = Number(readState().pid); if (!pid) return;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/F', '/PID', String(pid), '/FI', `IMAGENAME eq ${EXE}`], { windowsHide: true });
      else if (spawnSync('ps', ['-o', 'args=', '-p', String(pid)]).stdout?.toString().includes(DIR)) process.kill(pid, 'SIGKILL');
    } catch (e) { /* already gone */ }
    writeState({ pid: 0 });
  }
  function target(choice) {
    const m = modelById(choice.model); if (m) return hasModel(m) ? { file: fileAt(m.files[0]), name: m.name, family: m.family } : null;
    return choice.file && fs.existsSync(choice.file) ? { file: choice.file, name: path.basename(choice.file, '.gguf'), family: '' } : null;
  }
  async function start(choice) {
    const t = target(choice); if (!t) throw new Error('that model is not on this computer');
    if (!enginePath()) throw new Error('the AI engine is not installed');
    await stop({ keep: true }); clearLeftover();
    status = 'starting'; error = ''; log = []; running = { ...choice, name: t.name };
    port = await freePort(8791);
    if (status !== 'starting') return;
    const c = child = spawn(enginePath(), ['-m', t.file, '--host', '127.0.0.1', '--port', String(port), '-c', String(CTX), '-np', '1', '--no-ui', '--offline'], { cwd: ENGINE, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    writeState({ on: true, choice, pid: c.pid || 0 });
    const keep = (d) => { log.push(...String(d).split('\n').filter(l => l.trim())); if (log.length > 60) log = log.slice(-60); }; c.stdout.on('data', keep); c.stderr.on('data', keep);
    const gone = (why) => { if (child !== c) return; child = null; running = null; status = 'off'; error = why; writeState({ pid: 0 }); console.error('[LocalAI]', why); };
    c.on('error', e => gone(`the AI engine could not start: ${e.message}`));
    c.on('exit', (code) => gone(`the AI engine stopped${status === 'starting' ? ' while loading the model' : ''} (${/out of memory|failed to allocate|ErrorOutOfDeviceMemory|unable to allocate/i.test(log.join('\n')) ? 'not enough memory: try a smaller model or close other programs' : `code ${code}`})`));
    console.log(`[LocalAI] loading ${t.name} on port ${port}`);
    for (const until = Date.now() + 15 * 60000; child === c && Date.now() < until;) {
      const ok = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) }).then(r => r.ok, () => false);
      if (child !== c) return;
      if (ok) {
        const active = ctx.activeProfileId(); if (active !== PROFILE_ID) writeState({ previous: active || '' });
        ctx.saveAndActivateProfile({ ...BASE, ...(FAMILY[t.family] || {}), id: PROFILE_ID, name: `This computer: ${t.name}`, llmUrl: `http://127.0.0.1:${port}/` });
        status = 'running'; console.log(`[LocalAI] ready: ${t.name}`); return;
      }
      await new Promise(r => setTimeout(r, 700));
    }
    if (child === c) { await stop({ keep: true }); error = 'the model took too long to load'; }
  }
  function stop({ keep = false } = {}) {
    const c = child; child = null; running = null; status = 'off';
    if (!keep) {
      const { previous } = writeState({ on: false });
      if (previous && ctx.activeProfileId() === PROFILE_ID) ctx.activateProfile(previous);
    }
    if (!c || c.exitCode !== null || c.signalCode) return Promise.resolve();
    return new Promise(resolve => { const t = setTimeout(() => c.kill('SIGKILL'), 5000); c.once('exit', () => { clearTimeout(t); writeState({ pid: 0 }); resolve(); }); c.kill(); });
  }
  // The app is closing: runs synchronously, whatever ends the process.
  process.on('exit', () => { if (child) { try { child.kill('SIGKILL'); } catch (e) { /* gone */ } } });

  async function view(isLocal) {
    const hw = await readHardware(); const s = readState();
    return {
      supported: !!pkg, local: isLocal, engine: { installed: !!enginePath(), size: pkg?.size || 0, page: catalog.engine.page, license: catalog.engine.license },
      hardware: { ram: hw.ram, gpus: hw.gpus }, status, running, error, job: job && { id: job.id, done: job.done, total: job.total, step: job.step }, choice: s.choice || null,
      models: catalog.models.map(m => ({ id: m.id, name: m.name, note: m.note, page: m.page, license: m.license, size: m.files.reduce((a, f) => a + f.size, 0), installed: hasModel(m), partial: m.files.some(f => sizeOf(`${fileAt(f)}.part`) > 0 || sizeOf(fileAt(f)) > 0), fit: fitOf(m, hw) })),
      ...(isLocal ? { folder: DIR } : {}),
    };
  }
  // Installing and running programs is for the person at this computer only.
  const local = (fn) => async (req, res) => {
    if (!isSameOriginLocal(req)) return res.status(403).json({ error: 'Set this up on the computer that runs SwellDreams.' });
    try { await fn(req, res); if (!res.headersSent) res.json(await view(true)); } catch (e) { if (!res.headersSent) res.status(400).json({ error: e.message }); }
  };
  app.get('/api/local-ai', async (req, res) => res.json(await view(isSameOriginLocal(req))));
  app.post('/api/local-ai/download', local(async (req) => {
    if (job) throw new Error('something is already downloading');
    if (!pkg) throw new Error('this kind of computer is not supported yet');
    if (req.body?.id === 'engine') { installEngine(); return; }
    const m = modelById(req.body?.id); if (!m) throw new Error('unknown model');
    runJob(m.id, m.files, fileAt);
  }));
  app.post('/api/local-ai/cancel', local(async () => { job?.abort.abort(); }));
  app.post('/api/local-ai/delete', local(async (req) => {
    const m = modelById(req.body?.id); if (!m) throw new Error('unknown model');
    if (job?.id === m.id) throw new Error('cancel the download first');
    if (running?.model === m.id) throw new Error('turn the AI off first');
    for (const f of m.files) for (const p of [fileAt(f), `${fileAt(f)}.part`]) fs.rmSync(p, { force: true });
  }));
  app.post('/api/local-ai/start', local(async (req) => {
    const file = String(req.body?.file || '').trim().replace(/^"|"$/g, '');
    if (file && (!path.isAbsolute(file) || !/\.gguf$/i.test(file) || !fs.existsSync(file))) throw new Error('that file was not found. Give the full path to a .gguf model file.');
    const choice = file ? { file } : { model: String(req.body?.model || '') };
    if (!target(choice)) throw new Error('that model is not on this computer');
    if (!enginePath()) throw new Error('the AI engine is not installed');
    start(choice).catch(e => { status = 'off'; running = null; error = e.message; }); status = 'starting';
  }));
  app.post('/api/local-ai/stop', local(async () => { await stop(); }));

  const resume = () => { const s = readState(); if (status === 'off' && s.choice && enginePath() && target(s.choice)) start(s.choice).catch(e => { status = 'off'; error = e.message; }); };
  clearLeftover();
  if (readState().on && ctx.activeProfileId() === PROFILE_ID) resume();
  return { PROFILE_ID, resume, stop, shutdown: () => stop({ keep: true }) };
};
Object.assign(module.exports, { parseDevices, fitOf });
