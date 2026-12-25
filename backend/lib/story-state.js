/** Small story-state rules shared by the main chat and campaigns. */

// How someone feels about the player overall, coldest to warmest. '' = not established yet.
const ATTITUDES = ['hostile', 'wary', 'neutral', 'warming', 'fond', 'devoted'];
// One reply shifts it at most one step, however strongly the tracker model puts it.
function stepAttitude(cur, want) {
  const w = ATTITUDES.indexOf(String(want || '').trim().toLowerCase().split(/[\s,.;]/)[0]);
  if (w < 0) return cur || '';
  const c = ATTITUDES.indexOf(cur);
  const from = c < 0 ? ATTITUDES.indexOf('neutral') : c;
  if (w === from) return ATTITUDES[from];
  return ATTITUDES[from + (w > from ? 1 : -1)];
}

// Does this restraint keep them where they are? "wrists cuffed" doesn't; "strapped to the table" does.
const TIED = '(?:strapped|tied|bound|chained|cuffed|shackled|locked|buckled|belted|roped|pinned|fastened|secured|clamped|suspended|restrained|held)';
const OWN_BODY = '(?:(?:her|his|their|your|its|own) (?:own )?)?(?:sides?|thighs?|waist|belt|neck|collar|chest|body|back|wrists?)\\b';
const HELD = new RegExp(`\\b${TIED}\\b[^,;.]*?\\b(?:down|(?:to|onto|into|on|against|under|between|from)(?! (?:the |a )?${OWN_BODY}))\\b`, 'i');
const LEGS = /\b(ankles?|legs?|feet|knees|hog-?tied|spread-?eagled?|immobili[sz]ed|stocks|pillory|caged?|mummified|can(?:'|no)t (?:move|walk))\b/i;
const isPinned = (restraint) => { const t = String(restraint || ''); return !!t && (HELD.test(t) || LEGS.test(t)); };

module.exports = { ATTITUDES, stepAttitude, isPinned };
