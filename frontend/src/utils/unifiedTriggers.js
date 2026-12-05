// Unified "who / by" actions. Every action that touches a person picks them with the SAME dropdown:
//   who (target) — 'player' | 'base' | <member id> | 'all' | 'all_chars' | 'random' | '[SelectedChar]' | '[CharVar:x]'
//   by  (actor)  — '' (the story decides) | 'player' | 'base' | <member id> | 'story' | legacy free text
// The old player/char twin actions (pump_on vs char_inflate_start, set_player_capacity vs
// char_capacity, eight desire setters, …) are shown as one action each; saved triggers using the
// old types are converted when rendered and keep executing on the backend either way.

export const UNIFIED_TYPES = ['pump', 'set_capacity', 'set_burst', 'set_disposition', 'attribute', 'pump_connected', 'story_device'];

export const DISPOSITION_FIELDS = [
  { value: 'inflateDesire', label: 'Inflate desire' },
  { value: 'popDesire', label: 'Pop desire' },
  { value: 'inflateOthers', label: 'Desire to inflate others' },
  { value: 'popOthers', label: 'Desire to pop others' },
];

const charWho = (tm) => (!tm ? 'base' : tm);
const DISP_FROM_TYPE = {
  set_char_inflate_desire: ['base', 'inflateDesire'], set_persona_inflate_desire: ['player', 'inflateDesire'],
  set_char_pop_desire: ['base', 'popDesire'], set_persona_pop_desire: ['player', 'popDesire'],
  set_char_desire_inflate_others: ['base', 'inflateOthers'], set_persona_inflate_others: ['player', 'inflateOthers'],
  set_char_desire_pop_others: ['base', 'popOthers'], set_persona_pop_others: ['player', 'popOthers'],
};

// Legacy trigger → unified shape (same object when it isn't a legacy twin).
export function toUnified(t) {
  if (!t || !t.type) return t;
  const keep = (extra) => {
    const { type, targetMember, target, ...rest } = t; // eslint-disable-line no-unused-vars
    return { ...rest, ...extra };
  };
  switch (t.type) {
    case 'pump_on': return keep({ type: 'pump', state: 'on', who: 'player' });
    case 'pump_off': return keep({ type: 'pump', state: 'off', who: 'player' });
    case 'char_inflate_start': return keep({ type: 'pump', state: 'on', who: charWho(t.targetMember) });
    case 'char_inflate_stop': return keep({ type: 'pump', state: 'off', who: charWho(t.targetMember) });
    case 'set_player_capacity': return keep({ type: 'set_capacity', who: 'player', operation: 'set' });
    case 'set_char_capacity': return keep({ type: 'set_capacity', who: 'base', operation: 'set' });
    case 'char_capacity': return keep({ type: 'set_capacity', who: charWho(t.targetMember), operation: t.operation || 'set' });
    case 'set_player_burst': return keep({ type: 'set_burst', who: 'player' });
    case 'set_char_burst': return keep({ type: 'set_burst', who: 'base' });
    case 'set_attribute': return keep({ type: 'attribute', mode: 'set', who: charWho(t.targetMember) });
    case 'nudge_attribute': return keep({ type: 'attribute', mode: 'nudge', who: charWho(t.targetMember) });
    case 'set_persona_attribute': return keep({ type: 'attribute', mode: 'set', who: 'player' });
    case 'nudge_persona_attribute': return keep({ type: 'attribute', mode: 'nudge', who: 'player' });
    case 'player_pump_ready': return keep({ type: 'pump_connected', who: 'player' });
    case 'char_pump_ready': return keep({ type: 'pump_connected', who: 'base' });
    case 'groupmem_pump_ready': return keep({ type: 'pump_connected', who: charWho(t.targetMember) });
    case 'use_story_device': return keep({ type: 'story_device', state: 'on', who: t.target === 'player' ? 'player' : charWho(t.targetMember) });
    case 'remove_story_device': return keep({ type: 'story_device', state: 'off', who: t.target === 'player' ? 'player' : charWho(t.targetMember) });
    default:
      if (DISP_FROM_TYPE[t.type]) { const [who, field] = DISP_FROM_TYPE[t.type]; return keep({ type: 'set_disposition', who, field }); }
      // set_scene_state keeps its type; it gains the same who picker.
      if (t.type === 'set_scene_state' && !t.who) return { ...t, who: t.target === 'player' ? 'player' : charWho(t.targetMember) };
      return t;
  }
}

// Options for the who / by dropdown. members[0] is the base character on group cards; single cards
// pass no members, so the character is just "Character".
export function whoOptions(members, { multi = false, actor = false, pumpableOnly = false } = {}) {
  const list = Array.isArray(members) ? members : [];
  const opts = [];
  if (actor) opts.push({ value: '', label: 'Story decides' });
  opts.push({ value: 'player', label: 'Player' });
  if (list.length > 1) {
    list.forEach((m, i) => {
      if (pumpableOnly && i > 0 && !m?.isPumpable) return;
      opts.push({ value: i === 0 ? 'base' : (m.id || m.name), label: m.name || `Character ${i + 1}` });
    });
  } else opts.push({ value: 'base', label: list[0]?.name || 'Character' });
  if (actor) opts.push({ value: 'story', label: 'Story character' });
  if (multi) {
    opts.push({ value: 'all', label: 'Everyone' });
    if (list.length > 1) opts.push({ value: 'all_chars', label: 'All characters' });
    opts.push({ value: 'random', label: 'Random person' });
  }
  opts.push({ value: '[SelectedChar]', label: 'Selected member ([SelectedChar])' });
  return opts;
}
