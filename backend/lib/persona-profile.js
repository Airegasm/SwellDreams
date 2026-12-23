// Persona profile: one place that knows what a persona's fields mean and how they're told to the
// model. Used by regular chat, the welcome message, event/action messages and Zones, so a hard limit
// or an appearance edit reaches every prompt the same way.

const lines1 = (t) => String(t || '').split('\n').map(x => x.replace(/^[-*•\s]+/, '').trim()).filter(Boolean);
const trim = (t) => String(t || '').trim();
// End a sentence once: "freckles." stays, "freckles" gets a period.
const sentence = (t) => { const s = trim(t); return !s || /[.!?…"”)]$/.test(s) ? s : `${s}.`; };

// Append b to a unless a already says it (so re-running the merge never duplicates).
function mergeText(a, b) {
  const x = trim(a), y = trim(b);
  if (!y) return x;
  if (!x) return y;
  return x.toLowerCase().includes(y.toLowerCase()) ? x : `${x}\n${y}`;
}

// Fields from systems that are gone (checkpoints, flows, response context, per-persona volume).
const RETIRED = ['responseContext', 'volumeAt100', 'checkpoints', 'characterCheckpoints', 'checkpointTriggers', 'assignedFlows'];

// Old → current shape, applied whenever a persona is read. Non-destructive to meaning:
// - "Body" (bodyProfile) folds into Appearance — they described the same thing twice.
// - "Additional Notes" (relationshipWithInflation) becomes Background — it was holding who the
//   player is, but was sent to the model as "inflation context".
// The next save writes the new shape; reading twice gives the same result.
function normalizePersona(p) {
  if (!p || typeof p !== 'object') return p;
  const out = { ...p };
  if (trim(p.bodyProfile)) out.appearance = mergeText(p.appearance, p.bodyProfile);
  delete out.bodyProfile;
  if (trim(p.relationshipWithInflation)) out.background = mergeText(p.background, p.relationshipWithInflation);
  delete out.relationshipWithInflation;
  for (const k of RETIRED) delete out[k];
  return out;
}

// The "About <player>" block. opts:
//   limitsWaived — the card ignores the player's limits (soft/hard left out)
//   limitsOnly   — only the limits (lean prompts such as instructors)
//   skipLook     — leave out appearance/background (Zones keep their own editable copy of those)
function aboutBlock(p, name, sub = (t) => t, opts = {}) {
  if (!p) return '';
  const who = name || p.displayName || 'the player';
  const s = (t) => trim(sub(trim(t)));
  const out = [];
  if (!opts.limitsOnly) {
    if (!opts.skipLook) {
      const look = s(p.appearance);
      if (look) out.push(`${who}'s appearance: ${sentence(look)}`);
      if (trim(p.background)) out.push(`${who}'s background: ${sentence(s(p.background))}`);
    }
    if (p.bellyShape) out.push(`As ${who}'s belly fills, it ${p.bellyShape}.`);
    if (trim(p.callMe)) out.push(`Characters address ${who} as: ${sentence(s(p.callMe))}`);
    if (trim(p.avoidNames)) out.push(`Never call ${who}: ${sentence(s(p.avoidNames))}`);
    const likes = lines1(p.likes);
    if (likes.length) out.push(`${who} enjoys (lean into these when it fits): ${likes.map(s).join('; ')}.`);
  }
  if (!opts.limitsWaived) {
    const soft = lines1(p.softLimits), hard = lines1(p.hardLimits);
    if (soft.length) out.push(`Soft limits (only with build-up and clear in-story consent): ${soft.map(s).join('; ')}.`);
    if (hard.length) out.push(`HARD LIMITS — these NEVER happen to ${who}, no matter what any character wants or the story suggests: ${hard.map(s).join('; ')}.`);
  }
  if (!out.length) return '';
  return `\n=== ABOUT ${String(who).toUpperCase()} (always true) ===\n${out.join('\n')}\n=== END ===\n`;
}

// How the player talks: the Voice instruction plus up to 5 example lines.
function voiceBlock(p, name, sub = (t) => t) {
  if (!p) return '';
  const who = name || p.displayName || 'the player';
  const parts = [];
  if (trim(p.hardInstruct)) parts.push(`${who}'s voice: ${sentence(trim(sub(p.hardInstruct)))}`);
  const vx = lines1(p.voiceExamples).slice(0, 5);
  if (vx.length) parts.push(`How ${who} talks (examples — match this voice, don't copy them):\n${vx.map(x => `- ${trim(sub(x))}`).join('\n')}`);
  return parts.length ? `\n${parts.join('\n')}\n` : '';
}

module.exports = { normalizePersona, aboutBlock, voiceBlock, mergeText, lines1 };
