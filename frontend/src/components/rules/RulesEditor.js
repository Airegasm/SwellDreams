import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon';
import StepForm, { Field, Seg, Txt, Num, Sel, Check, WhoSel, freshOption } from './StepForm';
import {
  WHEN_GROUPS, WHEN_TYPES, whenMeta, STEP_GROUPS, STEP_TYPES, stepMeta, groupColor, newStep, newRule, uid,
  summarizeWhen, summarizeStep, summarizeOnlyIf,
} from './ruleCatalog';
import './RulesEditor.css';

// ============================================================================
// Story Rules editor — WHEN → ONLY IF → DO. Desktop: list + detail side by side. Phone: list, then a
// full-screen rule view; steps edit in a bottom sheet. (Engine: backend/services/rules-engine.js)
// ============================================================================

const TL_MAX = 110;
const useIsPhone = () => {
  const q = '(max-width: 720px)';
  const [m, setM] = useState(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(q).matches : false));
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(q);
    const on = (e) => setM(e.matches);
    mq.addEventListener ? mq.addEventListener('change', on) : mq.addListener(on);
    return () => (mq.removeEventListener ? mq.removeEventListener('change', on) : mq.removeListener(on));
  }, []);
  return m;
};

// Deep helpers over a step tree --------------------------------------------------------------------
export const cloneWithNewIds = (x) => {
  if (Array.isArray(x)) return x.map(cloneWithNewIds);
  if (x && typeof x === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(x)) o[k] = k === 'id' && typeof v === 'string' ? uid(v.split('-')[0] || 's') : cloneWithNewIds(v);
    return o;
  }
  return x;
};

// ============================================================================
export default function RulesEditor({ rules = [], onChange, people = [], ctx = {}, greetings = [], libraryRules = [], linkedIds = null, onLinkedChange = null, onSendToLibrary = null, title = 'Story rules', sets = false }) {
  const phone = useIsPhone();
  const [selId, setSelId] = useState(null);
  const [filter, setFilter] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [setPick, setSetPick] = useState(''); // library page: show one scenario set
  const [openSets, setOpenSets] = useState({}); // card: expanded library sets
  const sel = rules.find(r => r.id === selId) || null;

  useEffect(() => { if (selId && !rules.some(r => r.id === selId)) setSelId(null); }, [rules, selId]);

  const setRule = (id, next) => onChange(rules.map(r => (r.id === id ? next : r)));
  const addRule = (whenType) => {
    const r = newRule(whenType);
    r.name = whenMeta(whenType).label;
    if (sets && setPick) r.set = setPick;
    onChange([...rules, r]);
    setSelId(r.id);
    setShowNew(false);
  };
  const delRule = (id) => {
    const r = rules.find(x => x.id === id);
    if (!window.confirm(`Delete the rule “${r?.name || 'Untitled'}”?`)) return;
    onChange(rules.filter(x => x.id !== id));
  };
  const dupRule = (id) => {
    const r = rules.find(x => x.id === id);
    if (!r) return;
    const c = { ...cloneWithNewIds(r), id: uid('rule'), name: `${r.name || 'Rule'} (copy)` };
    onChange([...rules, c]);
    setSelId(c.id);
  };

  const allForPickers = useMemo(() => [...rules, ...libraryRules.map(r => ({ ...r, library: true }))], [rules, libraryRules]);
  const fullCtx = { ...ctx, people, rules: allForPickers };

  const q = filter.trim().toLowerCase();
  const setNames = sets ? [...new Set(rules.map(r => r.set).filter(Boolean))].sort() : [];
  const inSet = setPick && setNames.includes(setPick) ? rules.filter(r => r.set === setPick) : rules;
  const visible = inSet.filter(r => !q || `${r.name} ${summarizeWhen(r.when, people)}`.toLowerCase().includes(q));

  const list = (
    <div className="re-side">
      <div className="re-side-head">
        <div className="re-search">
          <Icon name="search" size={16} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search rules" aria-label="Search rules" />
        </div>
        <button type="button" className="re-btn primary" onClick={() => setShowNew(true)}><Icon name="plus" size={16} /> <span>New rule</span></button>
      </div>
      {setNames.length > 0 && (
        <Sel value={setNames.includes(setPick) ? setPick : ''} onChange={setSetPick} placeholder={`All sets (${rules.length} rules)`}
          options={setNames.map(n => ({ value: n, label: `${n} (${rules.filter(r => r.set === n).length})` }))} />
      )}
      <Timeline rules={inSet} people={people} selId={selId} onSelect={setSelId} onMove={(id, patch) => { const r = rules.find(x => x.id === id); if (r) setRule(id, { ...r, when: { ...r.when, ...patch } }); }} />
      {!rules.length && (
        <div className="re-empty">
          <Icon name="bolt" size={28} />
          <strong>No rules yet</strong>
          <span>A rule is <em>when</em> something happens, <em>only if</em> something holds, <em>do</em> these steps.</span>
          <button type="button" className="re-btn primary" onClick={() => setShowNew(true)}><Icon name="plus" size={16} /> Create the first rule</button>
        </div>
      )}
      {WHEN_GROUPS.map(g => {
        const inGroup = visible.filter(r => whenMeta(r.when?.type).group === g.id)
          .sort((a, b) => (Number(a.when?.percent ?? a.when?.from ?? 0) - Number(b.when?.percent ?? b.when?.from ?? 0)));
        if (!inGroup.length) return null;
        return (
          <div key={g.id} className="re-group">
            <div className="re-group-head"><span>{g.label}</span><span className="re-count">{inGroup.length}</span></div>
            {inGroup.map(r => (
              <button key={r.id} type="button" className={`re-item ${selId === r.id ? 'sel' : ''} ${r.enabled === false ? 'off' : ''}`} onClick={() => setSelId(r.id)}>
                <span className="re-item-icon"><Icon name={whenMeta(r.when?.type).icon} size={16} /></span>
                <span className="re-item-main">
                  <span className="re-item-name">{r.name || 'Untitled rule'}</span>
                  <span className="re-item-sub">{summarizeWhen(r.when, people)} · {(r.do || []).length} step{(r.do || []).length === 1 ? '' : 's'}</span>
                </span>
                <span className={`re-dot ${r.enabled === false ? '' : 'on'}`} title={r.enabled === false ? 'Off' : 'On'} />
              </button>
            ))}
          </div>
        );
      })}
      {onLinkedChange && libraryRules.length > 0 && (
        <div className="re-group">
          <div className="re-group-head"><span>From the library</span><span className="re-count">{(linkedIds || []).length}/{libraryRules.length}</span></div>
          {[...new Set(libraryRules.map(r => r.set || ''))].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))).map(name => {
            const group = libraryRules.filter(r => (r.set || '') === name);
            const linked = linkedIds || [];
            const n = group.filter(r => linked.includes(r.id)).length;
            const others = linked.filter(id => !group.some(r => r.id === id));
            const open = !name || !!openSets[name];
            const row = (r) => {
              const on = linked.includes(r.id);
              return (
              <div key={r.id} className="re-lib">
                <span className="re-item-icon"><Icon name="library" size={16} /></span>
                <span className="re-item-main">
                  <span className="re-item-name">{r.name || 'Untitled rule'}</span>
                  <span className="re-item-sub">{summarizeWhen(r.when, people)}{on ? ' · used here (live)' : ''}</span>
                </span>
                <button type="button" className="re-btn sm" title="Copy into this card (edit it here, independent of the library)"
                  onClick={() => { const c = { ...cloneWithNewIds(r), id: uid('rule'), name: r.name || 'Rule' }; delete c.set; onChange([...rules, c]); setSelId(c.id); }}>Copy</button>
                <Switch on={on} label={on ? 'Used in this card' : 'Not used'} onChange={(v) => onLinkedChange(v ? [...linked, r.id] : linked.filter(x => x !== r.id))} />
              </div>
              );
            };
            return (
              <div key={name || '(none)'} className="re-set">
                {name && (
                  <div className="re-lib re-set-head">
                    <button type="button" className="re-set-open" aria-expanded={open} onClick={() => setOpenSets(o => ({ ...o, [name]: !o[name] }))}>
                      <span className="re-set-arrow" aria-hidden="true">{open ? '▾' : '▸'}</span>
                      <span className="re-item-main">
                        <span className="re-item-name">{name}</span>
                        <span className="re-item-sub">{n ? `${n} of ${group.length} rules used here (live)` : `${group.length} rules`}</span>
                      </span>
                    </button>
                    <Switch on={n > 0} label={n ? 'Turn the whole set off' : 'Use the whole set'} onChange={(v) => onLinkedChange(v ? [...others, ...group.map(r => r.id)] : others)} />
                  </div>
                )}
                {open && group.map(row)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const detail = sel ? (
    <RuleDetail key={sel.id} sets={sets ? setNames : null} rule={sel} phone={phone} people={people} greetings={greetings} ctx={fullCtx}
      onChange={(next) => setRule(sel.id, next)} onBack={() => setSelId(null)} onDelete={() => delRule(sel.id)} onDuplicate={() => dupRule(sel.id)}
      onSendToLibrary={onSendToLibrary ? () => onSendToLibrary({ ...cloneWithNewIds(sel), id: uid('rule'), name: sel.name || 'Rule' }) : null} />
  ) : (
    <div className="re-placeholder">
      <Icon name="timeline" size={34} />
      <strong>{title}</strong>
      <span>Pick a rule on the left, or create one. Rules decide <em>when</em> things happen in the story — capacity points, what's said, buttons, the session start — and <em>what</em> happens.</span>
    </div>
  );

  return (
    <div className={`re-root ${phone ? 'phone' : ''}`}>
      {phone ? (sel ? detail : list) : (<>{list}<div className="re-main">{detail}</div></>)}
      {showNew && <NewRuleSheet onPick={addRule} onClose={() => setShowNew(false)} />}
    </div>
  );
}

// ============================================================================
// Timeline: capacity rules per person, draggable
// ============================================================================
function Timeline({ rules, people, selId, onSelect, onMove }) {
  const cap = rules.filter(r => r.when?.type === 'capacity_reaches' || r.when?.type === 'capacity_within');
  const [drag, setDrag] = useState(null);
  useEffect(() => {
    if (!drag) return undefined;
    const mv = (e) => {
      const d = Math.round(((e.clientX - drag.x0) / drag.w) * TL_MAX);
      const clamp = (v) => Math.max(0, Math.min(TL_MAX, v));
      if (drag.kind === 'at') setDrag({ ...drag, percent: clamp(drag.o.percent + d), moved: true });
      else { const len = drag.o.to - drag.o.from; const from = clamp(Math.min(drag.o.from + d, TL_MAX - len)); setDrag({ ...drag, from, to: from + len, moved: true }); }
    };
    const up = () => {
      if (drag.moved) onMove(drag.id, drag.kind === 'at' ? { percent: drag.percent } : { from: drag.from, to: drag.to });
      setDrag(null);
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
  });
  if (!cap.length) return null;
  const lanes = people.filter(p => cap.some(r => r.when.who === p.key || r.when.who === 'any'));
  const start = (e, r, kind) => {
    e.stopPropagation(); onSelect(r.id);
    const track = e.currentTarget.closest('.re-tl-track');
    setDrag({ id: r.id, kind, x0: e.clientX, w: track?.getBoundingClientRect().width || 1, o: { percent: Number(r.when.percent) || 0, from: Number(r.when.from) || 0, to: Number(r.when.to ?? 100) }, percent: Number(r.when.percent) || 0, from: Number(r.when.from) || 0, to: Number(r.when.to ?? 100), moved: false });
  };
  const pos = (r, k) => (drag?.id === r.id ? drag[k] : Number(r.when[k] ?? (k === 'to' ? 100 : 0)));
  return (
    <div className="re-tl">
      <div className="re-tl-scale">{[0, 25, 50, 75, 100].map(p => <span key={p} style={{ left: `${(p / TL_MAX) * 100}%` }}>{p}</span>)}</div>
      {lanes.map(p => (
        <div key={p.key} className="re-tl-lane">
          <span className="re-tl-name" title={p.name}>{p.name}</span>
          <div className="re-tl-track">
            {cap.filter(r => r.when.who === p.key || r.when.who === 'any').map(r => (r.when.type === 'capacity_within' ? (
              <div key={r.id} className={`re-tl-bar ${selId === r.id ? 'sel' : ''}`} title={`${r.name}: ${pos(r, 'from')}–${pos(r, 'to')}%`}
                style={{ left: `${(pos(r, 'from') / TL_MAX) * 100}%`, width: `${Math.max(1, ((pos(r, 'to') - pos(r, 'from')) / TL_MAX) * 100)}%` }}
                onPointerDown={(e) => start(e, r, 'range')} />
            ) : (
              <div key={r.id} className={`re-tl-pin ${selId === r.id ? 'sel' : ''}`} title={`${r.name}: ${pos(r, 'percent')}%`}
                style={{ left: `${(pos(r, 'percent') / TL_MAX) * 100}%` }} onPointerDown={(e) => start(e, r, 'at')}>
                {drag?.id === r.id && drag.moved && <span className="re-tl-tip">{pos(r, 'percent')}%</span>}
              </div>
            )))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ============================================================================
// New rule: pick what it reacts to
// ============================================================================
function NewRuleSheet({ onPick, onClose }) {
  return (
    <Sheet title="New rule — when should it happen?" onClose={onClose}>
      {WHEN_GROUPS.map(g => {
        const types = WHEN_TYPES.filter(w => w.group === g.id);
        return (
          <div key={g.id} className="re-pick-group">
            <div className="re-pick-head">{g.label}</div>
            <div className="re-pick-grid">
              {types.map(w => (
                <button key={w.type} type="button" className="re-pick" onClick={() => onPick(w.type)}>
                  <span className="re-pick-icon"><Icon name={w.icon} size={18} /></span>
                  <span><strong>{w.label}</strong><small>{w.hint}</small></span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </Sheet>
  );
}

// ============================================================================
// One rule
// ============================================================================
function RuleDetail({ rule, sets = null, phone, people, greetings, ctx, onChange, onBack, onDelete, onDuplicate, onSendToLibrary }) {
  const set = (patch) => onChange({ ...rule, ...patch });
  const setWhen = (patch) => set({ when: { ...rule.when, ...patch } });
  const setIf = (patch) => set({ onlyIf: { ...(rule.onlyIf || {}), ...patch } });
  const o = rule.onlyIf || {};
  const w = rule.when || {};
  const repeatDefault = w.type === 'button' || w.type === 'called' || w.type === 'capacity_within' ? 'always' : 'once';
  return (
    <div className="re-detail">
      <div className="re-detail-head">
        {phone && <button type="button" className="re-icon" onClick={onBack} aria-label="Back to rules"><Icon name="back" size={20} /></button>}
        <input className="re-title" value={rule.name || ''} placeholder="Name this rule" onChange={(e) => set({ name: e.target.value })} aria-label="Rule name" />
        <Switch on={rule.enabled !== false} onChange={(v) => set({ enabled: v })} label={rule.enabled === false ? 'Off' : 'On'} />
        <button type="button" className="re-icon" onClick={onDuplicate} title="Duplicate" aria-label="Duplicate rule"><Icon name="copy" size={18} /></button>
        {onSendToLibrary && <button type="button" className="re-icon" onClick={onSendToLibrary} title="Send a copy to the Rule Library (then any card can use it)" aria-label="Send to library"><Icon name="library" size={18} /></button>}
        <button type="button" className="re-icon danger" onClick={onDelete} title="Delete" aria-label="Delete rule"><Icon name="trash" size={18} /></button>
      </div>

      {sets && (
        <div className="rf-grid">
          <Field label="Set (optional)" hint="Rules with the same set name are switched on together in a card" wide>
            <input className="rf-input" list="re-set-names" value={rule.set || ''} placeholder="e.g. Dungeon" onChange={(e) => set({ set: e.target.value })} onBlur={(e) => set({ set: e.target.value.trim() })} />
            <datalist id="re-set-names">{sets.map(n => <option key={n} value={n} />)}</datalist>
          </Field>
        </div>
      )}

      <section className="re-card">
        <header><span className="re-badge when">When</span><span className="re-card-sum">{summarizeWhen(w, people)}</span></header>
        <div className="rf-grid">
          <Field label="Happens when" wide>
            <Sel value={w.type} onChange={(v) => set({ when: whenMeta(v).make(), ...(v === 'button' && !rule.button ? { button: { label: '', showWhen: '' } } : {}) })}
              options={WHEN_TYPES.map(t => ({ value: t.type, label: t.label }))} />
          </Field>
          {(w.type === 'capacity_reaches' || w.type === 'capacity_within') && <Field label="Whose capacity"><WhoSel value={w.who || 'player'} onChange={(v) => setWhen({ who: v })} people={people} any /></Field>}
          {w.type === 'capacity_reaches' && (<>
            <Field label="Reaches"><Num value={w.percent} onChange={(v) => setWhen({ percent: v })} min={0} max={200} suffix="%" /></Field>
            <Field label="Or at" hint="Optional · each session picks one of the two at random"><Num value={w.percentAlt ?? ''} onChange={(v) => setWhen({ percentAlt: v })} min={0} max={200} suffix="%" /></Field>
            <Field label="Direction"><Seg small value={w.direction || 'up'} onChange={(v) => setWhen({ direction: v })} options={[{ value: 'up', label: 'Filling' }, { value: 'down', label: 'Emptying' }]} /></Field>
          </>)}
          {w.type === 'capacity_within' && (<>
            <Field label="From"><Num value={w.from} onChange={(v) => setWhen({ from: v })} min={0} max={200} suffix="%" /></Field>
            <Field label="To"><Num value={w.to} onChange={(v) => setWhen({ to: v })} min={0} max={200} suffix="%" /></Field>
            <p className="rf-hint rf-wide">“Direct the story” steps here steer <strong>every reply</strong> while capacity is in range. Other steps run once each time the range is entered.</p>
          </>)}
          {(w.type === 'player_says' || w.type === 'character_says') && <Field label="Keywords" hint="Comma-separated · variables work" wide><Txt value={w.keywords} onChange={(v) => setWhen({ keywords: v })} placeholder="please, stop, more" /></Field>}
          {w.type === 'player_says' && <Check checked={w.wholeWords !== false} onChange={(v) => setWhen({ wholeWords: v })} label="Whole words only" />}
          {w.type === 'every_n_replies' && (<>
            <Field label="Every"><Num value={w.n} onChange={(v) => setWhen({ n: v })} min={1} suffix="replies" /></Field>
            <Field label="Starting after"><Num value={w.offset} onChange={(v) => setWhen({ offset: v })} min={0} suffix="replies" /></Field>
          </>)}
          {w.type === 'condition_true' && <Field label="Condition" hint="e.g. CharVar:defiance >= 3 · Pain = &quot;severe&quot;" wide><Txt value={w.condition} onChange={(v) => setWhen({ condition: v })} mono /></Field>}
          {w.type === 'item_used' && (<>
            <Field label="Item"><Sel value={w.item} onChange={(v) => setWhen({ item: v })} placeholder="Any item" options={(ctx.items || []).map(i => ({ value: i.id, label: i.name }))} /></Field>
            <Field label="When it's"><Seg small value={w.state || 'on'} onChange={(v) => setWhen({ state: v })} options={[{ value: 'on', label: 'Put on' }, { value: 'off', label: 'Taken off' }]} /></Field>
          </>)}
          {w.type === 'each_reply' && <p className="rf-hint rf-wide">Set the chance under <strong>Only if</strong> (e.g. 10% = roughly one reply in ten).</p>}
        </div>
        {w.type === 'button' && (
          <div className="rf-grid re-sub">
            <Field label="Button label" hint="Variables work"><Txt value={rule.button?.label} onChange={(v) => set({ button: { ...(rule.button || {}), label: v } })} placeholder={rule.name || 'Squeeze'} /></Field>
            <Field label="Show only when (optional)" hint="Blank = always shown"><Txt mono value={rule.button?.showWhen} onChange={(v) => set({ button: { ...(rule.button || {}), showWhen: v } })} placeholder="Capacity < 90" /></Field>
          </div>
        )}
      </section>

      <section className="re-card">
        <header><span className="re-badge if">Only if</span><span className="re-card-sum">{summarizeOnlyIf(o, w)}</span></header>
        <div className="rf-grid">
          <Field label="How often" wide>
            <Seg value={o.repeat || repeatDefault} onChange={(v) => setIf({ repeat: v })}
              options={[{ value: 'once', label: 'Once per session' }, { value: 'times', label: 'A few times' }, { value: 'always', label: 'Every time' }]} />
          </Field>
          {o.repeat === 'times' && <Field label="Times"><Num value={o.times ?? 2} onChange={(v) => setIf({ times: v })} min={1} max={99} /></Field>}
          {w.type !== 'button' && w.type !== 'called' && <Field label="Chance"><Num value={o.chance ?? 100} onChange={(v) => setIf({ chance: v })} min={0} max={100} suffix="%" /></Field>}
          {(o.repeat || repeatDefault) !== 'once' && w.type !== 'capacity_within' && <Field label="Cooldown"><Num value={o.cooldown || ''} onChange={(v) => setIf({ cooldown: v })} min={0} suffix="replies" placeholder="0" /></Field>}
          <Field label="Condition (optional)" hint="e.g. Capacity >= 50 · CharVar:mood = &quot;angry&quot; · CharRestraint:Mia" wide>
            <Txt mono value={o.condition} onChange={(v) => setIf({ condition: v })} placeholder="Leave blank for always" />
          </Field>
          {greetings.length > 1 && (
            <div className="rf-wide">
              <span className="rf-label">Only for these greetings <span className="rf-hint-inline">(none ticked = all)</span></span>
              <div className="re-chips">
                {greetings.map((g, i) => {
                  const on = (o.greetings || []).includes(g.id);
                  return <button key={g.id} type="button" className={`re-chip ${on ? 'on' : ''}`} onClick={() => setIf({ greetings: on ? o.greetings.filter(x => x !== g.id) : [...(o.greetings || []), g.id] })}>Greeting {i + 1}{g.label ? ` · ${g.label}` : ''}</button>;
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="re-card do">
        <header><span className="re-badge do">Do</span><span className="re-card-sum">{(rule.do || []).length ? `${(rule.do || []).length} step${(rule.do || []).length === 1 ? '' : 's'}` : 'Nothing yet'}</span></header>
        <StepList steps={rule.do || []} onChange={(steps) => set({ do: steps })} ctx={ctx} phone={phone} depth={0} />
      </section>
    </div>
  );
}

// ============================================================================
// Steps
// ============================================================================
function StepList({ steps, onChange, ctx, phone, depth, emptyText }) {
  const [picker, setPicker] = useState(null); // insert index
  const [openId, setOpenId] = useState(null);
  const insert = (i, type) => {
    const s = newStep(type);
    const next = [...steps]; next.splice(i, 0, s);
    onChange(next); setPicker(null); setOpenId(s.id);
  };
  const upd = (i, s) => onChange(steps.map((x, j) => (j === i ? s : x)));
  const del = (i) => onChange(steps.filter((_, j) => j !== i));
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= steps.length) return; const n = [...steps]; [n[i], n[j]] = [n[j], n[i]]; onChange(n); };
  const dup = (i) => { const n = [...steps]; n.splice(i + 1, 0, cloneWithNewIds(steps[i])); onChange(n); };
  return (
    <div className={`re-steps depth-${Math.min(depth, 3)}`}>
      {!steps.length && <div className="re-steps-empty">{emptyText || 'No steps yet.'}</div>}
      {steps.map((s, i) => (
        <React.Fragment key={s.id || i}>
          {i > 0 && !phone && <InsertLine onClick={() => setPicker(i)} />}
          <StepCard step={s} index={i} count={steps.length} ctx={ctx} phone={phone} depth={depth}
            open={openId === s.id} onToggle={() => setOpenId(openId === s.id ? null : s.id)}
            onChange={(v) => upd(i, v)} onDelete={() => del(i)} onMove={(d) => move(i, d)} onDuplicate={() => dup(i)} />
        </React.Fragment>
      ))}
      <button type="button" className="re-add-step" onClick={() => setPicker(steps.length)}><Icon name="plus" size={16} /> Add step</button>
      {picker !== null && <StepPicker onPick={(t) => insert(picker, t)} onClose={() => setPicker(null)} />}
    </div>
  );
}

function InsertLine({ onClick }) {
  return <button type="button" className="re-insert" onClick={onClick} aria-label="Insert a step here"><span><Icon name="plus" size={12} /></span></button>;
}

function StepCard({ step: s, index, count, ctx, phone, depth, open, onToggle, onChange, onDelete, onMove, onDuplicate }) {
  const m = stepMeta(s.type);
  const color = groupColor(m.group);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef(null);
  useEffect(() => {
    if (!menu) return undefined;
    const off = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenu(false); };
    document.addEventListener('pointerdown', off);
    return () => document.removeEventListener('pointerdown', off);
  }, [menu]);
  const form = <StepForm step={s} onChange={onChange} ctx={ctx} />;
  return (
    <div className={`re-step ${open ? 'open' : ''} ${s.disabled ? 'muted' : ''}`} style={{ '--sc': color }}>
      <div className="re-step-head" role="button" tabIndex={0} onClick={onToggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } }}>
        <span className="re-step-icon"><Icon name={m.icon} size={16} /></span>
        <span className="re-step-main">
          <span className="re-step-title">{m.label}</span>
          <span className="re-step-sum">{summarizeStep(s, ctx.people, ctx.rules)}</span>
        </span>
        <span className="re-step-tools" ref={menuRef} onClick={(e) => e.stopPropagation()}>
          <button type="button" className="re-icon sm" onClick={() => setMenu(!menu)} aria-label="Step options"><Icon name="more" size={18} /></button>
          {menu && (
            <div className="re-menu" role="menu">
              <button type="button" disabled={index === 0} onClick={() => { onMove(-1); setMenu(false); }}><Icon name="up" size={16} /> Move up</button>
              <button type="button" disabled={index === count - 1} onClick={() => { onMove(1); setMenu(false); }}><Icon name="down" size={16} /> Move down</button>
              <button type="button" onClick={() => { onDuplicate(); setMenu(false); }}><Icon name="copy" size={16} /> Duplicate</button>
              <button type="button" onClick={() => { onChange({ ...s, disabled: !s.disabled }); setMenu(false); }}><Icon name="toggle" size={16} /> {s.disabled ? 'Enable' : 'Disable'}</button>
              <button type="button" className="danger" onClick={() => { onDelete(); setMenu(false); }}><Icon name="trash" size={16} /> Delete</button>
            </div>
          )}
        </span>
      </div>
      {open && !phone && <div className="re-step-body">{form}</div>}
      {open && phone && <Sheet title={m.label} onClose={onToggle} done>{form}</Sheet>}
      <Branches step={s} onChange={onChange} ctx={ctx} phone={phone} depth={depth} />
    </div>
  );
}

// Nested paths of a block step (ask answers, if/else, random paths, repeat body)
function Branches({ step: s, onChange, ctx, phone, depth }) {
  const sub = (steps, set, empty) => <StepList steps={steps || []} onChange={set} ctx={ctx} phone={phone} depth={depth + 1} emptyText={empty} />;
  if (s.type === 'ask') {
    const mode = s.mode || 'options';
    if (mode === 'options' || mode === 'multi') {
      const opts = s.options || [];
      const setOpt = (i, patch) => onChange({ ...s, options: opts.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
      return (
        <div className="re-branches">
          {opts.map((o, i) => (
            <div key={o.id || i} className="re-branch">
              <div className="re-branch-head">
                <span className="re-branch-tag">Option {i + 1}</span>
                <input className="re-branch-input" value={o.label || ''} placeholder="Button text" onChange={(e) => setOpt(i, { label: e.target.value })} />
                {opts.length > 1 && <button type="button" className="re-icon sm" onClick={() => onChange({ ...s, options: opts.filter((_, j) => j !== i) })} aria-label="Remove option"><Icon name="close" size={14} /></button>}
              </div>
              {mode === 'options' && <input className="re-branch-input wide" value={o.text || ''} placeholder="Direction if picked (optional) — what happens in the story" onChange={(e) => setOpt(i, { text: e.target.value })} />}
              {sub(o.do, (v) => setOpt(i, { do: v }), 'Nothing else happens.')}
            </div>
          ))}
          {opts.length < 6 && <button type="button" className="re-link" onClick={() => onChange({ ...s, options: [...opts, freshOption()] })}>+ Add option</button>}
          {!s.mandatory && mode === 'options' && (s.decider || 'player') === 'player' && (
            <div className="re-branch muted"><div className="re-branch-head"><span className="re-branch-tag">If dismissed</span></div>
              {sub(s.dismissed, (v) => onChange({ ...s, dismissed: v }), 'Ends the rule.')}</div>
          )}
        </div>
      );
    }
    if (mode === 'words') return (
      <div className="re-branches">
        <div className="re-branch"><div className="re-branch-head"><span className="re-branch-tag">When said</span></div>{sub(s.answered, (v) => onChange({ ...s, answered: v }), 'Continue below.')}</div>
        {!s.mandatory && <div className="re-branch muted"><div className="re-branch-head"><span className="re-branch-tag">If dismissed</span></div>{sub(s.dismissed, (v) => onChange({ ...s, dismissed: v }), 'Ends the rule.')}</div>}
      </div>
    );
    if (mode === 'game') return (
      <div className="re-branches">
        <div className="re-branch"><div className="re-branch-head"><span className="re-branch-tag">Won / completed</span></div>{sub(s.completed, (v) => onChange({ ...s, completed: v }))}</div>
        <div className="re-branch"><div className="re-branch-head"><span className="re-branch-tag">Lost / failed</span></div>{sub(s.failed, (v) => onChange({ ...s, failed: v }))}</div>
      </div>
    );
    return (
      <div className="re-branches">
        <div className="re-branch"><div className="re-branch-head"><span className="re-branch-tag">{mode === 'ai_options' ? 'When picked' : 'Then'}</span></div>{sub(s.then, (v) => onChange({ ...s, then: v }), 'Continue below.')}</div>
      </div>
    );
  }
  if (s.type === 'if') {
    const br = s.branches || [];
    const setBr = (i, patch) => onChange({ ...s, branches: br.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
    return (
      <div className="re-branches">
        {br.map((b, i) => (
          <div key={b.id || i} className="re-branch">
            <div className="re-branch-head">
              <span className="re-branch-tag">{i === 0 ? 'If' : 'Else if'}</span>
              <input className="re-branch-input mono" value={b.when || ''} placeholder="Capacity >= 50" onChange={(e) => setBr(i, { when: e.target.value })} />
              {br.length > 1 && <button type="button" className="re-icon sm" onClick={() => onChange({ ...s, branches: br.filter((_, j) => j !== i) })} aria-label="Remove condition"><Icon name="close" size={14} /></button>}
            </div>
            {sub(b.do, (v) => setBr(i, { do: v }))}
          </div>
        ))}
        <button type="button" className="re-link" onClick={() => onChange({ ...s, branches: [...br, { id: uid('b'), when: '', do: [] }] })}>+ Else if</button>
        <div className="re-branch muted"><div className="re-branch-head"><span className="re-branch-tag">Else</span></div>{sub(s.else, (v) => onChange({ ...s, else: v }), 'Nothing.')}</div>
      </div>
    );
  }
  if (s.type === 'random') {
    if (s.mode === 'chance') return <div className="re-branches"><div className="re-branch"><div className="re-branch-head"><span className="re-branch-tag">{s.chance || 0}% of the time</span></div>{sub(s.do, (v) => onChange({ ...s, do: v }))}</div></div>;
    const opts = s.options || [];
    const setOpt = (i, patch) => onChange({ ...s, options: opts.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
    return (
      <div className="re-branches">
        {opts.map((o, i) => (
          <div key={o.id || i} className="re-branch">
            <div className="re-branch-head">
              <span className="re-branch-tag">Path {i + 1}</span>
              <span className="re-weight">weight <input type="number" min="0" value={o.weight ?? 1} onChange={(e) => setOpt(i, { weight: Number(e.target.value) })} /></span>
              {opts.length > 1 && <button type="button" className="re-icon sm" onClick={() => onChange({ ...s, options: opts.filter((_, j) => j !== i) })} aria-label="Remove path"><Icon name="close" size={14} /></button>}
            </div>
            {sub(o.do, (v) => setOpt(i, { do: v }))}
          </div>
        ))}
        <button type="button" className="re-link" onClick={() => onChange({ ...s, options: [...opts, { id: uid('b'), weight: 1, do: [] }] })}>+ Add path</button>
      </div>
    );
  }
  if (s.type === 'repeat') return <div className="re-branches"><div className="re-branch"><div className="re-branch-head"><span className="re-branch-tag">Each round</span></div>{sub(s.do, (v) => onChange({ ...s, do: v }))}</div></div>;
  return null;
}

// ============================================================================
// Action picker
// ============================================================================
function StepPicker({ onPick, onClose }) {
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const inputRef = useRef(null);
  useEffect(() => { const t = setTimeout(() => inputRef.current?.focus(), 60); return () => clearTimeout(t); }, []);
  return (
    <Sheet title="Add a step" onClose={onClose}>
      <div className="re-search big">
        <Icon name="search" size={18} />
        <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search — pump, ask, wait, message…" aria-label="Search steps" />
      </div>
      {STEP_GROUPS.map(g => {
        const items = STEP_TYPES.filter(t => t.group === g.id && (!term || `${t.label} ${t.hint}`.toLowerCase().includes(term)));
        if (!items.length) return null;
        return (
          <div key={g.id} className="re-pick-group">
            <div className="re-pick-head" style={{ color: g.color }}>{g.label}</div>
            <div className="re-pick-grid">
              {items.map(t => (
                <button key={t.type} type="button" className="re-pick" style={{ '--sc': g.color }} onClick={() => onPick(t.type)}>
                  <span className="re-pick-icon"><Icon name={t.icon} size={18} /></span>
                  <span><strong>{t.label}</strong><small>{t.hint}</small></span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </Sheet>
  );
}

// ============================================================================
// Primitives
// ============================================================================
function Switch({ on, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`re-switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} title={label}>
      <span className="re-switch-knob" />
    </button>
  );
}

// Bottom sheet on phones, centered dialog on desktop.
function Sheet({ title, children, onClose, done }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  // Rendered at page level: inside the editor modal it was clipped by the chat's bottom bar on phones.
  return createPortal(
    <div className="re-sheet-wrap" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="re-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="re-sheet-grip" aria-hidden="true" />
        <div className="re-sheet-head">
          <strong>{title}</strong>
          <button type="button" className={done ? 're-btn primary sm' : 're-icon'} onClick={onClose} aria-label={done ? 'Done' : 'Close'}>
            {done ? 'Done' : <Icon name="close" size={20} />}
          </button>
        </div>
        <div className="re-sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
