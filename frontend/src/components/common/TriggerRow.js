import React from 'react';
import { API_BASE } from '../../config';
import { TOAST_PRESETS } from '../../toastPresets';
import MemberTargetPicker from './MemberTargetPicker';
import { toUnified, whoOptions, DISPOSITION_FIELDS } from '../../utils/unifiedTriggers';
import { EMOTIONS } from '../../constants/stateValues';
import './TriggerRow.css';

const DESIRE_OPTIONS = [
  { value: 'terrified', label: 'Terrified' },
  { value: 'reluctant', label: 'Reluctant' },
  { value: 'nervous', label: 'Nervous' },
  { value: 'neutral', label: 'Neutral' },
  { value: 'curious', label: 'Curious' },
  { value: 'eager', label: 'Eager' },
  { value: 'obsessed', label: 'Obsessed' }
];

const POP_DESIRE_OPTIONS = [
  { value: 'terrified', label: 'Terrified' },
  { value: 'dreading', label: 'Dreading' },
  { value: 'anxious', label: 'Anxious' },
  { value: 'resigned', label: 'Resigned' },
  { value: 'indifferent', label: 'Indifferent' },
  { value: 'curious', label: 'Curious' },
  { value: 'willing', label: 'Willing' },
  { value: 'eager', label: 'Eager' }
];

const INFLATE_OTHERS_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'reluctant', label: 'Reluctant' },
  { value: 'indifferent', label: 'Indifferent' },
  { value: 'willing', label: 'Willing' },
  { value: 'eager', label: 'Eager' },
  { value: 'obsessed', label: 'Obsessed' },
  { value: 'sadistic', label: 'Sadistic' }
];

const POP_OTHERS_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'avoidant', label: 'Avoidant' },
  { value: 'careless', label: 'Careless' },
  { value: 'curious', label: 'Curious' },
  { value: 'willing', label: 'Willing' },
  { value: 'eager', label: 'Eager' },
  { value: 'sadistic', label: 'Sadistic' }
];

const ATTRIBUTE_KEYS = ['dominant', 'submissive', 'sadistic', 'psychopathic', 'sensual', 'sexual'];
const PERSONA_ATTRIBUTE_KEYS = ['dominant', 'submissive', 'sadistic', 'masochistic', 'sensual', 'sexual'];

const PUMP_MODES = [
  { value: 'on', label: 'ON' },
  { value: 'cycle', label: 'CYCLE' },
  { value: 'timed', label: 'TIMED' }
];

// Action categories for the picker (UI only — every action still saves as its original type).
export const ACTION_CATEGORIES = [
  { key: 'msg', label: '💬 Messages', types: ['impersonate', 'ai_message', 'ai_message_member', 'system_message', 'toast'] },
  { key: 'pump', label: '🎈 Pumps & devices', types: ['pump', 'pump_connected', 'custom_device', 'set_pump_mode', 'device_on', 'device_off', 'start_cycle', 'stop_cycle', 'manual_pump', 'char_pumps_follow_story', 'toggle_device_control'] },
  { key: 'cap', label: '📈 Capacity & limits', types: ['set_capacity', 'set_burst', 'toggle_pumpable', 'set_pre_req'] },
  { key: 'who', label: '🎭 Characters & scene', types: ['set_scene_state', 'set_disposition', 'attribute', 'set_gauge_visible'] },
  { key: 'story', label: '📖 Story & switches', types: ['release_button', 'story_pump', 'fire_event', 'story_device', 'set_beat_set', 'set_instructor_profile', 'set_skin', 'toggle_auto_reply', 'toggle_library_entry', 'toggle_dictionary', 'toggle_button'] },
  { key: 'var', label: '🔢 Variables', types: ['flow_var', 'random_number'] },
  { key: 'media', label: '🖼 Media', types: ['show_image', 'play_video', 'play_audio'] },
  { key: 'wait', label: '⏸ Wait & branch', types: ['delay', 'await_input', 'await_pump', 'capacity_inrange'] },
];
const CATEGORY_OF = Object.fromEntries(ACTION_CATEGORIES.flatMap(c => c.types.map(t => [t, c])));

// All available trigger types
function getTriggerTypes(isPumpable, isManualPump) {
  // People-actions are unified: one entry each, with the same Who / By pickers in the row. The old
  // player/char twin types stay listed as hidden so saved rows still have a label (they render
  // converted — see utils/unifiedTriggers.js).
  const types = [
    { value: 'impersonate', label: 'Player Message' },
    { value: 'ai_message', label: 'Char AI Message' },
    { value: 'ai_message_member', label: 'Group Member Message' },
    { value: 'system_message', label: 'System Message' },
    { value: 'toast', label: 'Toast (on-screen note)' },
    { value: 'flow_var', label: 'Set CharVar (variable)' },
    { value: 'pump', label: 'Pump on / off (anyone)' },
    { value: 'pump_connected', label: 'Pump connected (who can be inflated)' },
    { value: 'set_capacity', label: 'Capacity (set / raise / lower)' },
    { value: 'set_burst', label: 'Burst limit' },
    { value: 'set_disposition', label: 'Desire (inflate / pop / others)' },
    { value: 'attribute', label: 'Attribute (set / nudge)' },
    { value: 'story_device', label: '🧰 Story Item (put on / take off)' },
    { value: 'set_scene_state', label: 'Scene State (emotion/outfit/restraint/nozzle)' },
    { value: 'custom_device', label: 'Custom Device Control' },
    { value: 'set_response_context', label: 'Set Response Context (retired)', hidden: true },
    { value: 'set_gauge_visible', label: 'Readable Gauge in Scene (ON/OFF)' },
    { value: 'release_button', label: 'Release Button (pump runs until the player presses it)' },
    { value: 'story_pump', label: 'Story Pump (disable / enable in the story)' },
    { value: 'fire_event', label: '⚡ Fire Event' },
    { value: 'set_beat_set', label: 'Set Beat Set' },
    { value: 'set_pre_req', label: 'Inflation Pre-Req (Met/Unmet)' },
    { value: 'toggle_device_control', label: 'Toggle Char Device Control' },
    { value: 'set_pump_mode', label: 'Modify Pump Mode/Timer' },
    { value: 'toggle_auto_reply', label: 'Toggle Char Auto-Response' },
    { value: 'char_pumps_follow_story', label: 'Char Pumps Follow Story (ON/OFF)' },
    // Always listed — it's how a non-pumpable character (or group member) becomes an inflation target.
    { value: 'toggle_pumpable', label: 'Toggle Char Pumpable Status' },
    { value: 'set_skin', label: 'Set Display Skin' },
    { value: 'set_instructor_profile', label: 'Set Instructor Profile' },
    { value: 'toggle_library_entry', label: 'Toggle Library Entry' },
    { value: 'toggle_dictionary', label: 'Toggle Dictionary Item' },
    // Await gates — pause the sequence here; the triggers AFTER this one wait until satisfied.
    { value: 'await_input', label: '⏸ Await Input (wait for keyword)' },
    // Branch gate — runs the block after it (until the next Capacity In-Range gate) only if capacity is in range.
    { value: 'capacity_inrange', label: '◧ Capacity In-Range (branch by %)' },
  ];
  if (isManualPump) types.push({ value: 'await_pump', label: '⏸ Await Pump Amount (wait for N pumps)' });
  types.push(
    { value: 'send_player_message', label: 'Player Message', hidden: true }, // reached via the Player Message mode picker (Verbatim)
    { value: 'show_image', label: 'Show Image' },
    { value: 'play_video', label: 'Play Video' },
    { value: 'play_audio', label: 'Play Audio' },
    { value: 'random_number', label: 'Random Number → Variable' },
    { value: 'device_on', label: 'Device On/Off' },
    { value: 'device_off', label: 'Turn Device Off', hidden: true },
    { value: 'start_cycle', label: 'Device Cycle (start / stop)' },
    { value: 'stop_cycle', label: 'Stop Device Cycle', hidden: true },
    { value: 'pulse_pump', label: 'Pulse Pump (retired)', hidden: true },
    { value: 'manual_pump', label: 'Manual pump (bulb squeezes / bike strokes)' },
    { value: 'toggle_button', label: 'Toggle Button (enable/disable)' },
    { value: 'delay', label: 'Delay (seconds)' },
  );
  // Legacy twins (rendered converted; kept for labels only).
  for (const v of ['pump_on', 'pump_off', 'char_inflate_start', 'char_inflate_stop', 'set_player_capacity', 'set_char_capacity', 'char_capacity',
    'set_player_burst', 'set_char_burst', 'set_attribute', 'set_persona_attribute', 'nudge_attribute', 'nudge_persona_attribute',
    'player_pump_ready', 'char_pump_ready', 'groupmem_pump_ready', 'use_story_device', 'remove_story_device', 'set_range_set',
    'set_char_inflate_desire', 'set_char_pop_desire', 'set_char_desire_inflate_others', 'set_char_desire_pop_others',
    'set_persona_inflate_desire', 'set_persona_pop_desire', 'set_persona_inflate_others', 'set_persona_pop_others']) {
    types.push({ value: v, label: v.replace(/_/g, ' '), hidden: true });
  }
  return types;
}

/**
 * TriggerRow — reusable trigger item with type dropdown + dynamic inline params.
 *
 * Props:
 *   trigger: { type, id, ...params }
 *   onChange(updatedTrigger)
 *   onRemove()
 *   dragProps: { draggable, onDragStart, onDragOver, onDrop }
 *   isPumpable: boolean
 *   reminders: array — character reminders
 *   globalReminders: array — global reminders
 */
// Quick outfit picks (free text still allowed). "nude" is understood by the prompt builder.
export const OUTFIT_PRESETS = ['nude', 'underwear only', 'a towel', 'a hospital gown', 'a swimsuit'];
export const OutfitDatalist = () => (
  <datalist id="outfit-presets">{OUTFIT_PRESETS.map(o => <option key={o} value={o} />)}</datalist>
);

// Pump Setup device catalog (mirrors backend PUMP_DEVICES).
export const PUMP_DEVICE_OPTIONS = [
  { value: 'electric_fixed', label: 'Electric air pump — on/off', desc: 'Air. One switch, one constant rate.' },
  { value: 'electric', label: 'Electric air pump — speed dial', desc: 'Air. On/off switch plus a speed dial.' },
  { value: 'bulb', label: 'Hand bulb (air, 50cc/squeeze)', desc: 'Air. A rubber squeeze bulb — each squeeze is a small puff.' },
  { value: 'bike', label: 'Bike / floor pump (air, 200cc/stroke)', desc: 'Air. A T-handle floor pump — each stroke is a big gust.' },
  { value: 'helium_tank', label: 'Helium tank (gas, valve)', desc: 'Gas. A pressurised cylinder with a regulator valve; floaty, tight.' },
  { value: 'enema_bag', label: 'Enema bag (liquid, gravity)', desc: 'Liquid. A hanging bag with a roller clamp; pick the fluid.' },
  { value: 'fluid_pump', label: 'Electric fluid pump (liquid)', desc: 'Liquid. A motorised pump with START/STOP and speed; pick the fluid.' },
  { value: 'shower_hose', label: 'Shower hose (warm water, tap)', desc: 'Liquid. A shower hose on the tap; warm running water.' },
];
// Fluid for liquid pumps (enema bag / fluid pump). Mirrors backend PUMP_FLUIDS.
export const FLUID_PUMP_DEVICES = ['enema_bag', 'fluid_pump'];
export const PUMP_FLUID_OPTIONS = [
  { value: 'water', label: 'Water' },
  { value: 'saline', label: 'Saline' },
  { value: 'glycerin', label: 'Glycerin' },
  { value: 'chili_oil', label: 'Chili oil' },
  { value: 'milk', label: 'Milk' },
  { value: 'carbonated', label: 'Carbonated water' },
];
const deviceOpt = (o) => <option key={o.value} value={o.value} title={o.desc}>{o.label}</option>;

function TriggerRow({ trigger: rawTrigger, onChange, onRemove, hideRemove, dragProps, isPumpable, isManualPump, reminders = [], globalReminders = [], members = [], profiles = [], showFirePercent = false, firePercentMax = 100, onMoveUp, onMoveDown, onDuplicate }) {
  // Old player/char twin actions render (and save, once edited) as their unified action.
  const trigger = React.useMemo(() => toUnified(rawTrigger), [rawTrigger]);
  // Reusable "target character" picker for multichar attribute triggers
  const renderMemberTarget = (update) => members.length > 0 ? (
    <MemberTargetPicker members={members} value={trigger.targetMember || ''} onChange={(v) => update('targetMember', v)} />
  ) : null;

  // Prepend/Append Verbatim (all message actions): literal author text placed in the SAME chat
  // bubble before/after whatever the action generates (or posts verbatim). Variables resolve at
  // fire time, and the combined text is stored in chat history — so it's in context, not
  // display-only. Textareas wrap to their own full-width line (the row is flex-wrap).
  const renderVerbatimWraps = () => (
    <>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
        title="Prepend Verbatim — literal text at the START of the same bubble (variables resolve; goes in context)">
        <input type="checkbox" checked={!!trigger.prependVerbatim} onChange={(e) => update('prependVerbatim', e.target.checked)} />
        Prepend
      </label>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
        title="Append Verbatim — literal text at the END of the same bubble (variables resolve; goes in context)">
        <input type="checkbox" checked={!!trigger.appendVerbatim} onChange={(e) => update('appendVerbatim', e.target.checked)} />
        Append
      </label>
      {trigger.prependVerbatim && (
        <textarea value={trigger.prependText || ''} onChange={(e) => update('prependText', e.target.value)} rows={2}
          placeholder="Prepended verbatim text — appears BEFORE the message in the same bubble ([CharVar:x] etc. resolve)…"
          style={{ flexBasis: '100%', resize: 'vertical' }} />
      )}
      {trigger.appendVerbatim && (
        <textarea value={trigger.appendText || ''} onChange={(e) => update('appendText', e.target.value)} rows={2}
          placeholder="Appended verbatim text — appears AFTER the message in the same bubble ([CharVar:x] etc. resolve)…"
          style={{ flexBasis: '100%', resize: 'vertical' }} />
      )}
    </>
  );

  // Shared member-ref dropdown (Group Member Message / Char Capacity / Char Pump ON-OFF):
  // base char + (optionally pumpable-only) members when the card context provides them, plus the
  // dynamic refs — [SelectedChar] and a CharVar holding a member name — which work everywhere
  // (trees, blocks, character-agnostic Trigger Sets). Backend resolves all forms uniformly.
  const renderMemberRefPicker = ({ baseLabel, pumpableOnly = false, includeBase = false, title }) => {
    const tm = trigger.targetMember || '';
    const isCV = /^\[CharVar:/i.test(tm);
    const known = tm === '' || tm === '[SelectedChar]' || members.some(m => (m.id || m.name) === tm);
    const list = pumpableOnly ? members.filter((m, i) => i === 0 || m?.isPumpable) : members;
    return (
      <>
        <select value={isCV ? '__charvar__' : tm}
          onChange={(e) => update('targetMember', e.target.value === '__charvar__' ? '[CharVar:]' : e.target.value)}
          style={{ maxWidth: '150px', flexShrink: 0 }} title={title}>
          <option value="">{baseLabel}</option>
          {members.length > 1 && list.map((m, mi) => {
            // Base (members[0]) is normally the '' option above; includeBase lists it explicitly —
            // needed when '' means something ELSE (Group Member Message: '' = whole group).
            if (!includeBase && members.indexOf(m) === 0) return null;
            return <option key={m.id || mi} value={m.id || m.name}>{m.name || `Character ${mi + 1}`}</option>;
          })}
          <option value="[SelectedChar]">Selected member ([SelectedChar])</option>
          <option value="__charvar__">CharVar…</option>
          {!isCV && !known && <option value={tm}>(missing member: {tm})</option>}
        </select>
        {isCV && (
          <input type="text" value={tm.replace(/^\[CharVar:/i, '').replace(/\]$/, '')}
            onChange={(e) => update('targetMember', `[CharVar:${e.target.value.trim()}]`)}
            placeholder="variable name" style={{ width: '100px', flexShrink: 0 }}
            title="The member is resolved at fire time from this CharVar's value (a member name or id)" />
        )}
      </>
    );
  };
  const [typeSearch, setTypeSearch] = React.useState('');
  const [typeCat, setTypeCat] = React.useState(null); // picker step 1 = category, step 2 = its actions
  const [typeOpen, setTypeOpen] = React.useState(false);
  const typeRef = React.useRef(null);
  const [skinsList, setSkinsList] = React.useState(null);
  const update = (field, value) => onChange({ ...trigger, [field]: value });

  // THE who / by picker — the same list on every people-action. who = target, by = actor.
  const renderWho = (field, { multi = false, actor = false, pumpableOnly = false, only = null, title } = {}) => {
    const v = trigger[field] ?? (actor ? '' : 'player');
    const isCV = /^\[CharVar:/i.test(String(v));
    let opts = whoOptions(members, { multi, actor, pumpableOnly });
    if (only) opts = opts.filter(o => only.includes(o.value));
    const known = isCV || opts.some(o => o.value === v);
    return (
      <>
        <select className="who-select" value={isCV ? '__cv__' : v} title={title}
          onChange={(e) => update(field, e.target.value === '__cv__' ? '[CharVar:]' : e.target.value)}>
          {opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          {!only && <option value="__cv__">From a CharVar…</option>}
          {!known && <option value={v}>{v}</option>}
        </select>
        {isCV && (
          <input type="text" value={String(v).replace(/^\[CharVar:/i, '').replace(/\]$/, '')} style={{ width: '90px' }}
            onChange={(e) => update(field, `[CharVar:${e.target.value.trim()}]`)} placeholder="variable" title="Resolved at fire time (a member name or id)" />
        )}
      </>
    );
  };
  const [deviceLib, setDeviceLib] = React.useState(null);
  React.useEffect(() => {
    if (trigger.type === 'story_device' && !deviceLib) {
      fetch(`${API_BASE}/api/story-devices`).then(r => r.json()).then(d => setDeviceLib(d?.devices || [])).catch(() => setDeviceLib([]));
    }
  }, [trigger.type, deviceLib]);

  // Nested actions for the Capacity In-Range block (trigger.triggers). Child rows reuse this same
  // component so they get the full action palette; rowProps are forwarded so pickers keep working.
  const kids = Array.isArray(trigger.triggers) ? trigger.triggers : [];
  const newKidId = () => `trg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const setKids = (arr) => onChange({ ...trigger, triggers: arr });
  const addKid = () => setKids([...kids, { id: newKidId(), type: '', value: '' }]);
  const updKid = (i, u) => setKids(kids.map((k, idx) => (idx === i ? u : k)));
  const rmKid = (i) => setKids(kids.filter((_, idx) => idx !== i));
  const childProps = { isPumpable, isManualPump, reminders, globalReminders, members, profiles };

  // Lazy-load skins when set_skin trigger is selected
  React.useEffect(() => {
    if (trigger.type === 'set_skin' && !skinsList) {
      fetch(`${API_BASE}/api/display-settings`).then(r => r.json()).then(data => {
        setSkinsList(data?.skins || []);
      }).catch(() => setSkinsList([]));
    }
  }, [trigger.type, skinsList]);

  // Lazy-load the shared Library / global Dictionary groups for the toggle actions.
  const [libGroups, setLibGroups] = React.useState(null);
  const [dictGroups, setDictGroups] = React.useState(null);
  React.useEffect(() => {
    if ((trigger.type === 'toggle_library_entry' || trigger.type === 'toggle_reminder') && !libGroups) {
      fetch(`${API_BASE}/api/instructor-library`).then(r => r.json()).then(d => setLibGroups(d?.groups || [])).catch(() => setLibGroups([]));
    }
    if (trigger.type === 'toggle_dictionary' && !dictGroups) {
      fetch(`${API_BASE}/api/dictionary`).then(r => r.json()).then(d => setDictGroups(d?.groups || [])).catch(() => setDictGroups([]));
    }
  }, [trigger.type, libGroups, dictGroups]);

  // Shared picker for the two toggle actions: group → term ('' = whole group) → ON/OFF.
  const renderGroupTermToggle = (groups, wholeLabel = '(whole group)') => {
    const g = (groups || []).find(x => x.id === trigger.groupId);
    return (
      <>
        <select value={trigger.groupId || ''} onChange={(e) => onChange({ ...trigger, groupId: e.target.value, termId: '' })} style={{ minWidth: '110px' }}>
          <option value="">-- Group --</option>
          {(groups || []).map(x => <option key={x.id} value={x.id}>{x.name}{x.enabled === false ? ' (off)' : ''}</option>)}
          {!groups && <option value="">Loading…</option>}
        </select>
        <select value={trigger.termId || ''} onChange={(e) => update('termId', e.target.value)} style={{ flex: 1, minWidth: '110px' }} disabled={!g}>
          <option value="">{wholeLabel}</option>
          {(g?.terms || []).map((t, i) => <option key={t.id || i} value={t.id || t.term}>{t.term || `Term ${i + 1}`}{t.enabled === false ? ' (off)' : ''}</option>)}
        </select>
        <select value={trigger.enabled ? 'on' : 'off'} onChange={(e) => update('enabled', e.target.value === 'on')} style={{ width: '55px' }}>
          <option value="on">ON</option>
          <option value="off">OFF</option>
        </select>
      </>
    );
  };
  const triggerTypes = getTriggerTypes(isPumpable, isManualPump);

  // Close dropdown on outside click
  React.useEffect(() => {
    if (!typeOpen) return;
    const handler = (e) => { if (typeRef.current && !typeRef.current.contains(e.target)) setTypeOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [typeOpen]);

  // Merged families: one picker entry each; these selects flip the saved type (still the original
  // type names, so saved cards and the backend are unchanged).
  const DESIRE_MAP = {
    char: { inflate: 'set_char_inflate_desire', pop: 'set_char_pop_desire', inflateOthers: 'set_char_desire_inflate_others', popOthers: 'set_char_desire_pop_others' },
    player: { inflate: 'set_persona_inflate_desire', pop: 'set_persona_pop_desire', inflateOthers: 'set_persona_inflate_others', popOthers: 'set_persona_pop_others' },
  };
  const ATTR_MAP = { char: { set: 'set_attribute', nudge: 'nudge_attribute' }, player: { set: 'set_persona_attribute', nudge: 'nudge_persona_attribute' } };
  const familyOf = (type) => {
    for (const who of ['char', 'player']) {
      for (const [k, v] of Object.entries(DESIRE_MAP[who])) if (v === type) return { fam: 'desire', who, which: k };
      for (const [k, v] of Object.entries(ATTR_MAP[who])) if (v === type) return { fam: 'attr', who, which: k };
    }
    return null;
  };
  const renderFamilySelectors = () => {
    const f = familyOf(trigger.type);
    if (!f) return null;
    const setType = (who, which) => onChange({ id: trigger.id, type: (f.fam === 'desire' ? DESIRE_MAP : ATTR_MAP)[who][which] });
    return (
      <>
        <select value={f.who} onChange={(e) => setType(e.target.value, f.which)} style={{ width: '75px', flexShrink: 0 }}>
          <option value="char">Char</option>
          <option value="player">Player</option>
        </select>
        {f.fam === 'desire' ? (
          <select value={f.which} onChange={(e) => setType(f.who, e.target.value)} style={{ width: '130px', flexShrink: 0 }}>
            <option value="inflate">to be inflated</option>
            <option value="pop">to be popped</option>
            <option value="inflateOthers">to inflate others</option>
            <option value="popOthers">to pop others</option>
          </select>
        ) : (
          <select value={f.which} onChange={(e) => setType(f.who, e.target.value)} style={{ width: '80px', flexShrink: 0 }}>
            <option value="set">Set</option>
            <option value="nudge">Nudge ±</option>
          </select>
        )}
      </>
    );
  };
  // Two-way / three-way pairs: one picker entry, an in-row select flips the type (params kept).
  const PAIRS = [
    { types: ['char_inflate_start', 'char_inflate_stop'], labels: ['ON', 'OFF'] },
    { types: ['use_story_device', 'remove_story_device'], labels: ['Put on', 'Take off'] },
    { types: ['player_pump_ready', 'char_pump_ready', 'groupmem_pump_ready'], labels: ['Player', 'Char', 'Group member'] },
    { types: ['device_on', 'device_off'], labels: ['On', 'Off'] },
    { types: ['start_cycle', 'stop_cycle'], labels: ['Start', 'Stop'] },
  ];
  const renderPairSelect = () => {
    const pair = PAIRS.find(p => p.types.includes(trigger.type));
    if (!pair) return null;
    return (
      <select value={trigger.type} onChange={(e) => update('type', e.target.value)} style={{ width: 'auto', flexShrink: 0 }}>
        {pair.types.map((t, i) => <option key={t} value={t}>{pair.labels[i]}</option>)}
      </select>
    );
  };
  const renderParams = () => {
    const fam = renderFamilySelectors() || renderPairSelect();
    if (fam) return <>{fam}{renderParamsInner()}</>;
    return renderParamsInner();
  };
  const renderParamsInner = () => {
    // Player Message mode picker — one menu entry, two behaviours. Flips the underlying trigger type:
    // 'impersonate' (AI writes a line in the player's voice) vs 'send_player_message' (post your exact
    // text as the player, no generation). Shown in both cases so switching is in-row.
    const playerMsgMode = (
      <select value={trigger.type} onChange={(e) => update('type', e.target.value)} style={{ width: '170px', flexShrink: 0 }}
        title="Impersonate = the AI writes the player's line. Verbatim = post your exact text as the player (suppresses AI generation).">
        <option value="impersonate">Impersonate</option>
        <option value="send_player_message">Verbatim (Suppress LLM)</option>
      </select>
    );
    const word = (w) => <span className="trg-word">{w}</span>;
    switch (trigger.type) {
      case 'pump': {
        const isOn = trigger.state !== 'off';
        const forPlayer = (trigger.who || 'player') === 'player';
        const pctMode = trigger.durationMode === 'percent';
        const untilMode = trigger.durationMode === 'percent_until';
        return (
          <>
            <select value={isOn ? 'on' : 'off'} onChange={(e) => update('state', e.target.value)} className="who-select">
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
            {word('for')}{renderWho('who', { multi: true, pumpableOnly: true, title: "Whose pump" })}
            {word('by')}{renderWho('by', { actor: true, title: 'Who switches it — the next reply shows them doing it. "Story decides" = no one in particular.' })}
            {isOn && forPlayer && (
              <>
                <select value={pctMode ? 'percent' : untilMode ? 'percent_until' : 'seconds'} onChange={(e) => update('durationMode', e.target.value)} className="who-select"
                  title="Seconds: run for a time (blank = stay on). Percentage: until that much capacity is added. Until %: until the gauge reaches that %.">
                  <option value="seconds">Seconds</option>
                  <option value="percent">+ %</option>
                  <option value="percent_until">Until %</option>
                </select>
                <input type="text" value={trigger.duration ?? ''} onChange={(e) => update('duration', e.target.value)} style={{ width: '90px' }}
                  placeholder={untilMode ? 'target %' : pctMode ? '% to add' : 'blank = stays on'} title="Accepts a variable like [CharVar:Roll]" />
                {(pctMode || untilMode || String(trigger.duration ?? '').trim() !== '') && (
                  <label className="inline-check" title="Hold the sequence here until the timed run finishes">
                    <input type="checkbox" checked={trigger.awaitCompletion === true} onChange={(e) => update('awaitCompletion', e.target.checked)} /> wait
                  </label>
                )}
              </>
            )}
          </>
        );
      }
      case 'manual_pump':
        return (
          <>
            <select value={trigger.device === 'bike' ? 'bike' : 'bulb'} onChange={(e) => update('device', e.target.value)} className="who-select">
              <option value="bulb">Hand bulb (50cc / squeeze)</option>
              <option value="bike">Bike pump (200cc / stroke)</option>
            </select>
            <input type="text" value={trigger.count ?? '1'} onChange={(e) => update('count', e.target.value)} style={{ width: '60px' }} title="How many squeezes / strokes (accepts a variable)" />
            {word('times into')}{renderWho('who', { multi: true, pumpableOnly: true, title: 'Whose belly' })}
            <span className="section-hint" style={{ fontSize: 11 }}>cc → % of their Volume at 100%; the player's real pump runs for exactly that much</span>
          </>
        );
      case 'pump_connected':
        return (
          <>
            {renderWho('who', { multi: true, title: 'Whose pump connection' })}
            <select value={trigger.enabled ? 'on' : 'off'} onChange={(e) => update('enabled', e.target.value === 'on')} className="who-select">
              <option value="on">connected</option>
              <option value="off">not connected</option>
            </select>
          </>
        );
      case 'set_capacity':
        return (
          <>
            {renderWho('who', { multi: true, pumpableOnly: true, title: 'Whose capacity' })}
            <select value={trigger.operation || 'set'} onChange={(e) => update('operation', e.target.value)} className="who-select">
              <option value="set">set to</option>
              <option value="inc">raise by</option>
              <option value="dec">lower by</option>
            </select>
            <input type="text" value={trigger.value ?? ''} onChange={(e) => update('value', e.target.value)} placeholder="%" style={{ width: '64px' }} title="Percent (accepts a variable or math)" />
          </>
        );
      case 'set_burst':
        return (
          <>
            {renderWho('who', { only: ['player', 'base'], title: 'Whose burst limit' })}
            {word('to')}
            <input type="number" min={1} max={300} value={trigger.value ?? ''} onChange={(e) => update('value', parseInt(e.target.value, 10) || '')} placeholder="%" style={{ width: '64px' }} />
          </>
        );
      case 'set_disposition': {
        const f = trigger.field || 'inflateDesire';
        const opts = f === 'popDesire' ? POP_DESIRE_OPTIONS : f === 'inflateOthers' ? INFLATE_OTHERS_OPTIONS : f === 'popOthers' ? POP_OTHERS_OPTIONS : DESIRE_OPTIONS;
        return (
          <>
            {renderWho('who', { multi: true, title: 'Whose desire' })}
            <select value={f} onChange={(e) => onChange({ ...trigger, field: e.target.value, value: '' })} className="who-select">
              {DISPOSITION_FIELDS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {word('=')}
            <select value={trigger.value || opts[0].value} onChange={(e) => update('value', e.target.value)} className="who-select">
              {opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </>
        );
      }
      case 'attribute': {
        const keys = (trigger.who || 'player') === 'player' ? PERSONA_ATTRIBUTE_KEYS : [...new Set([...ATTRIBUTE_KEYS, ...((trigger.who === 'all' || trigger.who === 'random') ? PERSONA_ATTRIBUTE_KEYS : [])])];
        const nudge = trigger.mode === 'nudge';
        return (
          <>
            {renderWho('who', { multi: true, title: 'Whose attribute' })}
            <select value={nudge ? 'nudge' : 'set'} onChange={(e) => update('mode', e.target.value)} className="who-select">
              <option value="set">set</option>
              <option value="nudge">nudge ±</option>
            </select>
            <select value={trigger.trait || 'dominant'} onChange={(e) => update('trait', e.target.value)} className="who-select">
              {keys.map(k => <option key={k} value={k}>{k.charAt(0).toUpperCase() + k.slice(1)}</option>)}
            </select>
            <input type="number" min={nudge ? -100 : 0} max={100} value={trigger.value ?? (nudge ? 10 : 50)} onChange={(e) => update('value', parseInt(e.target.value, 10) || 0)} style={{ width: '60px' }} />
          </>
        );
      }
      case 'story_device': {
        const on = trigger.state !== 'off';
        return (
          <>
            <select value={on ? 'on' : 'off'} onChange={(e) => update('state', e.target.value)} className="who-select">
              <option value="on">Put on</option>
              <option value="off">Take off</option>
            </select>
            <select value={trigger.value || ''} onChange={(e) => update('value', e.target.value)} className="who-select" title="From the Story Items library (Beats & Events → 🧰)">
              <option value="">{on ? '(pick an item)' : '(whatever is on)'}</option>
              {(deviceLib || []).map(d => <option key={d.id} value={d.name}>{d.name}</option>)}
              {trigger.value && deviceLib && !deviceLib.some(d => d.name === trigger.value || d.id === trigger.value) && <option value={trigger.value}>{trigger.value} (missing)</option>}
            </select>
            {word(on ? 'on' : 'from')}{renderWho('who', { multi: true, title: 'On whom' })}
            {on && (<>
              {word('by')}{renderWho('by', { actor: true, title: 'Who puts it on — the reply shows them doing it' })}
              {word('for')}
              <input type="number" min="0" max="50" value={trigger.rounds ?? 3} onChange={(e) => update('rounds', Math.max(0, parseInt(e.target.value, 10) || 0))} style={{ width: '50px' }}
                title="Replies it stays in the story. 0 = until taken off" />
              {word('replies')}
              <input type="text" value={trigger.endText || ''} onChange={(e) => update('endText', e.target.value)} placeholder="when it comes off… (optional)" style={{ flex: 1, minWidth: '120px' }} />
              <input type="text" value={trigger.roundNotes || ''} onChange={(e) => update('roundNotes', e.target.value)} placeholder="each reply: a | b | c (optional)" style={{ flex: 1, minWidth: '140px' }} />
            </>)}
          </>
        );
      }
      case 'pump_on':
      case 'pump_off': {
        // ONE condensed row: the On/Off radio rewrites trigger.type between pump_on/pump_off (the
        // backend executors are untouched). ON keeps its Seconds/Percentage machinery: Seconds —
        // blank = latch on, number = timed auto-off; Percentage — run until that much capacity %
        // has been ADDED (hard-capped so current + increase never exceeds 100%); Pct% (until) —
        // run until the gauge reaches an ABSOLUTE %, skipped if already at/above it. All accept a variable.
        const isOn = trigger.type !== 'pump_off';
        const pctMode = trigger.durationMode === 'percent';
        const untilMode = trigger.durationMode === 'percent_until';
        return (
          <>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}>
              <input type="radio" name={`ppw-${trigger.id || 'x'}`} checked={isOn} onChange={() => update('type', 'pump_on')} /> On
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}>
              <input type="radio" name={`ppw-${trigger.id || 'x'}`} checked={!isOn} onChange={() => update('type', 'pump_off')} /> Off
            </label>
            {isOn && (
              <>
                <select value={pctMode ? 'percent' : untilMode ? 'percent_until' : 'seconds'} onChange={(e) => update('durationMode', e.target.value)}
                  style={{ width: '110px', flexShrink: 0 }}
                  title="Seconds: run the pump for a time. Percentage: run until that much capacity % has been added (needs a calibrated primary pump; caps at 100% total). Pct% (until): run until the gauge reaches that absolute %; skipped if already at/above it.">
                  <option value="seconds">Seconds</option>
                  <option value="percent">Percentage</option>
                  <option value="percent_until">Pct% (until)</option>
                </select>
                <input type="text" value={trigger.duration ?? ''} onChange={(e) => update('duration', e.target.value)}
                  placeholder={untilMode ? 'target % (1–100)' : pctMode ? '% to add (0–100)' : 'secs (blank = latch on)'} style={{ width: '150px' }}
                  title={untilMode
                    ? 'Absolute capacity target (1–100). The pump runs until the gauge reaches this %, then auto-offs; skipped entirely if the gauge is already at/above it. Needs a calibrated primary pump. Accepts a variable like [CharVar:GameResult].'
                    : pctMode
                    ? 'Capacity % to ADD (0–100). The pump runs until that much has been added, hard-capped at 100% total — at 70% capacity a 50% request only adds 30%. Accepts a variable like [CharVar:GameResult].'
                    : 'Seconds to run the primary pump, then auto-off. Blank = stay on until a Pump OFF. Accepts a variable like [CharVar:GameResult] (e.g. a dice total). Capped only by the 30-minute hard safety limit.'} />
                {(pctMode || untilMode || String(trigger.duration ?? '').trim() !== '') && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
                    title="Await completion before continuing — the tree/sequence holds at this action until the timed run finishes (auto-off fires). Pump OFF or emergency stop releases it early. Only applies to runs with an automatic cutoff (seconds or percentage).">
                    <input type="checkbox" checked={trigger.awaitCompletion === true} onChange={(e) => update('awaitCompletion', e.target.checked)} />
                    Await
                  </label>
                )}
              </>
            )}
          </>
        );
      }

      case 'custom_device': {
        // Drive a named Custom Device (Settings → Devices → Custom Devices) by NAME.
        const cdMode = trigger.mode === 'off' ? 'off' : trigger.mode === 'timed' ? 'timed' : 'on';
        return (
          <>
            <input type="text" value={trigger.deviceName ?? ''} onChange={(e) => update('deviceName', e.target.value)}
              placeholder="Custom device name" style={{ width: '160px' }}
              title="Name of a Custom Device (Settings → Devices → Custom Devices). Accepts a variable like [CharVar:x]." />
            {['on', 'off', 'timed'].map(m => (
              <label key={m} style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}>
                <input type="radio" name={`cdm-${trigger.id || 'x'}`} checked={cdMode === m} onChange={() => update('mode', m)} /> {m === 'timed' ? 'Timed' : m.toUpperCase()}
              </label>
            ))}
            {cdMode === 'timed' && (
              <input type="text" value={trigger.seconds ?? ''} onChange={(e) => update('seconds', e.target.value)}
                placeholder="secs" style={{ width: '70px' }}
                title="Seconds to run, then auto-off (30-minute hard ceiling). Accepts a variable." />
            )}
          </>
        );
      }
      case 'await_pump':
        return (
          <input type="number" min={1} value={trigger.count ?? 3} onChange={(e) => update('count', e.target.value.replace(/[^0-9]/g, ''))}
            placeholder="pumps" style={{ width: '90px' }} title="Wait until the player presses PUMP this many times, then fire the triggers below this one" />
        );
      case 'await_input':
        return (
          <>
            <input type="text" value={trigger.words || ''} onChange={(e) => update('words', e.target.value)}
              placeholder="keyword1, keyword2, …" style={{ flex: 1, minWidth: '120px' }} title="Comma-separated words. Shown as clickable options on AI messages; saying/clicking one fires the triggers below this one." />
            <select value={trigger.speaker || 'player'} onChange={(e) => update('speaker', e.target.value)} style={{ width: '110px' }}
              title="Who may satisfy this keyword gate.">
              <option value="player">Player Only</option>
              <option value="char">Char Only</option>
              <option value="either">Either</option>
            </select>
            <label className="inline-check" title="Mandatory: no Dismiss button — the story waits until one of the words is said">
              <input type="checkbox" checked={!!trigger.mandatory} onChange={(e) => update('mandatory', e.target.checked)} /> Mandatory
            </label>
          </>
        );
      case 'capacity_inrange':
        return (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', whiteSpace: 'nowrap' }}
            title="Runs the triggers after this one (up to the next Capacity In-Range gate) only when capacity is within this % range. Stack several with non-overlapping ranges to branch by capacity — exactly one block runs.">
            capacity
            <input type="number" min="0" max="200" value={trigger.min ?? ''} onChange={(e) => update('min', e.target.value === '' ? '' : Math.max(0, Math.min(200, parseInt(e.target.value, 10) || 0)))} placeholder="min" style={{ width: '56px' }} />
            –
            <input type="number" min="0" max="200" value={trigger.max ?? ''} onChange={(e) => update('max', e.target.value === '' ? '' : Math.max(0, Math.min(200, parseInt(e.target.value, 10) || 0)))} placeholder="max" style={{ width: '56px' }} />
            %
          </label>
        );
      case 'set_response_context': {
        // Session-scoped steering text for guided responses / swipes: injected as if it were the
        // first sentence typed in the chat input. Target = Player (persona), base char, or a member.
        const rcClear = trigger.clear === true;
        return (
          <>
            <select value={trigger.target ?? 'player'} onChange={(e) => update('target', e.target.value)} style={{ width: '150px', flexShrink: 0 }}
              title="Whose Response Generation Context to set: the Player (persona), the base character, or a group member.">
              <option value="player">Player</option>
              <option value="">Base character</option>
              {(members || []).slice(1).map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
            </select>
            <input type="text" value={trigger.text ?? ''} onChange={(e) => update('text', e.target.value)} disabled={rcClear}
              placeholder="context (injected as if typed first in the chat input)" style={{ flex: 1, minWidth: '120px' }}
              title="Steers this target's next guided response / swipe as if this text were the first sentence in the chat input. Accepts variables like [CharVar:x]. Lasts until changed, cleared, or session reset." />
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
              title="Blank out this target's response context (also masks the value authored on the card/persona until session reset).">
              <input type="checkbox" checked={rcClear} onChange={(e) => update('clear', e.target.checked)} />
              Clear
            </label>
          </>
        );
      }
      case 'use_story_device':
      case 'remove_story_device':
        return (
          <>
            <input type="text" value={trigger.value || ''} onChange={(e) => update('value', e.target.value)}
              placeholder={trigger.type === 'use_story_device' ? 'device name' : 'device name (blank = any)'} style={{ width: '130px' }}
              title="A device from the Story Devices library (Beats & Events → 🧰 Story Devices)" />
            on
            <select value={trigger.target === 'player' ? 'player' : 'char'} onChange={(e) => update('target', e.target.value)} style={{ width: '75px', flexShrink: 0 }}>
              <option value="player">Player</option>
              <option value="char">Char</option>
            </select>
            {trigger.target !== 'player' && renderMemberRefPicker({ baseLabel: members[0]?.name || 'Base character', title: 'Which character' })}
            {trigger.type === 'use_story_device' && (<>
              by <input type="text" value={trigger.by || ''} onChange={(e) => update('by', e.target.value)} placeholder="who" style={{ width: '80px' }} />
              for <input type="number" min="0" max="50" value={trigger.rounds ?? 3} onChange={(e) => update('rounds', Math.max(0, parseInt(e.target.value, 10) || 0))} style={{ width: '50px' }}
                title="0 = until removed (Remove Story Device trigger or the chat ⚙ panel)" /> rounds <span style={{ opacity: 0.6, fontSize: 11 }}>(0 = until removed)</span>
              <input type="text" value={trigger.endText || ''} onChange={(e) => update('endText', e.target.value)} placeholder="when it ends… (optional)" style={{ flex: 1, minWidth: '120px' }}
                title="Guidance for the reply after it ends (e.g. 'Mia unbuckles it and teases Sam about the drool')" />
              <input type="text" value={trigger.roundNotes || ''} onChange={(e) => update('roundNotes', e.target.value)} placeholder="each round: a | b | c (optional)" style={{ flex: 1, minWidth: '140px' }}
                title="Round-by-round guidance between start and end, separated by ' | ' — the last one repeats if there are more rounds" />
            </>)}
          </>
        );
      case 'fire_event':
        return (
          <input type="text" value={trigger.value || ''} onChange={(e) => update('value', e.target.value)}
            placeholder="event name" style={{ flex: 1, minWidth: '120px' }} title="Fire the saved Event with this name (Beats & Events tab)" />
        );
      case 'set_beat_set':
        return (
          <input type="text" value={trigger.value || ''} onChange={(e) => update('value', e.target.value)}
            placeholder="beat set name" style={{ flex: 1, minWidth: '120px' }} title="Switch the active Beat Set (Beats & Events tab); its beats start fresh" />
        );
      case 'set_range_set':
        return (
          <input type="text" value={trigger.value || ''} onChange={(e) => update('value', e.target.value)}
            placeholder="range set name (or id)" style={{ flex: 1, minWidth: '120px' }} title="Switch the active Range Set in the current profile to the one with this name" />
        );
      case 'impersonate':
        return (
          <>
            {playerMsgMode}
            <input type="text" value={trigger.context || ''} onChange={(e) => update('context', e.target.value)}
              placeholder="Guidance for the impersonated line…" style={{ flex: 1, minWidth: '80px' }} />
            <input type="number" min="1" value={trigger.maxTokens ?? ''}
              onChange={(e) => update('maxTokens', e.target.value === '' ? '' : Math.max(1, parseInt(e.target.value, 10) || 0))}
              placeholder="Max tok" style={{ width: '70px' }}
              title="Max Response Tokens — caps this generation's length. Blank = use the character/global limit." />
          {renderVerbatimWraps()}
            </>
        );

      case 'ai_message':
        return (
          <>
            {/* Verbatim (LLM unchecked) posts the text as-is → multi-line editor; enhanced mode is
                one-line guidance for the generation. */}
            {trigger.llmEnhance === false ? (
              <textarea value={trigger.context || ''} onChange={(e) => update('context', e.target.value)}
                placeholder="Message (verbatim, Enter = new line)..." rows={2}
                style={{ flex: 1, minWidth: '80px', resize: 'vertical' }} />
            ) : (
              <input type="text" value={trigger.context || ''} onChange={(e) => update('context', e.target.value)}
                placeholder="Message / context..." style={{ flex: 1, minWidth: '80px' }} />
            )}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
              title="LLM Enhance — generate from this. Uncheck to post the text verbatim.">
              <input type="checkbox" checked={trigger.llmEnhance !== false} onChange={(e) => update('llmEnhance', e.target.checked)} />
              LLM
            </label>
            {trigger.llmEnhance !== false && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
                title="Ignore Chat History — generate this message from the card + this guidance alone: no transcript, no conversation summary. Useful for narration/scene resets that must not be colored by the recent back-and-forth.">
                <input type="checkbox" checked={trigger.ignoreHistory === true} onChange={(e) => update('ignoreHistory', e.target.checked)} />
                Ignore Hist
              </label>
            )}
            <input type="number" min="1" value={trigger.maxTokens ?? ''}
              onChange={(e) => update('maxTokens', e.target.value === '' ? '' : Math.max(1, parseInt(e.target.value, 10) || 0))}
              placeholder="Max tok" style={{ width: '70px' }}
              title="Max Response Tokens — caps this generation's length. Blank = use the character/global limit." />
          {renderVerbatimWraps()}
            </>
        );

      case 'ai_message_member': {
        return (
          <>
            {renderMemberRefPicker({ baseLabel: members.length > 1 ? 'Whole group' : 'Base character', includeBase: members.length > 1, title: 'Which member speaks this message' })}
            {trigger.llmEnhance === false ? (
              <textarea value={trigger.context || ''} onChange={(e) => update('context', e.target.value)}
                placeholder="Message (verbatim, Enter = new line)..." rows={2}
                style={{ flex: 1, minWidth: '80px', resize: 'vertical' }} />
            ) : (
              <input type="text" value={trigger.context || ''} onChange={(e) => update('context', e.target.value)}
                placeholder="Message / context..." style={{ flex: 1, minWidth: '80px' }} />
            )}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
              title="LLM Enhance — generate from this. Uncheck to post the text verbatim.">
              <input type="checkbox" checked={trigger.llmEnhance !== false} onChange={(e) => update('llmEnhance', e.target.checked)} />
              LLM
            </label>
            {trigger.llmEnhance !== false && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
                title="Ignore Chat History — generate this message from the card + this guidance alone: no transcript, no conversation summary. Useful for narration/scene resets that must not be colored by the recent back-and-forth.">
                <input type="checkbox" checked={trigger.ignoreHistory === true} onChange={(e) => update('ignoreHistory', e.target.checked)} />
                Ignore Hist
              </label>
            )}
            <input type="number" min="1" value={trigger.maxTokens ?? ''}
              onChange={(e) => update('maxTokens', e.target.value === '' ? '' : Math.max(1, parseInt(e.target.value, 10) || 0))}
              placeholder="Max tok" style={{ width: '70px' }}
              title="Max Response Tokens — blank uses this member's Response Tokens, then the global limit." />
          {renderVerbatimWraps()}
            </>
        );
      }

      case 'char_inflate_start':
      case 'char_inflate_stop':
        // Mock auto-pump per body: base char rides the classic engine; each member gets an
        // independent capacity ticker. Same target refs as the Group Member Message dropdown.
        return renderMemberRefPicker({
          baseLabel: members[0]?.name || 'Base character',
          pumpableOnly: true,
          title: trigger.type === 'char_inflate_start'
            ? 'Whose mock auto-pump turns ON (their capacity ticks independently)'
            : 'Whose mock auto-pump turns OFF'
        });

      case 'groupmem_pump_ready':
        return (
          <>
            {renderMemberTarget(update)}
            <select value={trigger.enabled ? 'on' : 'off'} onChange={(e) => update('enabled', e.target.value === 'on')} style={{ width: '60px' }}>
              <option value="on">ON</option>
              <option value="off">OFF</option>
            </select>
          </>
        );

      case 'send_player_message':
        return (
          <>
            {playerMsgMode}
            {/* No LLM tickbox here — the Impersonate/Verbatim mode dropdown IS the choice; this
                variant is always verbatim (posted exactly as typed, no generation). */}
            <textarea value={trigger.message || ''} onChange={(e) => update('message', e.target.value)}
              placeholder="Exact player message (verbatim, Enter = new line)…" rows={2}
              style={{ flex: 1, minWidth: '80px', resize: 'vertical' }} />
          {renderVerbatimWraps()}
            </>
        );

      case 'show_image':
      case 'play_video':
      case 'play_audio':
        return (
          <>
            <input type="text" value={trigger.tag || ''} onChange={(e) => update('tag', e.target.value)}
              placeholder="media tag" style={{ flex: 1, minWidth: '90px' }} />
            {trigger.type === 'play_video' && (
              <>
                <label style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}><input type="checkbox" checked={!!trigger.loop} onChange={(e) => update('loop', e.target.checked)} /> loop</label>
                <label style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}><input type="checkbox" checked={!!trigger.blocking} onChange={(e) => update('blocking', e.target.checked)} /> block</label>
              </>
            )}
            {trigger.type === 'play_audio' && (
              <label style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}><input type="checkbox" checked={!!trigger.noBubble} onChange={(e) => update('noBubble', e.target.checked)} /> no bubble</label>
            )}
          </>
        );

      case 'random_number':
        return (
          <>
            <input type="text" value={trigger.variable || ''} onChange={(e) => update('variable', e.target.value)} placeholder="Variable" style={{ width: '100px' }} />
            <input type="number" value={trigger.min ?? 1} onChange={(e) => update('min', e.target.value)} placeholder="min" style={{ width: '64px' }} />
            <input type="number" value={trigger.max ?? 100} onChange={(e) => update('max', e.target.value)} placeholder="max" style={{ width: '64px' }} />
          </>
        );

      case 'device_on':
      case 'device_off':
      case 'stop_cycle':
      case 'pulse_pump':
        return (
          <>
            <input type="text" value={trigger.device || ''} onChange={(e) => update('device', e.target.value)} placeholder="device ip / id" style={{ flex: 1, minWidth: '90px' }} />
            {trigger.type === 'pulse_pump' && <input type="number" value={trigger.pulses ?? 3} onChange={(e) => update('pulses', e.target.value)} placeholder="pulses" style={{ width: '64px' }} title="pulse count" />}
          </>
        );

      case 'start_cycle':
        return (
          <>
            <input type="text" value={trigger.device || ''} onChange={(e) => update('device', e.target.value)} placeholder="device ip / id" style={{ flex: 1, minWidth: '80px' }} />
            <input type="number" value={trigger.duration ?? 5} onChange={(e) => update('duration', e.target.value)} placeholder="on" style={{ width: '52px' }} title="ON seconds" />
            <input type="number" value={trigger.interval ?? 10} onChange={(e) => update('interval', e.target.value)} placeholder="off" style={{ width: '52px' }} title="OFF seconds" />
            <input type="number" value={trigger.cycles ?? 0} onChange={(e) => update('cycles', e.target.value)} placeholder="×" style={{ width: '52px' }} title="cycles (0 = forever)" />
          </>
        );

      case 'toggle_button':
        return (
          <>
            <input type="text" value={trigger.buttonId || ''} onChange={(e) => update('buttonId', e.target.value)} placeholder="button #" style={{ width: '80px' }} />
            <select value={trigger.action || 'enable'} onChange={(e) => update('action', e.target.value)} style={{ width: '90px' }}>
              <option value="enable">Enable</option>
              <option value="disable">Disable</option>
            </select>
          </>
        );

      case 'delay':
        return (
          <input type="number" value={trigger.duration ?? 3} onChange={(e) => update('duration', e.target.value)} placeholder="seconds" style={{ width: '80px' }} title="max 120s" />
        );

      case 'set_instructor_profile':
        return (
          <select value={trigger.value || ''} onChange={(e) => update('value', e.target.value)} style={{ flex: 1, minWidth: '120px' }}>
            <option value="">Select profile…</option>
            {profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        );

      case 'system_message':
        return (
          <>
            <textarea value={trigger.content || ''} onChange={(e) => update('content', e.target.value)}
              placeholder="System message text... (Enter = new line)" rows={2}
              style={{ flex: 1, minWidth: '120px', resize: 'vertical' }} />
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}
              title="Include in chat history — the AI sees this note in its transcript as a bracketed [System: …] line (and it feeds the memory summary). Unticked (default): display-only, invisible to the AI.">
              <input type="checkbox" checked={trigger.includeInHistory === true} onChange={(e) => update('includeInHistory', e.target.checked)} />
              In History
            </label>
          </>
        );

      case 'toast':
        // On-screen toast note (top-right, auto-dismisses) — NOT a chat message and never enters
        // the LLM context. Variables substitute server-side; newlines render as line breaks.
        return (
          <>
            <select value={trigger.preset || TOAST_PRESETS[0].key} onChange={(e) => update('preset', e.target.value)}
              style={{ width: '150px', flexShrink: 0 }} title="Color combo the toast renders with">
              {TOAST_PRESETS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
            <textarea value={trigger.text || ''} onChange={(e) => update('text', e.target.value)}
              placeholder="Toast text... (Enter = new line, variables like [Capacity] work)" rows={2}
              style={{ flex: 1, minWidth: '120px', resize: 'vertical' }}
              title="Shown as an on-screen toast — not a chat message, never seen by the AI. Longer text stays up longer." />
          </>
        );

      case 'flow_var':
        return (
          <>
            <input type="text" value={trigger.variable || ''} onChange={(e) => update('variable', e.target.value)}
              placeholder="Variable" style={{ width: '100px' }}
              title="Target variable name (may itself use [CharVar:x] / [Choice] / [SelectedChar])" />
            {/* Left operand: This Var (classic X = X op value) or another CharVar (X = Y op value)
                — set a var from math between two OTHER vars in one action. */}
            <select value={trigger.sourceVar != null ? '__charvar__' : ''}
              onChange={(e) => update('sourceVar', e.target.value === '__charvar__' ? '' : null)}
              style={{ width: '90px' }}
              title="Left operand of the math: This Var = the target's current value; CharVar = another variable's value">
              <option value="">This Var</option>
              <option value="__charvar__">CharVar…</option>
            </select>
            {trigger.sourceVar != null && (
              <input type="text" value={trigger.sourceVar || ''} onChange={(e) => update('sourceVar', e.target.value)}
                placeholder="source var" style={{ width: '90px' }}
                title="The variable whose value is the left operand (Set = copies it; Inc/Dec/Mult/Div = source op value)" />
            )}
            <select value={trigger.operation || 'set'} onChange={(e) => update('operation', e.target.value)} style={{ width: '95px' }}>
              <option value="set">Set =</option>
              <option value="inc">Inc +=</option>
              <option value="dec">Dec −=</option>
              <option value="mult">Mult ×=</option>
              <option value="div">Div ÷=</option>
            </select>
            <input type="text" value={trigger.value ?? ''} onChange={(e) => update('value', e.target.value)}
              placeholder="Value / expression…" style={{ flex: 1, minWidth: '110px' }}
              title="Accepts variables and math: [CharVar:x], [System:Name], [Capacity], [CharCapacity:Member], [SelectedChar], nested combos — e.g. ([CharCapacity:[SelectedChar]] + 10) * 2" />
          </>
        );

      case 'toggle_pump_always':
        return (
          <>
            <select value={trigger.enabled ? 'on' : 'off'} onChange={(e) => update('enabled', e.target.value === 'on')} style={{ width: '60px' }}>
              <option value="on">ON</option>
              <option value="off">OFF</option>
            </select>
            {trigger.enabled && (
              <input type="number" min={1} max={100} value={trigger.chance ?? 100} onChange={(e) => update('chance', parseInt(e.target.value) || 100)}
                style={{ width: '50px' }} title="% chance" />
            )}
          </>
        );

      case 'set_attribute':
        return (
          <>
            {renderMemberTarget(update)}
            <select value={trigger.trait || 'dominant'} onChange={(e) => update('trait', e.target.value)} style={{ width: '100px' }}>
              {ATTRIBUTE_KEYS.map(k => <option key={k} value={k}>{k.charAt(0).toUpperCase() + k.slice(1)}</option>)}
            </select>
            <input type="number" min={0} max={100} value={trigger.value ?? 50} onChange={(e) => update('value', parseInt(e.target.value) || 0)}
              style={{ width: '50px' }} title="% chance" />
          </>
        );

      case 'set_persona_attribute':
        return (
          <>
            <select value={trigger.trait || 'dominant'} onChange={(e) => update('trait', e.target.value)} style={{ width: '100px' }}>
              {PERSONA_ATTRIBUTE_KEYS.map(k => <option key={k} value={k}>{k.charAt(0).toUpperCase() + k.slice(1)}</option>)}
            </select>
            <input type="number" min={0} max={100} value={trigger.value ?? 50} onChange={(e) => update('value', parseInt(e.target.value) || 0)}
              style={{ width: '50px' }} title="% chance" />
          </>
        );

      case 'nudge_attribute':
        return (
          <>
            {renderMemberTarget(update)}
            <select value={trigger.trait || 'dominant'} onChange={(e) => update('trait', e.target.value)} style={{ width: '100px' }}>
              {ATTRIBUTE_KEYS.map(k => <option key={k} value={k}>{k.charAt(0).toUpperCase() + k.slice(1)}</option>)}
            </select>
            <input type="number" min={-100} max={100} value={trigger.value ?? 10} onChange={(e) => update('value', parseInt(e.target.value) || 0)}
              style={{ width: '60px' }} title="+/- amount" />
          </>
        );

      case 'nudge_persona_attribute':
        return (
          <>
            <select value={trigger.trait || 'dominant'} onChange={(e) => update('trait', e.target.value)} style={{ width: '100px' }}>
              {PERSONA_ATTRIBUTE_KEYS.map(k => <option key={k} value={k}>{k.charAt(0).toUpperCase() + k.slice(1)}</option>)}
            </select>
            <input type="number" min={-100} max={100} value={trigger.value ?? 10} onChange={(e) => update('value', parseInt(e.target.value) || 0)}
              style={{ width: '60px' }} title="+/- amount" />
          </>
        );

      case 'set_skin':
        return (
          <select value={trigger.skinId || 'swelldreams-default'} onChange={(e) => update('skinId', e.target.value)} style={{ minWidth: '140px' }}>
            {(skinsList || []).map(s => (
              <option key={s.id} value={s.id}>{s.name}{s.builtIn ? ' (Default)' : ''}</option>
            ))}
            {!skinsList && <option value={trigger.skinId || 'swelldreams-default'}>Loading...</option>}
          </select>
        );

      case 'set_scene_state': {
        const field = trigger.field || 'emotion';
        return (
          <>
            {renderWho('who', { multi: true, title: 'Whose state changes' })}
            <select value={field} onChange={(e) => update('field', e.target.value)} style={{ width: '90px', flexShrink: 0 }} title="Which state">
              <option value="emotion">Emotion</option>
              <option value="outfit">Outfit</option>
              <option value="restraint">Restraint</option>
              <option value="pumpDevice">Pump device</option>
              <option value="pumpFluid">Pump fluid (enema / fluid pump)</option>
              <option value="pumpOperator">Pump operator</option>
              <option value="nozzle">Nozzle</option>
              <option value="painTolerance">Pain tolerance</option>
              <option value="volumeAt100">Volume at 100%</option>
            </select>
            {field === 'outfit' && <OutfitDatalist />}
            {field === 'painTolerance' ? (
              <select value={trigger.value || 'normal'} onChange={(e) => update('value', e.target.value)} style={{ width: '120px' }}>
                <option value="very_low">Very low</option><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="very_high">Very high</option>
              </select>
            ) : field === 'volumeAt100' ? (
              <input type="number" min="0" step="100" value={trigger.value || ''} onChange={(e) => update('value', String(Math.max(0, parseInt(e.target.value, 10) || 0)))} placeholder="cc" style={{ width: '90px' }} />
            ) : field === 'nozzle' ? (
              <select value={trigger.value || 'in'} onChange={(e) => update('value', e.target.value)} style={{ width: '130px' }}>
                <option value="in">Inserted</option>
                <option value="out">Not inserted</option>
                <option value="">Unspecified</option>
              </select>
            ) : field === 'pumpDevice' ? (
              <select value={trigger.value || 'electric_fixed'} onChange={(e) => update('value', e.target.value)} style={{ width: '150px' }}>
                {PUMP_DEVICE_OPTIONS.map(deviceOpt)}
              </select>
            ) : field === 'pumpFluid' ? (
              <select value={trigger.value || 'water'} onChange={(e) => update('value', e.target.value)} style={{ width: '150px' }}>
                {PUMP_FLUID_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : field === 'pumpOperator' ? (
              <input type="text" value={trigger.value || ''} onChange={(e) => update('value', e.target.value)}
                placeholder="name, self, or auto" style={{ flex: 1, minWidth: '110px' }} title="Who works this pump: a character name, 'self', or 'auto' (nobody / automatic). Macros allowed." />
            ) : field === 'emotion' ? (
              <select value={trigger.value || 'neutral'} onChange={(e) => update('value', e.target.value)} style={{ width: '110px' }}>
                {EMOTIONS.map(em => <option key={em.key} value={em.key}>{em.emoji ? `${em.emoji} ` : ''}{em.label || em.key}</option>)}
              </select>
            ) : (
              <input type="text" value={trigger.value || ''} onChange={(e) => update('value', e.target.value)} list={field === 'outfit' ? 'outfit-presets' : undefined}
                placeholder={field === 'outfit' ? 'e.g. a red sundress, or nude' : 'e.g. wrists cuffed behind her back (empty = free)'}
                style={{ flex: 1, minWidth: '120px' }} title="Macros allowed. Leave empty to clear." />
            )}
            <span style={{ opacity: 0.7, fontSize: 11 }}>for</span>
            <input type="number" min="0" max="50" value={trigger.rounds ?? ''} placeholder="∞" onChange={(e) => update('rounds', e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value, 10) || 0))} style={{ width: '50px' }}
              title="Optional: revert to the previous value after this many rounds (blank = stays)" />
            {Number(trigger.rounds) > 0 && (<>
              <input type="text" value={trigger.endText || ''} onChange={(e) => update('endText', e.target.value)} placeholder="when it ends… (optional)" style={{ flex: 1, minWidth: '120px' }}
                title="Guidance for the reply after it ends (e.g. 'Mia unbuckles it and teases Sam about the drool')" />
              <input type="text" value={trigger.roundNotes || ''} onChange={(e) => update('roundNotes', e.target.value)} placeholder="each round: a | b | c (optional)" style={{ flex: 1, minWidth: '140px' }}
                title="Round-by-round guidance between start and end, separated by ' | ' — the last one repeats if there are more rounds" />
            </>)}
          </>
        );
      }

      case 'release_button':
        return (
          <>
            <select value={trigger.remove ? 'remove' : (trigger.lockPump === false ? 'plain' : 'lock')} style={{ width: '150px' }}
              onChange={(e) => { const v = e.target.value; onChange({ ...trigger, remove: v === 'remove', lockPump: v === 'lock' }); }}
              title="Lock pump ON: starts the pump and keeps it running (AI offs ignored, nobody mentions stopping) until the player presses the button. Button only: a persistent button that fires its event. Remove: take the button away.">
              <option value="lock">Pump on, locked</option>
              <option value="plain">Button only</option>
              <option value="remove">Remove button</option>
            </select>
            {!trigger.remove && (<>
              <input type="text" value={trigger.label ?? ''} onChange={(e) => update('label', e.target.value)} placeholder="button (e.g. I'm full!)" style={{ width: '130px' }} />
              {trigger.lockPump === false && (
                <label className="inline-check" title="Pressing also turns the pump off (e.g. a safeword button)">
                  <input type="checkbox" checked={!!trigger.stopPump} onChange={(e) => update('stopPump', e.target.checked)} /> press stops pump
                </label>
              )}
              <input type="text" value={trigger.hint ?? ''} onChange={(e) => update('hint', e.target.value)} placeholder="flash text (e.g. Press when full)" style={{ flex: 1, minWidth: '130px' }}
                title="Shown for a few seconds when the button appears, and next to it" />
              <input type="text" value={trigger.eventId || ''} onChange={(e) => update('eventId', e.target.value)} placeholder="on press: event name (optional)" style={{ flex: 1, minWidth: '130px' }}
                title="Saved Event (Beats & Events tab) to fire when pressed" />
              <input type="text" value={trigger.note || ''} onChange={(e) => update('note', e.target.value)} placeholder="on press: what happens next (optional)" style={{ flex: 1, minWidth: '140px' }}
                title="Story direction for the next reply after the press" />
            </>)}
          </>
        );
      case 'story_pump':
        return (
          <>
            <select value={trigger.enabled === true ? 'on' : 'off'} onChange={(e) => update('enabled', e.target.value === 'on')} style={{ width: '95px' }}
              title="Narrative only: OFF = the pump is out of the story for the rest of the session (nobody operates it, it never runs in the prose). Your physical controls are not affected.">
              <option value="off">Disable</option>
              <option value="on">Enable</option>
            </select>
            {trigger.enabled !== true && (
              <input type="text" value={trigger.value || ''} onChange={(e) => update('value', e.target.value)} placeholder="why (e.g. the pump's motor burns out)" style={{ flex: 1, minWidth: '140px' }} />
            )}
          </>
        );
      case 'set_gauge_visible':
        return (
          <select value={trigger.enabled === false ? 'off' : 'on'} onChange={(e) => update('enabled', e.target.value === 'on')} style={{ width: '60px' }}
            title="ON: a readable gauge is in the scene — characters may quote capacity numbers. OFF: they describe fullness only in words.">
            <option value="on">ON</option>
            <option value="off">OFF</option>
          </select>
        );

      case 'char_capacity': {
        return (
          <>
            {renderMemberRefPicker({ baseLabel: members[0]?.name || 'Base character', pumpableOnly: true, title: 'Whose capacity changes' })}
            <select value={trigger.operation || 'set'} onChange={(e) => update('operation', e.target.value)} style={{ width: '65px' }}
              title="Set = to this value; Inc/Dec = by this value">
              <option value="set">Set</option>
              <option value="inc">Inc</option>
              <option value="dec">Dec</option>
            </select>
            <input type="number" min={1} max={100} value={trigger.value ?? ''}
              onChange={(e) => update('value', e.target.value === '' ? '' : Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 0)))}
              placeholder="%" style={{ width: '60px' }} title="Amount (1-100%)" />
          </>
        );
      }

      case 'set_player_capacity':
      case 'set_char_capacity':
      case 'set_player_burst':
      case 'set_char_burst':
        return (
          <input type="number" min={0} max={200} value={trigger.value ?? 0} onChange={(e) => update('value', parseInt(e.target.value) || 0)}
            style={{ width: '55px' }} title="%" />
        );

      case 'set_pre_req':
        return (
          <select value={trigger.value || 'met'} onChange={(e) => update('value', e.target.value)} style={{ width: '90px' }} title="Pre-inflation gate status">
            <option value="met">Met</option>
            <option value="unmet">Unmet</option>
          </select>
        );

      case 'player_pump_ready':
      case 'char_pump_ready':
      case 'toggle_device_control':
      case 'toggle_auto_reply':
      case 'char_pumps_follow_story':
        return (
          <select value={trigger.enabled ? 'on' : 'off'} onChange={(e) => update('enabled', e.target.value === 'on')} style={{ width: '60px' }}>
            <option value="on">ON</option>
            <option value="off">OFF</option>
          </select>
        );

      case 'set_pump_mode':
        return (
          <>
            <select value={trigger.mode || 'on'} onChange={(e) => update('mode', e.target.value)} style={{ width: '75px' }}>
              {PUMP_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            {trigger.mode !== 'on' && (
              <input type="number" min={1} max={300} value={trigger.duration ?? 5} onChange={(e) => update('duration', parseInt(e.target.value) || 5)}
                style={{ width: '50px' }} title="Duration/count" />
            )}
          </>
        );

      case 'toggle_pumpable':
        return (
          <>
            {renderMemberRefPicker({ baseLabel: members[0]?.name || 'Base character', title: 'Whose inflation-target status changes' })}
            <select value={trigger.enabled ? 'on' : 'off'} onChange={(e) => update('enabled', e.target.value === 'on')} style={{ width: '60px' }}>
              <option value="on">ON</option>
              <option value="off">OFF</option>
            </select>
            {trigger.enabled && (
              <>
                <input type="number" min={10} max={3600} value={trigger.calTime ?? 60} onChange={(e) => update('calTime', parseInt(e.target.value) || 60)}
                  style={{ width: '55px', opacity: trigger.sync ? 0.4 : 1 }} title="Cal time (s)" disabled={trigger.sync} />
                <label style={{ fontSize: '0.7rem', display: 'flex', alignItems: 'center', gap: '2px' }}>
                  <input type="checkbox" checked={trigger.sync || false} onChange={(e) => update('sync', e.target.checked)} />
                  Sync
                </label>
              </>
            )}
          </>
        );

      case 'set_char_inflate_desire':
      case 'set_persona_inflate_desire':
        return (
          <select value={trigger.value || 'neutral'} onChange={(e) => update('value', e.target.value)} style={{ width: '100px' }}>
            {DESIRE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        );

      case 'set_char_pop_desire':
      case 'set_persona_pop_desire':
        return (
          <select value={trigger.value || 'terrified'} onChange={(e) => update('value', e.target.value)} style={{ width: '100px' }}>
            {POP_DESIRE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        );

      case 'set_char_desire_inflate_others':
      case 'set_persona_inflate_others':
        return (
          <select value={trigger.value || 'none'} onChange={(e) => update('value', e.target.value)} style={{ width: '100px' }}>
            {INFLATE_OTHERS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        );

      case 'set_char_desire_pop_others':
      case 'set_persona_pop_others':
        return (
          <select value={trigger.value || 'none'} onChange={(e) => update('value', e.target.value)} style={{ width: '100px' }}>
            {POP_OTHERS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        );

      case 'toggle_library_entry':
      case 'toggle_reminder':
        // Library system (shared groups) — constantReminders are retired.
        return renderGroupTermToggle(libGroups);

      case 'toggle_dictionary':
        return renderGroupTermToggle(dictGroups, '(Entire Book)');

      default:
        return null;
    }
  };

  // pump_off rows render under the condensed "Primary Pump ON/OFF" entry (the row radio owns on/off).
  const effectiveTypeValue = trigger.type === 'pump_off' ? 'pump_on' : trigger.type;
  const currentLabel = triggerTypes.find(t => t.value === effectiveTypeValue)?.label || trigger.type;
  // `hidden` types (e.g. send_player_message) resolve for display above but are kept OUT of the
  // add-dropdown — they're reached via an in-row mode picker instead of picked directly.
  const visibleTypes = triggerTypes.filter(t => !t.hidden);
  const filteredTypes = typeSearch
    ? visibleTypes.filter(t => t.label.toLowerCase().includes(typeSearch.toLowerCase()))
    : typeCat
      ? visibleTypes.filter(t => (CATEGORY_OF[t.value]?.key || 'other') === typeCat)
      : [];
  // Categories that actually have an action available here (pumpable / manual-pump gating).
  const availableCats = [
    ...ACTION_CATEGORIES.filter(c => visibleTypes.some(t => CATEGORY_OF[t.value]?.key === c.key)),
    ...(visibleTypes.some(t => !CATEGORY_OF[t.value]) ? [{ key: 'other', label: '… Other' }] : []),
  ];

  return (
    <>
    <div className="post-welcome-trigger-row" {...dragProps}>
      <span className="drag-handle">☰</span>
      <div className="trigger-type-picker" ref={typeRef}>
        <button
          type="button"
          className="trigger-type-btn"
          onClick={() => { setTypeOpen(!typeOpen); setTypeSearch(''); setTypeCat(trigger.type ? (CATEGORY_OF[effectiveTypeValue]?.key || null) : null); }}
        >
          {trigger.type ? currentLabel : 'Choose action…'}
        </button>
        {typeOpen && (
          <div className="trigger-type-dropdown">
            <input
              type="text"
              className="trigger-type-search"
              value={typeSearch}
              onChange={(e) => setTypeSearch(e.target.value)}
              placeholder="Search..."
              autoFocus
            />
            <div className="trigger-type-list">
              {!typeSearch && !typeCat && availableCats.map(c => (
                <div key={c.key} className="trigger-type-option trigger-type-cat" onClick={() => setTypeCat(c.key)}>
                  {c.label} <span style={{ float: 'right', opacity: 0.5 }}>›</span>
                </div>
              ))}
              {!typeSearch && typeCat && (
                <div className="trigger-type-option trigger-type-back" onClick={() => setTypeCat(null)}>‹ All categories</div>
              )}
              {filteredTypes.map(t => (
                <div
                  key={t.value}
                  className={`trigger-type-option ${t.value === effectiveTypeValue ? 'selected' : ''}`}
                  onClick={() => { onChange({ ...trigger, type: t.value }); setTypeOpen(false); }}
                >
                  {t.label}
                  {typeSearch && CATEGORY_OF[t.value] && <span style={{ float: 'right', opacity: 0.45, fontSize: '0.85em' }}>{CATEGORY_OF[t.value].label.replace(/^\S+\s/, '')}</span>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      {renderParams()}
      {showFirePercent && trigger.type !== 'capacity_inrange' && (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', whiteSpace: 'nowrap' }}
          title="Fire% — hold the sequence here until capacity reaches this exact % (inside the range), then fire and continue. Leave blank to fire in turn as soon as the sequence reaches this trigger.">
          <span style={{ opacity: 0.75, fontWeight: 600 }}>Fire @</span>
          <input type="number" min="0" max={firePercentMax} value={trigger.firePercent ?? ''}
            onChange={(e) => update('firePercent', e.target.value === '' ? '' : Math.max(0, Math.min(firePercentMax, parseInt(e.target.value, 10) || 0)))}
            placeholder="blank = in turn" style={{ width: '120px' }} />
          <span style={{ opacity: 0.75 }}>%</span>
        </label>
      )}
      {onDuplicate && <button type="button" className="btn-remove" onClick={onDuplicate} title="Duplicate this trigger">⧉</button>}
      {onMoveUp && <button type="button" className="btn-remove" onClick={onMoveUp} title="Move up">↑</button>}
      {onMoveDown && <button type="button" className="btn-remove" onClick={onMoveDown} title="Move down">↓</button>}
      {!hideRemove && <button type="button" className="btn-remove" onClick={onRemove}>−</button>}
    </div>
    {trigger.type === 'capacity_inrange' && (
      <div className="capacity-inrange-block" style={{ marginLeft: 28, borderLeft: '2px solid var(--border-color, #444)', paddingLeft: 10, marginTop: 2, marginBottom: 6 }}>
        {kids.length === 0 && <div className="section-hint" style={{ margin: '2px 0 6px' }}>Actions here run only when capacity is {trigger.min ?? 0}–{trigger.max ?? 200}%.</div>}
        {kids.map((k, i) => (
          <TriggerRow key={k.id || i} trigger={k} onChange={(u) => updKid(i, u)} onRemove={() => rmKid(i)}
            onMoveUp={i > 0 ? () => { const a = [...kids]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; setKids(a); } : undefined}
            onMoveDown={i < kids.length - 1 ? () => { const a = [...kids]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; setKids(a); } : undefined}
            onDuplicate={() => { const c = JSON.parse(JSON.stringify(k)); c.id = `trg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`; setKids([...kids.slice(0, i + 1), c, ...kids.slice(i + 1)]); }}
            {...childProps} />
        ))}
        <button type="button" className="btn btn-sm btn-secondary" onClick={addKid}>+ Action (in {trigger.min ?? 0}–{trigger.max ?? 200}%)</button>
      </div>
    )}
    </>
  );
}

export default TriggerRow;
