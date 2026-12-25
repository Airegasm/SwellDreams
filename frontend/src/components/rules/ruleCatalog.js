// Story Rules — catalog of WHEN types and DO steps: labels, icons, colors, defaults and plain-language
// summaries. One source of truth for the editor (the engine lives in backend/services/rules-engine.js).

export const uid = (p = 'r') => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

// ---------------------------------------------------------------- WHEN
export const WHEN_GROUPS = [
  { id: 'timeline', label: 'Timeline', hint: 'Capacity-driven' },
  { id: 'start', label: 'Session', hint: 'When the scene opens' },
  { id: 'talk', label: 'Conversation', hint: 'What is said, each reply' },
  { id: 'buttons', label: 'Buttons', hint: 'Pressed by the player' },
  { id: 'called', label: 'Moments', hint: 'Run by other rules' },
  { id: 'other', label: 'Conditions & items', hint: 'Variables, story items' },
];

export const WHEN_TYPES = [
  { type: 'capacity_reaches', group: 'timeline', icon: 'target', label: 'Capacity reaches', hint: 'Fires when someone\'s capacity crosses a point',
    make: () => ({ type: 'capacity_reaches', who: 'player', percent: 50, direction: 'up' }) },
  { type: 'capacity_within', group: 'timeline', icon: 'range', label: 'Capacity is within', hint: 'Steers the story the whole time capacity is in a range',
    make: () => ({ type: 'capacity_within', who: 'player', from: 0, to: 25 }) },
  { type: 'session_start', group: 'start', icon: 'play', label: 'Session starts', hint: 'Right after the greeting',
    make: () => ({ type: 'session_start' }) },
  { type: 'player_says', group: 'talk', icon: 'chat', label: 'Player says…', hint: 'A keyword in the player\'s message',
    make: () => ({ type: 'player_says', keywords: '', wholeWords: true }) },
  { type: 'character_says', group: 'talk', icon: 'chat', label: 'Character says…', hint: 'A keyword in a character reply',
    make: () => ({ type: 'character_says', keywords: '' }) },
  { type: 'each_reply', group: 'talk', icon: 'dice', label: 'Random, each reply', hint: 'A chance on every reply (set it in Only if)',
    make: () => ({ type: 'each_reply' }) },
  { type: 'every_n_replies', group: 'talk', icon: 'clock', label: 'Every few replies', hint: 'On a fixed rhythm',
    make: () => ({ type: 'every_n_replies', n: 5, offset: 0 }) },
  { type: 'button', group: 'buttons', icon: 'tap', label: 'Button pressed', hint: 'Shows a button in the chat action bar',
    make: () => ({ type: 'button' }) },
  { type: 'called', group: 'called', icon: 'bolt', label: 'Run by another rule', hint: 'A reusable moment — run it from a step, choice or button',
    make: () => ({ type: 'called' }) },
  { type: 'condition_true', group: 'other', icon: 'check', label: 'Condition becomes true', hint: 'e.g. a variable reaches a value',
    make: () => ({ type: 'condition_true', condition: '' }) },
  { type: 'item_used', group: 'other', icon: 'item', label: 'Story item used', hint: 'Put on or taken off',
    make: () => ({ type: 'item_used', item: '', state: 'on' }) },
];
export const whenMeta = (t) => WHEN_TYPES.find(w => w.type === t) || WHEN_TYPES[0];

// ---------------------------------------------------------------- DO
export const STEP_GROUPS = [
  { id: 'story', label: 'Story', color: '#8b5cf6' },
  { id: 'player', label: 'Player', color: '#0ea5e9' },
  { id: 'body', label: 'Body & pumps', color: '#e94560' },
  { id: 'world', label: 'Devices & media', color: '#f59e0b' },
  { id: 'data', label: 'Data & settings', color: '#10b981' },
  { id: 'flow', label: 'Flow', color: '#64748b' },
];
export const groupColor = (g) => STEP_GROUPS.find(x => x.id === g)?.color || '#64748b';

export const STEP_TYPES = [
  // Story
  { type: 'direct', group: 'story', icon: 'compass', label: 'Direct the story', hint: 'A direction the replies follow for a while',
    make: () => ({ type: 'direct', text: '', replies: 3, ending: '' }) },
  { type: 'message', group: 'story', icon: 'chat', label: 'Message', hint: 'A character, the player, the narrator — or a toast',
    make: () => ({ type: 'message', from: 'character', mode: 'ai', text: '' }) },
  { type: 'run', group: 'story', icon: 'bolt', label: 'Run a rule', hint: 'Run another rule here (a sub-tree)',
    make: () => ({ type: 'run', rule: '', stopOthers: false }) },
  // Player
  { type: 'ask', group: 'player', icon: 'question', label: 'Ask the player', hint: 'Options, a word, numbers, a person, a game',
    make: () => ({ type: 'ask', mode: 'options', prompt: '', decider: 'player', mandatory: false,
      options: [{ id: uid('o'), label: '', text: '', do: [] }, { id: uid('o'), label: '', text: '', do: [] }] }) },
  { type: 'wait', group: 'player', icon: 'pause', label: 'Wait', hint: 'Until capacity, replies, seconds, », words…',
    make: () => ({ type: 'wait', until: 'replies', n: 1 }) },
  // Body
  { type: 'pump', group: 'body', icon: 'pump', label: 'Pump', hint: 'On, off, for a time, until a %, manual squeezes',
    make: () => ({ type: 'pump', who: 'player', state: 'on', by: '', forMode: 'open' }) },
  { type: 'capacity', group: 'body', icon: 'gauge', label: 'Capacity', hint: 'Set, raise or lower — or the burst limit',
    make: () => ({ type: 'capacity', who: 'player', op: 'inc', value: 10 }) },
  { type: 'scene', group: 'body', icon: 'scene', label: 'Scene', hint: 'Emotion, outfit, restraint, nozzle, pump device…',
    make: () => ({ type: 'scene', who: 'player', field: 'emotion', value: 'nervous' }) },
  { type: 'item', group: 'body', icon: 'item', label: 'Story item', hint: 'Put an item on or take it off',
    make: () => ({ type: 'item', who: 'player', state: 'on', item: '', by: '' }) },
  { type: 'character', group: 'body', icon: 'person', label: 'Traits & desires', hint: 'Change a trait or a desire',
    make: () => ({ type: 'character', who: 'base', what: 'trait', trait: 'dominant', mode: 'nudge', value: 10 }) },
  // World
  { type: 'device', group: 'world', icon: 'plug', label: 'Device', hint: 'A real device on, off or cycling',
    make: () => ({ type: 'device', device: '', action: 'on', seconds: '' }) },
  { type: 'media', group: 'world', icon: 'image', label: 'Media', hint: 'Show an image, play video or audio',
    make: () => ({ type: 'media', kind: 'image', tag: '' }) },
  // Data
  { type: 'variable', group: 'data', icon: 'variable', label: 'Variable', hint: 'Set, add, subtract or roll a number',
    make: () => ({ type: 'variable', name: '', op: 'set', value: '' }) },
  { type: 'toggle', group: 'data', icon: 'toggle', label: 'Turn on / off', hint: 'A rule, button, library or dictionary entry',
    make: () => ({ type: 'toggle', target: 'rule', ref: '', on: false }) },
  { type: 'setting', group: 'data', icon: 'gear', label: 'Card setting', hint: 'Auto reply, AI device control, skin',
    make: () => ({ type: 'setting', setting: 'auto_reply', value: 'on' }) },
  // Flow
  { type: 'if', group: 'flow', icon: 'branch', label: 'If / else', hint: 'Do different things depending on a condition',
    make: () => ({ type: 'if', branches: [{ id: uid('b'), when: '', do: [] }], else: [] }) },
  { type: 'random', group: 'flow', icon: 'dice', label: 'Random', hint: 'One of several, or a chance',
    make: () => ({ type: 'random', mode: 'one', options: [{ id: uid('b'), weight: 1, do: [] }, { id: uid('b'), weight: 1, do: [] }], chance: 50, do: [] }) },
  { type: 'repeat', group: 'flow', icon: 'repeat', label: 'Repeat', hint: 'N times, or while a condition holds',
    make: () => ({ type: 'repeat', mode: 'times', times: 2, whileCond: '', do: [] }) },
  { type: 'stop', group: 'flow', icon: 'stop', label: 'Stop', hint: 'End this rule here',
    make: () => ({ type: 'stop' }) },
];
export const stepMeta = (t) => STEP_TYPES.find(s => s.type === t) || { type: t, group: 'flow', icon: 'dot', label: t, hint: '' };
export const newStep = (type) => ({ id: uid('s'), ...stepMeta(type).make() });

// ---------------------------------------------------------------- option lists
export const ASK_MODES = [
  { value: 'options', label: 'Pick an option' },
  { value: 'multi', label: 'Pick several' },
  { value: 'words', label: 'Say a word' },
  { value: 'input', label: 'Enter values' },
  { value: 'person', label: 'Pick a person' },
  { value: 'game', label: 'Play a game' },
  { value: 'ai_options', label: 'AI suggests options' },
];
export const WAIT_UNTIL = [
  { value: 'replies', label: 'Replies' },
  { value: 'seconds', label: 'Seconds' },
  { value: 'capacity', label: 'Capacity' },
  { value: 'next', label: '» pressed' },
  { value: 'words', label: 'Player says' },
  { value: 'condition', label: 'Condition' },
];
export const MESSAGE_FROM = [
  { value: 'character', label: 'Character' },
  { value: 'member', label: 'Group member' },
  { value: 'player', label: 'Player' },
  { value: 'narrator', label: 'Narrator' },
  { value: 'toast', label: 'Toast' },
];
export const PUMP_STATES = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
  { value: 'manual', label: 'Manual pumps' },
  { value: 'release', label: 'Until Release' },
  { value: 'disable', label: 'Disable' },
  { value: 'enable', label: 'Enable' },
];
export const SCENE_FIELDS = [
  { value: 'emotion', label: 'Emotion' },
  { value: 'outfit', label: 'Outfit' },
  { value: 'restraint', label: 'Restraint' },
  { value: 'pose', label: 'Position' },
  { value: 'activity', label: 'Doing' },
  { value: 'attitude', label: 'Attitude to player' },
  { value: 'nozzle', label: 'Nozzle' },
  { value: 'pumpDevice', label: 'Pump device' },
  { value: 'pumpFluid', label: 'Fluid' },
  { value: 'pumpOperator', label: 'Pump worked by' },
  { value: 'painTolerance', label: 'Pain tolerance' },
  { value: 'canInflate', label: 'Can be inflated' },
  { value: 'gauge', label: 'Readable gauge' },
  { value: 'muted', label: 'Muted (group member)' },
];
export const TRAITS = ['dominant', 'submissive', 'sadistic', 'psychopathic', 'sensual', 'sexual'];
export const DESIRES = [
  { value: 'inflateDesire', label: 'Desire to be inflated' },
  { value: 'popDesire', label: 'Desire to be popped' },
  { value: 'inflateOthers', label: 'Desire to inflate others' },
  { value: 'popOthers', label: 'Desire to pop others' },
];

// ---------------------------------------------------------------- summaries
const q = (t, n = 60) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

export function whoName(key, people) {
  if (key === 'any') return 'anyone';
  if (key === 'all') return 'everyone';
  if (key === 'all_chars') return 'every character';
  if (key === 'random') return 'someone random';
  return people.find(p => p.key === key)?.name || (key === 'player' ? 'Player' : key || 'Player');
}

export function summarizeWhen(w, people = []) {
  if (!w) return '';
  switch (w.type) {
    case 'capacity_reaches': return `${whoName(w.who, people)} ${w.direction === 'down' ? 'drops to' : 'reaches'} ${w.percent ?? 0}%${w.percentAlt !== '' && w.percentAlt != null ? ` or ${w.percentAlt}% (one, at random)` : ''}`;
    case 'capacity_within': return `${whoName(w.who, people)} is at ${w.from ?? 0}–${w.to ?? 100}%`;
    case 'session_start': return 'The session starts';
    case 'player_says': return w.keywords ? `Player says “${q(w.keywords, 40)}”` : 'Player says… (no keywords yet)';
    case 'character_says': return w.keywords ? `A character says “${q(w.keywords, 40)}”` : 'Character says… (no keywords yet)';
    case 'each_reply': return 'Each reply (random chance)';
    case 'every_n_replies': return `Every ${w.n || 1} replies`;
    case 'button': return 'Button pressed';
    case 'called': return 'Run by another rule';
    case 'condition_true': return w.condition ? `When ${q(w.condition, 40)}` : 'Condition becomes true';
    case 'item_used': return `Story item ${w.state === 'off' ? 'taken off' : 'put on'}`;
    default: return w.type;
  }
}

export function summarizeStep(s, people = [], rules = []) {
  if (!s) return '';
  const who = whoName(s.who, people);
  switch (s.type) {
    case 'direct': return s.text ? `“${q(s.text)}” · ${s.replies || 3} replies` : 'No direction written yet';
    case 'message': {
      const from = { character: 'Character', member: whoName(s.member, people), player: 'Player', narrator: 'Narrator', toast: 'Toast' }[s.from || 'character'];
      return s.text ? `${from}${s.from === 'toast' ? '' : s.mode === 'exact' ? ' (exactly)' : ' (AI)'}: “${q(s.text, 48)}”` : `${from}: (empty)`;
    }
    case 'ask': {
      const m = ASK_MODES.find(x => x.value === (s.mode || 'options'))?.label || s.mode;
      const by = s.decider && s.decider !== 'player' ? ` · ${s.decider === 'random' ? 'random pick' : 'character decides'}` : '';
      return `${m}${s.prompt ? `: “${q(s.prompt, 40)}”` : ''}${by}${s.mandatory ? ' · mandatory' : ''}`;
    }
    case 'wait': {
      switch (s.until) {
        case 'seconds': return `${s.n || 1} seconds`;
        case 'capacity': return `Until ${whoName(s.who, people)} ${s.direction === 'down' ? 'drops to' : 'reaches'} ${s.percent || 0}%`;
        case 'next': return 'Until the player presses »';
        case 'words': return `Until the player says “${q(s.words, 30)}”`;
        case 'condition': return `Until ${q(s.condition, 40)}`;
        default: return `${s.n || 1} repl${Number(s.n) === 1 ? 'y' : 'ies'}`;
      }
    }
    case 'run': return s.rule ? `Run “${rules.find(r => r.id === s.rule)?.name || s.rule}”${s.stopOthers ? ' · stop others' : ''}` : 'Pick a rule';
    case 'toggle': return `Turn ${s.on ? 'on' : 'off'} ${s.target === 'rule' ? `“${rules.find(r => r.id === s.ref)?.name || s.ref || '…'}”` : `${s.target} entry`}`;
    case 'stop': return 'End this rule';
    case 'pump': {
      if (s.state === 'manual') return `${s.count || 1} ${s.device === 'bike' ? 'bike strokes' : 'bulb squeezes'} into ${who}`;
      if (s.state === 'release') return `${who}'s pump runs until Release is pressed`;
      if (s.state === 'disable' || s.state === 'enable') return `${s.state === 'disable' ? 'Disable' : 'Enable'} ${who}'s pump in the story`;
      const by = s.by ? ` · by ${whoName(s.by, people)}` : '';
      const dur = s.state !== 'off' && s.forMode === 'seconds' && s.seconds ? ` for ${s.seconds}s` : s.state !== 'off' && s.forMode === 'until' && s.untilPercent ? ` until ${s.untilPercent}%` : '';
      return `${who}'s pump ${s.state === 'off' ? 'off' : 'on'}${dur}${by}`;
    }
    case 'capacity': return s.op === 'burst' ? `${who}'s burst limit → ${s.value}%` : `${who} ${s.op === 'inc' ? '+' : s.op === 'dec' ? '−' : '='}${s.value}%`;
    case 'scene': return `${who}: ${SCENE_FIELDS.find(f => f.value === s.field)?.label || s.field} → ${q(String(s.value ?? ''), 30) || '(blank)'}`;
    case 'item': return `${s.state === 'off' ? 'Take off' : 'Put on'} ${s.itemName || 'an item'}${s.state === 'off' ? '' : ` · on ${who}`}`;
    case 'character': return s.what === 'desire' ? `${who}: ${DESIRES.find(d => d.value === s.field)?.label || 'desire'} → ${s.value}` : `${who}: ${s.trait} ${s.mode === 'nudge' ? (Number(s.value) >= 0 ? '+' : '') : '= '}${s.value}`;
    case 'device': return `${s.device || 'Device'} ${s.action === 'off' ? 'off' : s.action === 'cycle' ? 'cycling' : s.action === 'stop_cycle' ? 'stop cycling' : 'on'}${s.seconds ? ` · ${s.seconds}s` : ''}`;
    case 'media': return `${s.kind || 'image'}: ${s.tag || '(no tag)'}`;
    case 'variable': return s.op === 'random' ? `${s.name || '?'} = random ${s.min ?? 1}–${s.max ?? 6}` : `${s.name || '?'} ${s.op === 'inc' ? '+=' : s.op === 'dec' ? '−=' : '='} ${q(String(s.value ?? ''), 24)}`;
    case 'setting': return `${{ auto_reply: 'Auto reply', device_control: 'AI device control', skin: 'Skin' }[s.setting] || s.setting} → ${s.value}`;
    case 'if': return `${(s.branches || []).length} condition${(s.branches || []).length === 1 ? '' : 's'}${(s.else || []).length ? ' + else' : ''}`;
    case 'random': return s.mode === 'chance' ? `${s.chance || 0}% chance` : `One of ${(s.options || []).length}`;
    case 'repeat': return s.mode === 'while' ? `While ${q(s.whileCond, 30)}` : `${s.times || 1} times`;
    default: return '';
  }
}

export function summarizeOnlyIf(o = {}, when = {}) {
  const bits = [];
  const rep = o.repeat || (when.type === 'button' || when.type === 'called' ? 'always' : 'once');
  bits.push(rep === 'once' ? 'Once' : rep === 'times' ? `${o.times || 1}×` : 'Every time');
  if (o.chance != null && o.chance !== '' && Number(o.chance) < 100) bits.push(`${o.chance}%`);
  if (Number(o.cooldown) > 0) bits.push(`cooldown ${o.cooldown}`);
  if (String(o.condition || '').trim()) bits.push('if …');
  if ((o.greetings || []).length) bits.push(`${o.greetings.length} greeting${o.greetings.length > 1 ? 's' : ''}`);
  return bits.join(' · ');
}

export const newRule = (whenType = 'capacity_reaches', extra = {}) => ({
  id: uid('rule'), name: '', enabled: true, when: whenMeta(whenType).make(),
  onlyIf: { repeat: whenType === 'button' || whenType === 'called' || whenType === 'capacity_within' ? 'always' : 'once', chance: 100, cooldown: 0, condition: '', greetings: [] },
  do: [], ...(whenType === 'button' ? { button: { label: '', showWhen: '' } } : {}), ...extra,
});
