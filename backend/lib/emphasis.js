/**
 * Asterisks mean *actions*, nothing else. Models also use them markdown-style for stress ("I'm *so*
 * ready", "a wet **squelch**", "*It's *delicious*.*"), which breaks the action spans around them.
 * emphasisToTags() turns those into <b>…</b>, which the chat renders as bold.
 */
const words = (s) => s.trim().split(/\s+/).length;
// Short starred runs that really are actions, even inside a quote: "Well *sighs* okay".
const ACTION = /^(?:(?:she|he|they|i)\s|(?:[a-z]+ly\s+)?(?:giggl|laugh|sigh|moan|groan|gasp|whimper|grunt|chuckl|gulp|swallow|sniff|sob|cough|hiccup|burp|belch|smil|grin|smirk|wink|blush|nod|shrug|pant|gurgl|squeal|squeak|whin|purr|yawn|pause|wince|shiver|shudder|snicker|snort|hum|cri|cry|bit|lick|lean|look|glanc|point|pat|rub|pok|squeez|stare|wave|kiss|hug|clear|roll|tilt|shake|take|pull|push|grab|reach|step|turn)(?:e?s|ing)\b)/i;
const bold = (s) => `<b>${s}</b>`;

function fixLine(line) {
  if (!line.includes('*') || /^\s*\*\s/.test(line)) return line;
  let t = line;
  // **strong** / ***strong***: a whole starred sentence is an action, anything shorter is stress.
  t = t.replace(/\*{2,3}([^*\n]+?)\*{2,3}/g, (m, x, at) => {
    const alone = !t.slice(0, at).trim() && !t.slice(at + m.length).trim();
    return words(x) > 6 || (alone && !/"/.test(x) && words(x) > 2) ? `*${x.trim()}*` : bold(x.trim());
  });
  // "*a loud, wet* <b>squelch</b>. *Clear…*": the action was closed and reopened around the word.
  t = t.replace(/(\S)\*(\s+<b>[^<\n]*<\/b>[.,!?;:…—-]*\s+)\*(?=\S)/g, '$1$2');
  t = t.replace(/(\S)\*(\s+<b>[^<\n]*<\/b>[.,!?;:…]*)\s*$/, (m, a, b) => `${a}${b}*`);
  const even = (t.match(/"/g) || []).length % 2 === 0; // unpaired quotes: can't tell speech from action
  let out = ''; let i = 0; let inQuote = false; let inAction = false;
  while (i < t.length) {
    const ch = t[i];
    if (ch === '"' || ch === '“' || ch === '”') { inQuote = ch === '“' ? true : ch === '”' ? false : !inQuote; out += ch; i++; continue; }
    if (ch !== '*') { out += ch; i++; continue; }
    const run = (t.slice(i).match(/^\*([^\s*"“”](?:[^*"“”\n]*[^\s*"“”])?)\*/) || [])[1];
    const before = t[i - 1] || ''; const after = run ? t[i + run.length + 2] || '' : '';
    const opens = run && !/[\w*.,!?]/.test(before) && !/[\w*]/.test(after) && words(run) <= 4;
    let stress = false;
    if (opens && inQuote && !inAction) stress = even && !ACTION.test(run);
    // Inside an action: only when the action's own closing star still follows.
    else if (opens && inAction) stress = /^\s|^$/.test(before) && /^[^*"“”\n]*[^\s*"“”]\*(?!\w)/.test(t.slice(i + run.length + 2)) || (/\s/.test(before) && /^[.,!?…]*\*(?!\w)/.test(t.slice(i + run.length + 2)));
    // Bare prose: a lowercase word or two in mid-sentence ("she felt *really* full").
    else if (opens && !inQuote) stress = words(run) <= 2 && /[a-z,] $/.test(t.slice(0, i)) && /^[.,!?;…]*(\s+[a-z]|\s*$)/.test(t.slice(i + run.length + 2)) && /^[a-z]/.test(run) && !ACTION.test(run);
    if (stress) { out += bold(run); i += run.length + 2; continue; }
    if (!inQuote || inAction) inAction = !inAction;
    out += ch; i++;
  }
  return out;
}

const emphasisToTags = (text) => (typeof text === 'string' && text.includes('*') ? text.split('\n').map(fixLine).join('\n') : text);

// The matching prompt line.
const EMPHASIS_RULE = 'Asterisks are ONLY for actions. To stress a word, write <b>word</b>, never *word* or **word**.';

module.exports = { emphasisToTags, EMPHASIS_RULE };
