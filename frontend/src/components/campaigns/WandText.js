import React, { useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import '../modals/CharacterEditorModal.css';

// A textarea with the 🪄 from the character cards: the LLM writes or rewrites THIS field, using
// the surrounding fields as context (this field's own text and purpose come first).
//   field   — what this is ("room welcome message"), guide — how it should read,
//   context — { label: text } of the other fields (empty ones are skipped).

const clip = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n)}…` : String(s || ''));
export const ctxOf = (obj) => Object.entries(obj || {}).filter(([, v]) => String(v || '').trim()).map(([k, v]) => `${k}: ${clip(v, 700)}`).join('\n');

export default function WandText({ value, onChange, field, guide, context, rows = 2, placeholder, maxTokens = 300, style }) {
  const { api } = useApp();
  const [busy, setBusy] = useState(false);
  const cancelled = useRef(false);
  const run = async () => {
    if (busy) { cancelled.current = true; setBusy(false); return; }
    const current = String(value || '').trim();
    const ctx = typeof context === 'function' ? context() : context;
    const prompt = `You are helping write content for an interactive inflation roleplay game set in a zone of rooms (like a MUD).

YOU ARE WRITING: ${field}
${guide ? `How it should read: ${guide}\n` : ''}${current ? `\nCURRENT TEXT OF THIS FIELD (most important — keep its facts, names and intent; improve and flesh it out):\n${current}\n` : ''}
${ctxOf(ctx) ? `Other details, for consistency only (do not copy them in or describe them unless this field needs it):\n${ctxOf(ctx)}\n` : ''}
Rules:
- Use [Player] for the player's name; keep any [Player], [Char], [Gender] or [CharGender] tokens as they are.
- Natural, grounded language; no purple prose.
- No headings, labels, quotes around the whole thing, or explanations.

${current ? 'Write the improved text now.' : `Write the ${field} now.`} Output only the text.`;
    try {
      cancelled.current = false;
      setBusy(true);
      const r = await api.generateText({ prompt, maxTokens });
      if (cancelled.current) return;
      const t = String(r?.text || '').trim().replace(/^["“](.*)["”]$/s, '$1');
      if (t) onChange(t);
    } catch (e) {
      if (!cancelled.current) alert(`Could not enhance: ${e.message}`);
    } finally {
      if (!cancelled.current) setBusy(false);
    }
  };
  return (
    <div className="zn-wand" style={style}>
      <textarea rows={rows} value={value || ''} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} disabled={busy} />
      <button type="button" className={`btn-icon btn-magic ${busy ? 'active enhancing' : ''}`} onClick={run}
        title={busy ? 'Writing… click to stop' : current(value) ? 'Rewrite this with the AI (uses the other fields for context)' : 'Write this with the AI (uses the other fields for context)'}>🪄</button>
    </div>
  );
}
const current = (v) => String(v || '').trim();
