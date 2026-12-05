import React, { useState, useRef, useEffect } from 'react';
import { substituteVariables } from '../../utils/variableSubstitution';
import './ChoiceBar.css';

// Choice Bar — docked between the chat and the input (replaces the in-chat choice bubbles).
// Shows whatever the story is asking right now as short chips:
//   • Player Choice (single pick)  — tap a chip; 🎲 Random / ✕ Cancel when the author allowed them
//   • Choose Multi                 — chips toggle, ✓ Confirm
//   • Select Member                — one chip per eligible member, ✕ Cancel
// Long-press (mobile) / hover (desktop) a chip to read its full description. Typing your own
// message instead of tapping counts as a custom answer (handled by Chat's submit).
function ChoiceBar({ choiceData, onChoice, multiData, onConfirmMulti, selectData, onSelectMember, subContext }) {
  const [multiSel, setMultiSel] = useState(() => new Set());
  const [peek, setPeek] = useState(null);       // { label, text } shown above the chips
  const [promptOpen, setPromptOpen] = useState(false);
  const pressTimer = useRef(null);
  const pressFired = useRef(false);

  // New question → fresh multi selection / collapsed prompt / no peek.
  const key = choiceData ? `c${choiceData.choiceId || ''}${(choiceData.choices || []).length}`
    : multiData ? `m${(multiData.choices || []).map(c => c.id).join(',')}`
    : selectData ? `s${(selectData.members || []).map(m => m.id).join(',')}` : '';
  useEffect(() => { setMultiSel(new Set()); setPeek(null); setPromptOpen(false); }, [key]);

  if (!choiceData && !multiData && !selectData) return null;

  const sub = (t) => substituteVariables(t || '', subContext);
  const pressHandlers = (label, desc) => ({
    onTouchStart: () => {
      pressFired.current = false;
      if (!desc) return;
      pressTimer.current = setTimeout(() => { pressFired.current = true; setPeek({ label, text: desc }); }, 450);
    },
    onTouchEnd: () => clearTimeout(pressTimer.current),
    onTouchMove: () => clearTimeout(pressTimer.current),
    onContextMenu: (e) => { if (desc) e.preventDefault(); },
    title: desc ? `${label} — ${desc}` : label,
  });
  // A long-press that opened the peek must not also pick the chip on release.
  const guard = (fn) => () => { if (pressFired.current) { pressFired.current = false; return; } fn(); };

  let heading = '';
  let prompt = '';
  let chips = null;

  if (choiceData) {
    const choices = choiceData.choices || [];
    heading = 'Choose';
    prompt = sub(choiceData.description);
    chips = (
      <>
        {choices.map(c => {
          const label = sub(c.label);
          return (
            <button key={c.id} type="button" className="cb-chip" {...pressHandlers(label, sub(c.description))}
              onClick={guard(() => onChoice(c))}>{label}</button>
          );
        })}
        {choiceData.addRandom && choices.length > 0 && (
          <button type="button" className="cb-chip cb-chip-aux" title="Pick one at random"
            onClick={() => onChoice(choices[Math.floor(Math.random() * choices.length)])}>🎲</button>
        )}
        {choiceData.addCancel && (
          <button type="button" className="cb-chip cb-chip-aux cb-chip-cancel" title="Cancel — close this and abort the running script"
            onClick={() => onChoice({ id: '__cancel__', label: 'Cancel' })}>✕</button>
        )}
      </>
    );
  } else if (multiData) {
    const choices = multiData.choices || [];
    heading = 'Pick any';
    prompt = sub(multiData.description);
    const toggle = (id) => setMultiSel(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    chips = (
      <>
        {choices.map(c => {
          const label = sub(c.label);
          const on = multiSel.has(c.id);
          return (
            <button key={c.id} type="button" className={`cb-chip ${on ? 'cb-chip-on' : ''}`} aria-pressed={on}
              {...pressHandlers(label, sub(c.description))} onClick={guard(() => toggle(c.id))}>
              {on ? '☑ ' : '☐ '}{label}
            </button>
          );
        })}
        <button type="button" className="cb-chip cb-chip-confirm" disabled={multiSel.size === 0}
          onClick={() => onConfirmMulti(choices.filter(c => multiSel.has(c.id)))}>✓ {multiSel.size || ''}</button>
      </>
    );
  } else if (selectData) {
    heading = 'Who?';
    prompt = sub(selectData.prompt);
    chips = (
      <>
        {(selectData.members || []).map(m => (
          <button key={m.id} type="button" className="cb-chip" onClick={() => onSelectMember(m.id)}>{m.name}</button>
        ))}
        <button type="button" className="cb-chip cb-chip-aux cb-chip-cancel" title="Cancel" onClick={() => onSelectMember(null)}>✕</button>
      </>
    );
  }

  return (
    <div className="choice-bar" role="group" aria-label={heading}>
      {peek && (
        <div className="cb-peek" onClick={() => setPeek(null)}>
          <strong>{peek.label}</strong> — {peek.text}
          <span className="cb-peek-close">✕</span>
        </div>
      )}
      {prompt && (
        <button type="button" className={`cb-prompt ${promptOpen ? 'open' : ''}`} onClick={() => setPromptOpen(o => !o)}
          title={promptOpen ? 'Collapse' : 'Show the full question'}>
          {prompt}
        </button>
      )}
      <div className="cb-row">
        <span className="cb-heading">{heading}</span>
        <div className="cb-chips">{chips}</div>
      </div>
    </div>
  );
}

export default ChoiceBar;
