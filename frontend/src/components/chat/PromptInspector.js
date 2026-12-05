import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import './PromptInspector.css';

// 🔍 Prompt Inspector — shows exactly what was sent to the model for a message: every section of the
// system prompt with a token estimate, the chat history / prompt, and the samplers in effect.
// Data comes from the backend's in-memory prompt log (last ~40 requests; lost on restart).
const est = (t) => Math.ceil(String(t || '').length / 3.6); // rough tokens

function splitSections(sys) {
  const out = [];
  const re = /\n?=== ([^=\n]{2,80}?) ===\n/g;
  let last = 0; let title = 'Character & setup'; let m;
  while ((m = re.exec(sys))) {
    if (/^END\b/i.test(m[1])) continue;
    const chunk = sys.slice(last, m.index);
    if (chunk.trim()) out.push({ title, text: chunk });
    title = m[1]; last = m.index;
  }
  const tail = sys.slice(last);
  if (tail.trim()) out.push({ title, text: tail });
  return out;
}

function PromptInspector({ message, onClose }) {
  const [log, setLog] = useState(null);
  const [idx, setIdx] = useState(-1);
  useEffect(() => {
    apiFetch(`${API_BASE}/api/debug/prompts`).then(d => {
      const list = (d?.prompts || []);
      setLog(list);
      // The request that produced this message: the latest real generation started before it appeared.
      const t = (message?.timestamp || Date.now()) + 1500;
      let best = -1;
      list.forEach((r, i) => { if (r.ts <= t && (r.settings?.maxTokens || 0) > 40) best = i; });
      setIdx(best >= 0 ? best : list.length - 1);
    }).catch(() => setLog([]));
  }, [message]);

  const r = log && idx >= 0 ? log[idx] : null;
  const sections = r ? splitSections(r.systemPrompt || '') : [];
  const historyText = r ? (r.messages ? r.messages.map(m => `[${m.role}] ${m.content}`).join('\n\n') : r.prompt) : '';
  const total = r ? est(r.systemPrompt) + est(historyText) : 0;
  const s = r?.settings || {};

  return (
    <div className="pi-overlay" onClick={onClose}>
      <div className="pi-panel" onClick={(e) => e.stopPropagation()}>
        <div className="pi-head">
          <strong>🔍 What was sent</strong>
          {log && log.length > 0 && (
            <span className="pi-nav">
              <button type="button" disabled={idx <= 0} onClick={() => setIdx(i => i - 1)}>‹</button>
              <span>{idx + 1}/{log.length}{r ? ` · ${new Date(r.ts).toLocaleTimeString()} · ${r.kind}` : ''}</span>
              <button type="button" disabled={idx >= log.length - 1} onClick={() => setIdx(i => i + 1)}>›</button>
            </span>
          )}
          <button type="button" className="pi-close" onClick={onClose}>✕</button>
        </div>
        {!log && <p className="pi-hint">Loading…</p>}
        {log && !r && <p className="pi-hint">No requests recorded yet (the log is in memory and clears when the backend restarts).</p>}
        {r && (
          <>
            <div className="pi-samplers">
              <span>~{total.toLocaleString()} tokens{s.contextTokens ? ` of ${Number(s.contextTokens).toLocaleString()}` : ''}</span>
              {s.model && <span>{s.model}</span>}
              <span>{s.endpoint || '?'}{s.template ? ` · ${s.template}` : ''}</span>
              <span>max {s.maxTokens}</span>
              <span>temp {s.temperature}</span>
              {s.minP != null && <span>min_p {s.minP}</span>}
              {s.topP != null && s.topP !== 1 && <span>top_p {s.topP}</span>}
              {s.topK ? <span>top_k {s.topK}</span> : null}
              {s.repetitionPenalty && s.repetitionPenalty !== 1 ? <span>rep {s.repetitionPenalty}</span> : null}
              {s.dryMultiplier ? <span>DRY {s.dryMultiplier}</span> : null}
              {s.xtcProbability ? <span>XTC {s.xtcProbability}</span> : null}
              {s.dynaTempRange ? <span>dynatemp ±{s.dynaTempRange}</span> : null}
              {s.adaptiveTarget ? <span>adaptive-P {s.adaptiveTarget}/{s.adaptiveDecay}</span> : null}
            </div>
            {sections.map((sec, i) => (
              <details key={i} className="pi-sec" open={i === 0 && sections.length < 4}>
                <summary><span>{sec.title}</span><em>~{est(sec.text)} tok</em></summary>
                <pre>{sec.text.trim()}</pre>
              </details>
            ))}
            <details className="pi-sec">
              <summary><span>{r.messages ? `Chat messages (${r.messages.length})` : 'Prompt / history'}</span><em>~{est(historyText)} tok</em></summary>
              <pre>{historyText}</pre>
            </details>
          </>
        )}
      </div>
    </div>
  );
}

export default PromptInspector;
