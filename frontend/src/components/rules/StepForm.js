import React from 'react';
import { ASK_MODES, WAIT_UNTIL, MESSAGE_FROM, PUMP_STATES, SCENE_FIELDS, TRAITS, DESIRES, uid } from './ruleCatalog';
import { ATTITUDES, EMOTIONS } from '../../constants/stateValues';
import { PUMP_DEVICE_OPTIONS, PUMP_FLUID_OPTIONS } from '../../utils/pumpOptions';

// ---------------------------------------------------------------- shared field components
export function Field({ label, hint, wide, children }) {
  return (
    <label className={`rf-field ${wide ? 'wide' : ''}`}>
      {label && <span className="rf-label">{label}</span>}
      {children}
      {hint && <span className="rf-hint">{hint}</span>}
    </label>
  );
}
export function Seg({ value, options, onChange, small }) {
  return (
    <div className={`rf-seg ${small ? 'small' : ''}`} role="radiogroup">
      {options.map(o => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value}
          className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}
export function Txt({ value, onChange, placeholder, mono }) {
  return <input className={`rf-input ${mono ? 'mono' : ''}`} type="text" value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}
export function Num({ value, onChange, min, max, step = 1, suffix, placeholder }) {
  return (
    <span className="rf-num">
      <input className="rf-input" type="number" inputMode="decimal" min={min} max={max} step={step} value={value ?? ''} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
      {suffix && <span className="rf-suffix">{suffix}</span>}
    </span>
  );
}
export function Area({ value, onChange, placeholder, rows = 3 }) {
  return <textarea className="rf-input rf-area" rows={rows} value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}
export function Sel({ value, onChange, options, placeholder }) {
  return (
    <select className="rf-input" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
export function Check({ checked, onChange, label }) {
  return (
    <label className="rf-check">
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="rf-check-box" aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}
export function WhoSel({ value, onChange, people, any, all, random, noPlayer }) {
  const opts = [
    ...people.filter(p => !(noPlayer && p.key === 'player')).map(p => ({ value: p.key, label: p.name })),
    ...(any ? [{ value: 'any', label: 'Anyone' }] : []),
    ...(all ? [{ value: 'all', label: 'Everyone' }, { value: 'all_chars', label: 'Every character' }] : []),
    ...(random ? [{ value: 'random', label: 'Someone random' }] : []),
  ];
  return <Sel value={value} onChange={onChange} options={opts} />;
}
const VAR_HINT = 'Variables work: [Player], [Char], [CharVar:name], [Capacity]…';
const COND_HINT = 'e.g. Capacity >= 50 · CharVar:defiance > 2 · Pain = "severe" · CharEmotion:Mia = "scared"';

// ---------------------------------------------------------------- the per-step form
export default function StepForm({ step: s, onChange, ctx }) {
  const set = (patch) => onChange({ ...s, ...patch });
  const { people = [], rules = [], items = [], games = [], devices = [], skins = [] } = ctx || {};
  switch (s.type) {
    case 'direct':
      return (
        <div className="rf-grid">
          <Field label="Direction" hint={`What the next replies should do or show. ${VAR_HINT}`} wide>
            <Area value={s.text} onChange={(v) => set({ text: v })} placeholder="e.g. [Char] notices how tight [Player]'s belly is getting and teases about it." />
          </Field>
          <Field label="For"><Num value={s.replies} onChange={(v) => set({ replies: v })} min={1} max={50} suffix="replies" /></Field>
          <Field label="Then, to wrap it up (optional)" wide>
            <Area rows={2} value={s.ending} onChange={(v) => set({ ending: v })} placeholder="One reply that closes this direction off" />
          </Field>
        </div>
      );
    case 'message':
      return (
        <div className="rf-grid">
          <Field label="From" wide><Seg value={s.from || 'character'} options={MESSAGE_FROM} onChange={(v) => set({ from: v })} /></Field>
          {s.from === 'member' && <Field label="Member"><WhoSel value={s.member} onChange={(v) => set({ member: v })} people={people.filter(p => p.key !== 'player' && p.key !== 'base')} /></Field>}
          {s.from !== 'toast' && s.from !== 'narrator' && (
            <Field label="Written"><Seg value={s.mode || 'ai'} onChange={(v) => set({ mode: v })}
              options={[{ value: 'ai', label: 'By the AI, from this' }, { value: 'exact', label: 'Exactly as typed' }]} /></Field>
          )}
          <Field label={s.from === 'toast' ? 'Toast text' : s.mode === 'exact' ? 'Message' : 'What it should say or do'} hint={VAR_HINT} wide>
            <Area value={s.text} onChange={(v) => set({ text: v })} placeholder={s.mode === 'exact' ? '*[Char] smiles* "Ready?"' : '[Char] tells [Player] it is time to begin.'} />
          </Field>
        </div>
      );
    case 'run':
      return (
        <div className="rf-grid">
          <Field label="Rule" wide>
            <Sel value={s.rule} onChange={(v) => set({ rule: v })} placeholder="Pick a rule…"
              options={rules.map(r => ({ value: r.id, label: `${r.name || 'Untitled rule'}${r.library ? ' (library)' : ''}` }))} />
          </Field>
          <Check checked={s.stopOthers} onChange={(v) => set({ stopOthers: v })} label="Stop every other running rule first" />
        </div>
      );
    case 'ask': {
      const mode = s.mode || 'options';
      return (
        <div className="rf-grid">
          <Field label="Ask for" wide><Sel value={mode} onChange={(v) => set({ mode: v })} options={ASK_MODES} /></Field>
          <Field label="Question" hint={VAR_HINT} wide><Txt value={s.prompt} onChange={(v) => set({ prompt: v })} placeholder="What happens next?" /></Field>
          {mode === 'options' && (
            <Field label="Who decides" wide>
              <Seg value={s.decider || 'player'} onChange={(v) => set({ decider: v })}
                options={[{ value: 'player', label: 'Player' }, { value: 'character', label: 'Character (AI)' }, { value: 'random', label: 'Random' }]} />
            </Field>
          )}
          {mode === 'options' && s.decider === 'character' && <Field label="Which character"><WhoSel value={s.by || 'base'} onChange={(v) => set({ by: v })} people={people} noPlayer /></Field>}
          {mode === 'words' && <Field label="Words" hint="Comma-separated. Saying any of them answers." wide><Txt value={s.words} onChange={(v) => set({ words: v })} placeholder="please, mercy" /></Field>}
          {mode === 'input' && (
            <div className="rf-wide rf-rows">
              <span className="rf-label">Values</span>
              {(s.rows || []).map((r, i) => (
                <div key={i} className="rf-row">
                  <Txt value={r.label} onChange={(v) => set({ rows: s.rows.map((x, j) => (j === i ? { ...x, label: v } : x)) })} placeholder="Label" />
                  <Sel value={r.type || 'num'} onChange={(v) => set({ rows: s.rows.map((x, j) => (j === i ? { ...x, type: v } : x)) })} options={[{ value: 'num', label: 'Number' }, { value: 'text', label: 'Text' }]} />
                  <Txt value={r.variable} onChange={(v) => set({ rows: s.rows.map((x, j) => (j === i ? { ...x, variable: v } : x)) })} placeholder="Save as variable" mono />
                  <button type="button" className="rf-icon-btn" onClick={() => set({ rows: s.rows.filter((_, j) => j !== i) })} aria-label="Remove">×</button>
                </div>
              ))}
              <button type="button" className="rf-link" onClick={() => set({ rows: [...(s.rows || []), { label: '', type: 'num', variable: '' }] })}>+ Add value</button>
              <span className="rf-hint">Use them as [PlayerInput:1], [PlayerInput:2]… or the variable name.</span>
            </div>
          )}
          {mode === 'person' && <Field label="Choose from"><Seg value={s.include || 'chars'} onChange={(v) => set({ include: v })} options={[{ value: 'chars', label: 'Characters' }, { value: 'all', label: 'Everyone' }]} /></Field>}
          {mode === 'game' && <Field label="Game" wide><Sel value={s.gameId} onChange={(v) => set({ gameId: v })} placeholder="Pick a game…" options={games.map(g => ({ value: g.id, label: g.name }))} /></Field>}
          {mode === 'ai_options' && <Field label="How many"><Num value={s.count ?? 3} onChange={(v) => set({ count: v })} min={2} max={4} suffix="options" /></Field>}
          {mode === 'multi' && <Field label="Pick at most"><Num value={s.max} onChange={(v) => set({ max: v })} min={1} max={10} placeholder="all" /></Field>}
          {(mode === 'options' && (s.decider || 'player') === 'player') || mode !== 'options' ? (
            <div className="rf-wide rf-checks">
              <Check checked={s.mandatory} onChange={(v) => set({ mandatory: v })} label="Mandatory — no dismiss (the story waits for an answer)" />
              {mode === 'options' && <Check checked={s.allowRandom} onChange={(v) => set({ allowRandom: v })} label="Show a “Random” button" />}
            </div>
          ) : null}
          {mode === 'options' && <Field label="Option directions last"><Num value={s.replies ?? 2} onChange={(v) => set({ replies: v })} min={1} max={20} suffix="replies" /></Field>}
        </div>
      );
    }
    case 'wait': {
      const u = s.until || 'replies';
      return (
        <div className="rf-grid">
          <Field label="Wait for" wide><Seg value={u} options={WAIT_UNTIL} onChange={(v) => set({ until: v })} small /></Field>
          {(u === 'replies' || u === 'seconds') && <Field label="How long"><Num value={s.n} onChange={(v) => set({ n: v })} min={1} suffix={u} /></Field>}
          {u === 'capacity' && (<>
            <Field label="Whose"><WhoSel value={s.who || 'player'} onChange={(v) => set({ who: v })} people={people} any /></Field>
            <Field label="Reaches"><Num value={s.percent} onChange={(v) => set({ percent: v })} min={0} max={200} suffix="%" /></Field>
            <Field label="Direction"><Seg value={s.direction || 'up'} options={[{ value: 'up', label: 'Rising' }, { value: 'down', label: 'Falling' }]} onChange={(v) => set({ direction: v })} small /></Field>
          </>)}
          {u === 'words' && <Field label="Words" hint="Comma-separated" wide><Txt value={s.words} onChange={(v) => set({ words: v })} placeholder="ready, go" /></Field>}
          {u === 'condition' && <Field label="Condition" hint={COND_HINT} wide><Txt mono value={s.condition} onChange={(v) => set({ condition: v })} placeholder="CharVar:rounds >= 3" /></Field>}
          {u === 'next' && <p className="rf-hint rf-wide">The » button lights up; the rest of this rule continues when the player presses it.</p>}
        </div>
      );
    }
    case 'pump': {
      const st = s.state || 'on';
      return (
        <div className="rf-grid">
          <Field label="Whose pump"><WhoSel value={s.who || 'player'} onChange={(v) => set({ who: v })} people={people} all random /></Field>
          <Field label="Action" wide><Seg value={st} options={PUMP_STATES} onChange={(v) => set({ state: v })} small /></Field>
          {st === 'on' && (
            <Field label="Runs" wide><Seg value={s.forMode || 'open'} onChange={(v) => set({ forMode: v })} small
              options={[{ value: 'open', label: 'Until switched off' }, { value: 'seconds', label: 'For some seconds' }, { value: 'until', label: 'Until a %' }]} /></Field>
          )}
          {st === 'on' && s.forMode === 'seconds' && <Field label="Seconds"><Num value={s.seconds} onChange={(v) => set({ seconds: v })} min={1} suffix="s" /></Field>}
          {st === 'on' && s.forMode === 'until' && (<>
            <Field label="Until"><Num value={s.untilPercent} onChange={(v) => set({ untilPercent: v })} min={1} max={200} suffix="%" /></Field>
            <Check checked={s.waitForIt} onChange={(v) => set({ waitForIt: v })} label="Wait for it before the next step" />
          </>)}
          {(st === 'on' || st === 'off') && <Field label="Worked by (optional)"><Sel value={s.by} onChange={(v) => set({ by: v })} placeholder="— nobody in particular —" options={[...people.map(p => ({ value: p.key, label: p.name })), { value: 'story', label: 'A supporting character' }]} /></Field>}
          {st === 'manual' && (<>
            <Field label="Pump"><Seg value={s.device || 'bulb'} onChange={(v) => set({ device: v })} options={[{ value: 'bulb', label: 'Bulb (40cc)' }, { value: 'bike', label: 'Bike (200cc)' }]} small /></Field>
            <Field label="Count" hint="Variables allowed, e.g. [PlayerInput:1]"><Txt value={s.count ?? 1} onChange={(v) => set({ count: v })} /></Field>
          </>)}
          {st === 'release' && (<>
            <Field label="Button label"><Txt value={s.label} onChange={(v) => set({ label: v })} placeholder="Release" /></Field>
            <Field label="Hint (optional)" wide><Txt value={s.hint} onChange={(v) => set({ hint: v })} placeholder="Press when you can't take any more" /></Field>
          </>)}
        </div>
      );
    }
    case 'capacity':
      return (
        <div className="rf-grid">
          <Field label="Whose"><WhoSel value={s.who || 'player'} onChange={(v) => set({ who: v })} people={people} all random /></Field>
          <Field label="Change" wide><Seg value={s.op || 'inc'} onChange={(v) => set({ op: v })} small
            options={[{ value: 'inc', label: 'Raise' }, { value: 'dec', label: 'Lower' }, { value: 'set', label: 'Set to' }, { value: 'burst', label: 'Burst limit' }]} /></Field>
          <Field label="Amount" hint="Variables allowed"><Txt value={s.value} onChange={(v) => set({ value: v })} placeholder="10" /></Field>
        </div>
      );
    case 'scene': {
      const f = s.field || 'emotion';
      const valueCtl = f === 'emotion' ? <Sel value={s.value} onChange={(v) => set({ value: v })} options={EMOTIONS.map(e => ({ value: e.key, label: `${e.emoji ? `${e.emoji} ` : ''}${e.label || e.key}` }))} />
        : f === 'nozzle' ? <Seg value={s.value || 'in'} onChange={(v) => set({ value: v })} options={[{ value: 'in', label: 'Inserted' }, { value: 'out', label: 'Not inserted' }]} small />
        : f === 'pumpDevice' ? <Sel value={s.value} onChange={(v) => set({ value: v })} options={PUMP_DEVICE_OPTIONS.map(o => ({ value: o.value, label: o.label }))} />
        : f === 'pumpFluid' ? <Sel value={s.value} onChange={(v) => set({ value: v })} options={PUMP_FLUID_OPTIONS} />
        : f === 'attitude' ? <Sel value={s.value} onChange={(v) => set({ value: v })} options={ATTITUDES.map(x => ({ value: x, label: x }))} />
        : f === 'painTolerance' ? <Sel value={s.value} onChange={(v) => set({ value: v })} options={['very_low', 'low', 'normal', 'high', 'very_high'].map(x => ({ value: x, label: x.replace('_', ' ') }))} />
        : f === 'muted' ? <Seg value={s.value === 'off' ? 'off' : 'on'} onChange={(v) => set({ value: v })} options={[{ value: 'on', label: 'Muted' }, { value: 'off', label: 'Speaks' }]} small />
        : f === 'canInflate' || f === 'gauge' ? <Seg value={s.value === 'off' ? 'off' : 'on'} onChange={(v) => set({ value: v })} options={[{ value: 'on', label: f === 'gauge' ? 'Visible' : 'Yes' }, { value: 'off', label: f === 'gauge' ? 'Hidden' : 'No' }]} small />
        : f === 'pumpOperator' ? <Sel value={s.value} onChange={(v) => set({ value: v })} placeholder="— nobody —" options={[{ value: 'self', label: 'Themselves' }, ...people.map(p => ({ value: p.key === 'player' ? '[Player]' : p.name, label: p.name }))]} />
        : <Txt value={s.value} onChange={(v) => set({ value: v })} placeholder={f === 'outfit' ? 'nude · a hospital gown' : f === 'restraint' ? 'blank = free · wrists cuffed' : f === 'pose' ? 'kneeling on the rug' : f === 'activity' ? 'filling in a form' : ''} />;
      return (
        <div className="rf-grid">
          {f !== 'gauge' && <Field label="Whose"><WhoSel value={s.who || 'player'} onChange={(v) => set({ who: v })} people={people} all /></Field>}
          <Field label="What"><Sel value={f} onChange={(v) => set({ field: v, value: '' })} options={SCENE_FIELDS} /></Field>
          <Field label="Becomes" wide>{valueCtl}</Field>
        </div>
      );
    }
    case 'item':
      return (
        <div className="rf-grid">
          <Field label="Action"><Seg value={s.state || 'on'} onChange={(v) => set({ state: v })} options={[{ value: 'on', label: 'Put on' }, { value: 'off', label: 'Take off' }]} small /></Field>
          <Field label="Item" wide><Sel value={s.item} onChange={(v) => set({ item: v, itemName: items.find(i => i.id === v)?.name || '' })} placeholder={s.state === 'off' ? '— whatever they have on —' : 'Pick an item…'} options={items.map(i => ({ value: i.id, label: i.name }))} /></Field>
          <Field label={s.state === 'off' ? 'Taken off' : 'On whom'}><WhoSel value={s.who || 'player'} onChange={(v) => set({ who: v })} people={people} /></Field>
          {s.state !== 'off' && <Field label="By (optional)"><Sel value={s.by} onChange={(v) => set({ by: v })} placeholder="— anyone —" options={people.map(p => ({ value: p.key, label: p.name }))} /></Field>}
          {s.state !== 'off' && <Field label="Stays on for" hint="0 = until taken off"><Num value={s.replies} onChange={(v) => set({ replies: v })} min={0} max={50} placeholder="3" suffix="replies" /></Field>}
          {s.state !== 'off' && <Field label="If something is already on them" wide><Check checked={!!s.queue} onChange={(v) => set({ queue: v })} label="Wait until it comes off (otherwise this replaces it)" /></Field>}
        </div>
      );
    case 'character':
      return (
        <div className="rf-grid">
          <Field label="Whose"><WhoSel value={s.who || 'base'} onChange={(v) => set({ who: v })} people={people} all /></Field>
          <Field label="Change"><Seg value={s.what || 'trait'} onChange={(v) => set({ what: v })} options={[{ value: 'trait', label: 'Trait' }, { value: 'desire', label: 'Desire' }]} small /></Field>
          {s.what === 'desire' ? (<>
            <Field label="Desire"><Sel value={s.field || 'inflateDesire'} onChange={(v) => set({ field: v })} options={DESIRES} /></Field>
            <Field label="Becomes"><Txt value={s.value} onChange={(v) => set({ value: v })} placeholder="eager · reluctant · terrified" /></Field>
          </>) : (<>
            <Field label="Trait"><Sel value={s.trait || 'dominant'} onChange={(v) => set({ trait: v })} options={TRAITS.map(t => ({ value: t, label: t[0].toUpperCase() + t.slice(1) }))} /></Field>
            <Field label="How"><Seg value={s.mode || 'nudge'} onChange={(v) => set({ mode: v })} options={[{ value: 'nudge', label: 'Nudge by' }, { value: 'set', label: 'Set to' }]} small /></Field>
            <Field label="Value"><Num value={s.value} onChange={(v) => set({ value: v })} min={-100} max={100} suffix="%" /></Field>
          </>)}
        </div>
      );
    case 'device':
      return (
        <div className="rf-grid">
          <Field label="Device" wide><Sel value={s.device} onChange={(v) => set({ device: v })} placeholder="Pick a device…" options={devices.map(d => ({ value: d.value, label: d.label }))} /></Field>
          <Field label="Action" wide><Seg value={s.action || 'on'} onChange={(v) => set({ action: v })} small
            options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }, { value: 'cycle', label: 'Cycle' }, { value: 'stop_cycle', label: 'Stop cycle' }]} /></Field>
          {(s.action === 'on' || s.action === 'cycle' || !s.action) && <Field label={s.action === 'cycle' ? 'On for' : 'For (blank = until off)'}><Num value={s.seconds} onChange={(v) => set({ seconds: v })} min={1} suffix="s" /></Field>}
          {s.action === 'cycle' && (<>
            <Field label="Off for"><Num value={s.interval} onChange={(v) => set({ interval: v })} min={1} suffix="s" /></Field>
            <Field label="Cycles"><Num value={s.cycles} onChange={(v) => set({ cycles: v })} min={1} placeholder="∞" /></Field>
          </>)}
        </div>
      );
    case 'media':
      return (
        <div className="rf-grid">
          <Field label="Kind" wide><Seg value={s.kind || 'image'} onChange={(v) => set({ kind: v })} options={[{ value: 'image', label: 'Image' }, { value: 'video', label: 'Video' }, { value: 'audio', label: 'Audio' }]} small /></Field>
          <Field label="Media tag" hint="The tag from the Media tab"><Txt value={s.tag} onChange={(v) => set({ tag: v })} mono /></Field>
          {s.kind === 'video' && <Check checked={s.blocking} onChange={(v) => set({ blocking: v })} label="Pause the chat until it finishes" />}
        </div>
      );
    case 'variable':
      return (
        <div className="rf-grid">
          <Field label="Variable" hint="Use it anywhere as [CharVar:name]"><Txt mono value={s.name} onChange={(v) => set({ name: v.replace(/[^A-Za-z0-9_]/g, '') })} placeholder="defiance" /></Field>
          <Field label="Change" wide><Seg value={s.op || 'set'} onChange={(v) => set({ op: v })} small
            options={[{ value: 'set', label: 'Set to' }, { value: 'inc', label: 'Add' }, { value: 'dec', label: 'Subtract' }, { value: 'random', label: 'Random number' }]} /></Field>
          {s.op === 'random' ? (<>
            <Field label="From"><Num value={s.min ?? 1} onChange={(v) => set({ min: v })} /></Field>
            <Field label="To"><Num value={s.max ?? 6} onChange={(v) => set({ max: v })} /></Field>
          </>) : <Field label="Value" hint="Numbers, text, or variables / math"><Txt value={s.value} onChange={(v) => set({ value: v })} /></Field>}
        </div>
      );
    case 'toggle':
      return (
        <div className="rf-grid">
          <Field label="Turn" wide><Seg value={s.on ? 'on' : 'off'} onChange={(v) => set({ on: v === 'on' })} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} small /></Field>
          <Field label="What"><Sel value={s.target || 'rule'} onChange={(v) => set({ target: v, ref: '' })} options={[{ value: 'rule', label: 'A rule or button' }, { value: 'library', label: 'A library entry' }, { value: 'dictionary', label: 'A dictionary entry' }]} /></Field>
          {(s.target || 'rule') === 'rule'
            ? <Field label="Rule" wide><Sel value={s.ref} onChange={(v) => set({ ref: v })} placeholder="Pick a rule…" options={rules.map(r => ({ value: r.id, label: r.name || 'Untitled rule' }))} /></Field>
            : <Field label="Entry id" wide><Txt mono value={s.ref} onChange={(v) => set({ ref: v })} /></Field>}
        </div>
      );
    case 'setting':
      return (
        <div className="rf-grid">
          <Field label="Setting"><Sel value={s.setting || 'auto_reply'} onChange={(v) => set({ setting: v, value: v === 'skin' ? '' : 'on' })}
            options={[{ value: 'auto_reply', label: 'Auto reply' }, { value: 'device_control', label: 'AI device control' }, { value: 'skin', label: 'Display skin' }]} /></Field>
          {s.setting === 'skin'
            ? <Field label="Skin" wide><Sel value={s.value} onChange={(v) => set({ value: v })} options={skins.map(k => ({ value: k.id, label: k.name }))} /></Field>
            : <Field label="Becomes"><Seg value={s.value === 'off' ? 'off' : 'on'} onChange={(v) => set({ value: v })} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} small /></Field>}
        </div>
      );
    case 'random':
      return (
        <div className="rf-grid">
          <Field label="Kind" wide><Seg value={s.mode || 'one'} onChange={(v) => set({ mode: v })} options={[{ value: 'one', label: 'One of several' }, { value: 'chance', label: 'A chance' }]} small /></Field>
          {s.mode === 'chance' && <Field label="Chance"><Num value={s.chance} onChange={(v) => set({ chance: v })} min={0} max={100} suffix="%" /></Field>}
          {s.mode !== 'chance' && <p className="rf-hint rf-wide">Each path below has a weight — higher = more likely.</p>}
          {s.mode !== 'chance' && <Field label="Repeats" wide><Check checked={!!s.noRepeat} onChange={(v) => set({ noRepeat: v })} label="Don't repeat a path until all have been used" /></Field>}
        </div>
      );
    case 'repeat':
      return (
        <div className="rf-grid">
          <Field label="Repeat" wide><Seg value={s.mode || 'times'} onChange={(v) => set({ mode: v })} options={[{ value: 'times', label: 'A number of times' }, { value: 'while', label: 'While a condition holds' }]} small /></Field>
          {s.mode === 'while'
            ? <Field label="Condition" hint={COND_HINT} wide><Txt mono value={s.whileCond} onChange={(v) => set({ whileCond: v })} /></Field>
            : <Field label="Times"><Num value={s.times} onChange={(v) => set({ times: v })} min={1} max={100} /></Field>}
          <p className="rf-hint rf-wide">Put a Wait inside to space the repeats out. Capped at 100 rounds.</p>
        </div>
      );
    case 'if':
      return <p className="rf-hint">Write each condition on its path below. The first one that holds runs; otherwise “Else”.<br />{COND_HINT}</p>;
    case 'stop':
      return <p className="rf-hint">Nothing after this step runs.</p>;
    default:
      return null;
  }
}

export const freshOption = () => ({ id: uid('o'), label: '', text: '', do: [] });
