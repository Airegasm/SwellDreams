// Factory templates for Beats & Events — "+ From template" in the editor copies one in (fresh ids,
// fully editable). Text uses [Char] / [Player] macros so it fits any card.
const rid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const W = (from, to, steer, body = 'player') => ({ id: rid('bt'), label: '', body, mode: 'while', from, to, steer, when: '' });
const AT = (at, steer, extra = {}) => ({ id: rid('bt'), label: '', body: 'player', mode: 'at', at, chance: 100, repeat: false, steer, steerReplies: 3, eventId: '', when: '', ...extra });

export const BEAT_TEMPLATES = [
  { id: 'gentle', name: 'Gentle build', make: () => [
    W(0, 20, '[Char] is unhurried and curious, keeping things light while [Player] gets used to the feeling.'),
    W(21, 50, 'The fullness is noticeable now; [Char] pays close attention to [Player] and comments on small changes.'),
    W(51, 80, '[Player] is tight and round; [Char] is warm and reassuring but keeps going.'),
    W(81, 110, '[Player] is close to their limit; [Char] slows right down and is very careful.'),
    AT(50, '[Char] pauses to check in properly on how [Player] feels, then decides whether to continue.'),
  ] },
  { id: 'tease', name: 'Teasing escalation', make: () => [
    W(0, 30, '[Char] teases lightly — little jokes about what is about to happen.'),
    W(31, 70, '[Char] teases more boldly about how [Player] looks and how much more is coming.'),
    W(71, 110, '[Char] is merciless with the teasing, making [Player] acknowledge how big they have become.'),
    AT(30, '[Char] notices the first visible bump and points it out with delight.'),
    AT(60, '[Char] makes [Player] look down at themselves and describe what they see.'),
    AT(90, '[Char] asks [Player] if they want to stop — and teases them whatever they answer.'),
  ] },
  { id: 'clinical', name: 'Clinical procedure', make: () => [
    W(0, 40, '[Char] is professional and detached, explaining each step as if to a patient.'),
    W(41, 80, '[Char] takes measurements and notes, unmoved by [Player]\'s reactions.'),
    W(81, 110, '[Char] monitors closely, deciding coolly whether the procedure continues.'),
    AT(25, '[Char] records the first measurement out loud.'),
    AT(50, '[Char] announces the rate will be increased for the next phase.'),
    AT(75, '[Char] gives a formal warning about the remaining capacity.'),
    AT(95, '[Char] makes a clinical decision about whether to stop or proceed.'),
  ] },
  { id: 'punish', name: 'Punishment', make: () => [
    W(0, 30, '[Char] is stern and lists exactly why [Player] is being punished.'),
    W(31, 70, '[Char] is strict and unsympathetic; complaints only earn more.'),
    W(71, 110, '[Char] demands an apology and decides whether [Player] has learned their lesson.'),
    AT(40, '[Char] reminds [Player] that every protest makes this last longer.'),
    AT(80, '[Char] makes [Player] say what they did wrong before anything changes.'),
  ] },
];

const opt = (short, text) => ({ id: rid('op'), short, text });
export const EVENT_TEMPLATES = [
  { id: 'next-move', name: "Character's next move", make: () => ({ id: rid('ev'), name: "Character's next move", steer: { text: '', replies: 3 },
    direction: { pick: 'char', by: 'base', count: 1, replies: 3, options: [
      opt('Turn it up', '[Char] decides gentle isn\'t enough and pushes things harder.'),
      opt('Tease', '[Char] pauses to tease [Player] about how they look and feel.'),
      opt('Ease off', '[Char] eases off for a moment to let [Player] catch their breath.'),
      opt('Check in', '[Char] checks in seriously on how [Player] is coping.'),
      opt('Change things up', '[Char] changes position or approach to keep [Player] guessing.'),
    ] } }) },
  { id: 'device-moment', name: 'Random device moment', make: () => ({ id: rid('ev'), name: 'Random device moment', steer: { text: '', replies: 3 },
    direction: { pick: 'off', replies: 3, options: [] }, devicePick: { pick: 'random', on: 'player', by: '[Char]', replies: 3, deviceIds: [] } }) },
  { id: 'player-pace', name: 'Player sets the pace', make: () => ({ id: rid('ev'), name: 'Player sets the pace', steer: { text: '', replies: 3 },
    direction: { pick: 'player', replies: 3, options: [
      opt('Faster', '[Player] asks for it faster, and [Char] obliges.'),
      opt('Steady', '[Player] wants it slow and steady; [Char] keeps an even pace.'),
      opt('Slower', '[Player] asks to slow down; [Char] eases back.'),
      opt('Pause', '[Player] asks for a short pause; [Char] stops for a moment.'),
    ] } }) },
];
