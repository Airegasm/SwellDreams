import React, { useState, useEffect, useRef, useCallback } from 'react';
import { API_BASE } from '../../config';
import { apiFetch } from '../../utils/api';

const gb = (b) => `${(b / 1e9).toFixed(b < 1e9 ? 2 : 1)} GB`;
const FIT = {
  fast: ['Good fit', 'It fits on your graphics card.'],
  ok: ['Will run', 'Part of it runs in normal memory, so replies take longer.'],
  slow: ['Slow', 'It would run mostly on your processor. A reply can take several minutes.'],
  no: ['Too big', 'This computer does not have enough memory for it.'],
};

// "Run AI on This Computer": downloads llama.cpp and a model on request, starts it, and connects the app to it.
function LocalAiPanel({ onReady, onOff }) {
  const [s, setS] = useState(null);
  const [file, setFile] = useState('');
  const [msg, setMsg] = useState('');
  const last = useRef(null);
  const cb = useRef({}); cb.current = { onReady, onOff };
  const take = useCallback((d) => {
    const was = last.current; last.current = d.status; setS(d);
    if (was && was !== 'running' && d.status === 'running') cb.current.onReady?.();
    if (was === 'running' && d.status === 'off') cb.current.onOff?.();
  }, []);
  const load = useCallback(() => apiFetch(`${API_BASE}/api/local-ai`).then(take).catch(() => {}), [take]);
  const busy = !!s?.job || s?.status === 'starting';
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(load, busy ? 1000 : 10000); return () => clearInterval(t); }, [load, busy]);
  const act = async (what, body) => {
    setMsg('');
    try { take(await apiFetch(`${API_BASE}/api/local-ai/${what}`, { method: 'POST', body: JSON.stringify(body || {}), timeout: 30000 })); }
    catch (e) { setMsg(e.message || 'That did not work'); }
  };
  if (!s) return <p className="section-hint">Checking this computer…</p>;
  if (!s.supported) return <p className="section-hint">This works on 64-bit Windows and Linux PCs for now. You can still connect to an AI server below.</p>;
  if (!s.local) return <p className="section-hint">{s.status === 'running' ? `The AI is running on the SwellDreams computer (${s.running?.name}).` : 'You can set this up on the computer that runs SwellDreams.'}</p>;

  const { job } = s; const pct = job?.total ? Math.floor((job.done / job.total) * 100) : 0;
  const gpu = s.hardware.gpus.find(g => !g.shared);
  const progress = job && (
    <div style={{ margin: '8px 0' }}>
      <progress value={pct} max="100" style={{ width: '100%' }} aria-label="Download progress" />
      <div className="section-hint" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span>{job.step === 'downloading' ? `${gb(job.done)} of ${gb(job.total)} (${pct}%)` : job.step === 'checking' ? 'Checking the download…' : 'Installing…'}</span>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => act('cancel')}>Cancel</button>
      </div>
    </div>
  );
  const start = (body, fit) => {
    if ((fit === 'no' || fit === 'slow') && !window.confirm(`${FIT[fit][1]} Start it anyway?`)) return;
    act('start', body);
  };
  const download = (m) => {
    if ((m.fit === 'no' || m.fit === 'slow') && !window.confirm(`${FIT[m.fit][1]} Download ${gb(m.size)} anyway?`)) return;
    act('download', { id: m.id });
  };

  return (
    <div className="local-ai">
      <p className="section-hint">Chat without a separate AI server or an online service. Everything stays on this computer. It's optional: if you already use another AI, nothing changes.</p>
      {(msg || s.error) && <p role="alert" style={{ color: '#ff8a80' }}>{msg || `Something went wrong: ${s.error}`}</p>}
      {s.status !== 'off' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '8px 0', flexWrap: 'wrap' }}>
          <strong>{s.status === 'running' ? `Running: ${s.running?.name}` : `Loading ${s.running?.name || 'the model'}… this can take a few minutes`}</strong>
          <button type="button" className="btn btn-sm btn-danger" onClick={() => act('stop')}>Turn off</button>
        </div>
      )}
      {!s.engine.installed ? (
        <>
          <p>First, install the AI engine ({Math.round(s.engine.size / 1e6)} MB). It then checks your graphics card so you can see which models suit this computer.</p>
          {progress || <button type="button" className="btn btn-primary" onClick={() => act('download', { id: 'engine' })}>Install the AI engine</button>}
        </>
      ) : (
        <>
          <p className="section-hint">This computer: {gpu ? `${gpu.name} with ${Math.round(gpu.bytes / 1073741824)} GB` : 'no separate graphics card found'}, {Math.round(s.hardware.ram / 1073741824)} GB memory.
            {!gpu && ' These models need a good graphics card to reply quickly.'}</p>
          {s.models.map(m => {
            const on = s.running?.model === m.id;
            return (
              <div key={m.id} style={{ borderTop: '1px solid rgba(128,128,128,.35)', padding: '10px 0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 260px' }}>
                    <strong>{m.name}</strong> <span className="section-hint">{gb(m.size)} · <span title={FIT[m.fit][1]}>{FIT[m.fit][0]}</span></span>
                    <div className="section-hint">{m.note} {FIT[m.fit][1]}</div>
                    <div className="section-hint"><a href={m.page} target="_blank" rel="noreferrer">Model page</a> · License: {m.license}</div>
                  </div>
                  {m.installed
                    ? <button type="button" className="btn btn-sm btn-primary" disabled={on || s.status === 'starting'} onClick={() => start({ model: m.id }, m.fit)}>{on ? 'In use' : 'Use'}</button>
                    : <button type="button" className="btn btn-sm btn-secondary" disabled={!!job} onClick={() => download(m)}>{m.partial ? 'Continue download' : 'Download'}</button>}
                  {(m.installed || m.partial) && job?.id !== m.id && !on && (
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => window.confirm(`Delete ${m.name} from this computer?`) && act('delete', { id: m.id })}>Delete</button>
                  )}
                </div>
                {job?.id === m.id && progress}
              </div>
            );
          })}
          <div style={{ borderTop: '1px solid rgba(128,128,128,.35)', padding: '10px 0' }}>
            <label htmlFor="local-ai-file"><strong>Use a model file you already have</strong> <span className="section-hint">(.gguf)</span></label>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <input id="local-ai-file" type="text" value={file} onChange={e => setFile(e.target.value)} placeholder="Full path to the .gguf file" style={{ flex: 1 }} />
              <button type="button" className="btn btn-sm btn-secondary" disabled={!file.trim() || s.status === 'starting'} onClick={() => act('start', { file })}>Use</button>
            </div>
          </div>
          <p className="section-hint">Files are kept in {s.folder}. The AI starts with SwellDreams while it is your chosen connection, and closes with it.</p>
        </>
      )}
      <p className="section-hint">Powered by <a href={s.engine.page} target="_blank" rel="noreferrer">llama.cpp</a> ({s.engine.license}).</p>
    </div>
  );
}
export default LocalAiPanel;
