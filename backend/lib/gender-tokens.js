/**
 * Gender tokens — pronouns/gendered nouns stored as variables so a card follows whoever it's about.
 *
 *   [Gender:<form>]      → the PLAYER's form (active persona's pronouns)
 *   [CharGender:<form>]  → the CHARACTER's form (card gender, or the group member's)
 *
 * <form> is written in its neutral spelling and names the exact grammatical slot, so nothing has to be
 * guessed at resolve time ("her" alone could be "them" or "their"):
 *   they · them · their · theirs · themself · person · people · kid · kids · sex · partner · spouse
 *   ("[CharGender:their] belly" → "her belly" / "his belly" / "their belly").
 * A capitalised form ("[CharGender:They]") gives a capitalised word. Bare [Gender]/[CharGender]
 * (no form) still resolve, by reading the surrounding words (older hand-written cards use that).
 *
 * convertCardPronouns() is the import side: it rewrites a card's he/she/her/woman… into these tokens,
 * but only where it can tell WHO the word is about (see the rules there); anything unclear is left
 * exactly as written, which is always safe.
 */

const FORMS = {
  they: { male: 'he', female: 'she', neutral: 'they' },
  them: { male: 'him', female: 'her', neutral: 'them' },
  their: { male: 'his', female: 'her', neutral: 'their' },
  theirs: { male: 'his', female: 'hers', neutral: 'theirs' },
  themself: { male: 'himself', female: 'herself', neutral: 'themself' },
  person: { male: 'man', female: 'woman', neutral: 'person' },
  people: { male: 'men', female: 'women', neutral: 'people' },
  kid: { male: 'boy', female: 'girl', neutral: 'kid' },
  kids: { male: 'boys', female: 'girls', neutral: 'kids' },
  sex: { male: 'male', female: 'female', neutral: 'nonbinary' },
  partner: { male: 'boyfriend', female: 'girlfriend', neutral: 'partner' },
  spouse: { male: 'husband', female: 'wife', neutral: 'spouse' },
};

// 'male' | 'female' | 'neutral' from a card gender ("female") or persona pronouns ("she/her").
function genderKey(g) {
  const s = String(g || '').toLowerCase().trim();
  if (/^(male|man|m|he\b|he\/|him)/.test(s)) return 'male';
  if (/^(female|woman|f|she\b|she\/|her)/.test(s)) return 'female';
  return 'neutral';
}

const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);

// Bare-token fallback ("[Gender]" with no form): the words around it decide the slot. What follows
// says most: a verb → they ("she breathes"), nothing or a small word → them ("secure her to…"),
// anything else is a thing they have → their ("her stance").
const VERB_NEXT = /^(is|are|was|were|has|have|had|can|could|will|would|shall|should|might|may|must|does|did|do|isn't|wasn't|hasn't|hadn't|can't|couldn't|won't|wouldn't|doesn't|didn't|said|says|knew|felt|thought|got|gets|made|took|came|went|gave|kept|let|began|stood|sat|lay|saw|heard|held|told|found|left|ran|always|never|often|still|also|really|usually|sometimes|even|already|rarely|barely|clearly|finally|slowly|suddenly|almost)$/;
const S_NOUNS = /^(hands|eyes|legs|arms|feet|hips|breasts|lips|thighs|fingers|toes|knees|shoulders|wrists|ankles|clothes|guts|intestines|insides|sides|ribs|cheeks|muscles|nipples|nerves|panties|jeans|pants|shorts|leggings|glasses|shoes|boots|socks|friends|parents|words|moans|thoughts|feelings|limits|abs|nails|ears|teeth|curves|genitals|buttocks|glutes|abdominals|organs|bowels|desires|fantasies|secrets|needs|reactions|movements|breaths|things|belongings|(?:\w+(?:ness|ss|us)))$/;
const PREP_BEFORE = /\b(at|to|with|for|on|in|of|from|about|against|beside|behind|near|between|around|over|under|across|into|onto|inside|through|along|down|up|toward|towards|above|below|by)\s+$/i;
const CLAUSE_BEFORE = /(^|[.!?,;:—–*"“(-]\s*|\b(and|but|or|as|when|while|if|that|what|where|how|why|because|since|until|before|after|than|though|so|way|who|once|whenever|then)\s+)$/i;
function guessForm(before, after) {
  if (/^['’]s\b/.test(after) && !/^['’]s\s+(a|an|the|not|\w+ing)\b/i.test(after)) return 'their';
  if (/^['’](s|d|ll|re|ve)\b/i.test(after)) return 'they';
  const next = (after.match(/^\s+([A-Za-z][A-Za-z'’]*)/) || [])[1]?.toLowerCase().replace(/’/g, "'") || '';
  if (!next) return /^\s*$/.test(before) ? 'they' : 'them';
  if (VERB_NEXT.test(next)) return 'they';
  // Noun or verb alike ("her moans" / "and she moans"): a new clause makes it the verb.
  if (/^(moans|needs|desires|limits)$/.test(next) && CLAUSE_BEFORE.test(before) && !PREP_BEFORE.test(before)) return 'they';
  if (S_NOUNS.test(next)) return 'their';
  if (AFTER_OBJECT.has(next) && next !== 'back') return CLAUSE_BEFORE.test(before) && !PREP_BEFORE.test(before) ? 'they' : 'them';
  if (/(s|ed)$/.test(next) && CLAUSE_BEFORE.test(before) && !PREP_BEFORE.test(before)) return 'they';
  return 'their';
}

// "they" takes plural verbs: the card was written for "she has / he smiles", so fix the verb that
// follows (optionally after one adverb) — "they have", "they smile", "they're".
const IRREGULAR = { is: 'are', was: 'were', has: 'have', does: 'do', "isn't": "aren't", "wasn't": "weren't", "doesn't": "don't", "hasn't": "haven't" };
const ADVERBS = /^(always|never|often|just|still|also|really|usually|sometimes|only|even|already|rarely|barely|clearly|quickly|slowly|softly|gently|then|now)$/i;
function pluralVerb(w) {
  const lw = w.toLowerCase();
  if (IRREGULAR[lw]) return IRREGULAR[lw];
  if (lw.length < 4 || !/s$/.test(lw) || /(ss|us|is|ous)$/.test(lw)) return null;
  if (/ies$/.test(lw)) return lw.slice(0, -3) + 'y';
  if (/(sh|ch|x|z|ss|o)es$/.test(lw)) return lw.slice(0, -2);
  return lw.slice(0, -1);
}
function fixTheyVerb(after) {
  if (/^['’]s\b/i.test(after)) return after.replace(/^(['’])s/i, '$1re');
  const m = after.match(/^(\s+)([A-Za-z']+)(?:(\s+)([A-Za-z']+))?/);
  if (!m) return after;
  let [whole, sp1, w1, sp2, w2] = m;
  let target = w1; let pre = sp1;
  if (ADVERBS.test(w1) && w2) { target = w2; pre = sp1 + w1 + sp2; }
  const pv = pluralVerb(target);
  if (!pv) return after;
  const rest = after.slice(ADVERBS.test(w1) && w2 ? whole.length : sp1.length + w1.length);
  return pre + (/^[A-Z]/.test(target) ? cap(pv) : pv) + rest;
}

/** Resolve one token family ("Gender" or "CharGender") in text for a gender. */
function resolveGenderTokens(text, token, gender) {
  if (!text || typeof text !== 'string' || !text.includes('[')) return text;
  const key = genderKey(gender);
  const re = new RegExp(`\\[${token}(?::([A-Za-z]+))?\\]`, 'g');
  let out = ''; let last = 0; let m;
  while ((m = re.exec(text))) {
    const form = m[1];
    const offset = m.index;
    const f = form ? form.toLowerCase() : guessForm(text.slice(Math.max(0, offset - 30), offset), text.slice(offset + m[0].length, offset + m[0].length + 30));
    if (!FORMS[f]) continue; // unknown form — leave visible so it can be fixed
    const word = FORMS[f][key];
    const upper = form ? /^[A-Z]/.test(form) : (offset === 0 || /([.!?]\s+|\n\s*)$/.test(text.slice(Math.max(0, offset - 3), offset)));
    out += text.slice(last, offset) + (upper ? cap(word) : word);
    last = offset + m[0].length;
    if (key === 'neutral' && f === 'they') {
      // Rewrite the verb right after, then continue scanning from where the fixed tail begins.
      const tail = text.slice(last);
      const fixed = fixTheyVerb(tail);
      if (fixed !== tail) { text = text.slice(0, last) + fixed; re.lastIndex = last; }
    }
  }
  return out + text.slice(last);
}

// ------------------------------------------------------------------ import-side conversion

// word → [gender, form]; "his"/"her" get their exact slot from the next word (see slotFor).
const WORDS = {
  he: ['male', 'they'], him: ['male', 'them'], his: ['male', 'their'], himself: ['male', 'themself'],
  she: ['female', 'they'], her: ['female', 'them'], hers: ['female', 'theirs'], herself: ['female', 'themself'],
};
const NOUNS = {
  man: ['male', 'person'], men: ['male', 'people'], boy: ['male', 'kid'], boys: ['male', 'kids'],
  woman: ['female', 'person'], women: ['female', 'people'], girl: ['female', 'kid'], girls: ['female', 'kids'],
  male: ['male', 'sex'], female: ['female', 'sex'],
  boyfriend: ['male', 'partner'], girlfriend: ['female', 'partner'], husband: ['male', 'spouse'], wife: ['female', 'spouse'],
};
// After "her": these mean it's the OBJECT ("…hold her close", "…gave her a…"); anything else → "their".
const AFTER_OBJECT = new Set(['a', 'an', 'the', 'to', 'and', 'or', 'but', 'in', 'on', 'at', 'with', 'from', 'for', 'up', 'down', 'out', 'off',
  'away', 'as', 'that', 'this', 'if', 'when', 'while', 'so', 'too', 'again', 'into', 'onto', 'over', 'around', 'about', 'like', 'than',
  'because', 'before', 'after', 'until', 'now', 'then', 'here', 'there', 'closer', 'close', 'tight', 'tightly', 'gently', 'softly',
  'anymore', 'all', 'some', 'something', 'anything', 'nothing', 'what', 'how', 'why', 'where', 'who', 'feel', 'be', 'go', 'is', 'was',
  'more', 'less', 'by', 'through', 'against', 'just', 'back']);

const RELATIVES = new Set(['brother', 'sister', 'mother', 'father', 'mom', 'mum', 'dad', 'son', 'daughter', 'aunt', 'uncle', 'cousin',
  'friend', 'boss', 'neighbor', 'neighbour', 'roommate', 'coworker', 'teacher', 'stepmother', 'stepfather', 'stepsister', 'stepbrother',
  'grandmother', 'grandfather', 'grandma', 'grandpa', 'ex', 'rival', 'maid', 'butler', 'servant', 'master', 'mistress', 'owner']);
// Capitalised words mid-sentence that are not people.
const STOP_CAPS = new Set(['i', 'god', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january',
  'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'english',
  'ooc', 'rp', 'npc', 'npcs', 'ai', 'pov', 'nsfw', 'sfw', 'user', 'char']);

function slotFor(word, nextWord) {
  const w = word.toLowerCase();
  const [g, form] = WORDS[w];
  const next = String(nextWord || '').toLowerCase();
  if (w === 'her') return [g, !next || AFTER_OBJECT.has(next) ? 'them' : 'their'];
  if (w === 'his') return [g, !next || ['and', 'or', 'is', 'was', 'too', 'now'].includes(next) ? 'theirs' : 'their'];
  return [g, form];
}

/**
 * Rewrite pronouns in card text into [CharGender:…] / [Gender:…] tokens.
 *   opts.charGender  'female' | 'male' | '' — the card's character (unknown/nonbinary → character side untouched)
 *   opts.charNames   names that mean the character ("[Char]" is always included)
 *   opts.userGender  'female' | 'male' | '' — gender the card assumes for the player (see detectUserGender)
 *   opts.convertChar false for group cards' shared text (several people could be "she" there)
 * Rules (per sentence, quoted speech skipped — speakers there talk about anyone):
 *   • pronoun of the CHARACTER's gender → [CharGender:…], unless the player was mentioned last and
 *     the card's player is that same gender (then it's the player's)
 *   • pronoun of the OTHER gender → [Gender:…] only when the player ([Player]) was the last person
 *     mentioned in this or the previous sentence; otherwise it's some other NPC — left alone
 *   • gendered nouns (woman/girl/man…) only in "<referent> is a/an … woman" descriptions
 * Returns { text, char: n, user: n } (counts of words converted).
 */
function convertCardPronouns(text, opts = {}) {
  const out = { text, char: 0, user: 0 };
  if (!text || typeof text !== 'string') return out;
  const charG = ['male', 'female'].includes(opts.charGender) ? opts.charGender : '';
  const userG = ['male', 'female'].includes(opts.userGender) ? opts.userGender : '';
  const convertChar = opts.convertChar !== false && !!charG;
  if (!convertChar && !userG) return out;
  const names = ['[Char]', ...(opts.charNames || [])].filter(n => n && n.length >= 2)
    .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const mentionRe = new RegExp(`(\\[Player\\]|\\{\\{user\\}\\})|(${names.join('|')})(?![\\w])`, 'gi');

  // Split into sentences but keep every character (separators included) so the text round-trips.
  const parts = text.split(/((?:[.!?…]+["'”’*)]*|\n)\s*)/);
  let lastRef = null;       // 'user' | 'char' | 'other' from this or the previous sentence
  let priorRef = null;      // who was being talked about before an 'other' came in
  let lastRefAge = 0;       // sentences since lastRef was set
  let result = '';
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (i % 2 === 1) { result += seg; continue; } // separator
    lastRefAge++;
    if (lastRefAge > 1) { lastRef = null; priorRef = null; }
    let inQuote = false;
    let sentenceRef = null; // most recent referent INSIDE this sentence (mention or a converted pronoun)
    // Walk words + mentions in order.
    const tokenRe = new RegExp(`${mentionRe.source}|"|“|”|\\b([A-Za-z]+)\\b`, 'gi');
    let rebuilt = ''; let last = 0; let m;
    while ((m = tokenRe.exec(seg))) {
      const [whole, userMention, charMention, word] = m;
      if (whole === '"' || whole === '“' || whole === '”') { inQuote = whole === '“' ? true : whole === '”' ? false : !inQuote; continue; }
      if (inQuote) continue;
      if (userMention) { sentenceRef = 'user'; lastRef = 'user'; priorRef = null; lastRefAge = 0; continue; }
      if (charMention) { sentenceRef = 'char'; lastRef = 'char'; priorRef = null; lastRefAge = 0; continue; }
      if (!word) continue;
      const lw = word.toLowerCase();
      // Someone ELSE comes into the sentence — another name ("…Tom is rude, he…") or a relative
      // ("her brother", "their boss") — so later pronouns may be about them: stop attributing.
      const firstWord = !seg.slice(0, m.index).trim();
      const isOtherName = /^[A-Z][a-z]/.test(word) && !firstWord && !WORDS[lw] && !NOUNS[lw] && !STOP_CAPS.has(lw);
      const isRelative = RELATIVES.has(lw) && /\b(her|his|their|my|your|'s|a|an|the)\s+$/i.test(seg.slice(Math.max(0, m.index - 12), m.index))
        && !/\b(is|was|as|being|am|are)\s+(her|his|their|my|your|a|an|the)\s+$/i.test(seg.slice(Math.max(0, m.index - 24), m.index));
      if (isOtherName || isRelative) {
        const cur = sentenceRef || lastRef;
        if (cur && cur !== 'other') priorRef = cur;
        sentenceRef = 'other'; lastRef = 'other'; lastRefAge = 0; continue;
      }
      let ref = sentenceRef || lastRef;
      let who = null; let form = null; let g = null;
      if (WORDS[lw]) {
        const nextWord = (seg.slice(m.index + word.length).match(/^\s*([A-Za-z]+)/) || [])[1];
        [g, form] = slotFor(lw, nextWord);
        // After someone else is named, a new SUBJECT ("…Tom is rude, he never calls") may be them —
        // leave it; object/possessive words ("his boss hates him", "her brother") still point back.
        if (ref === 'other' && form !== 'they' && priorRef) ref = priorRef;
        if (ref === 'other') who = null;
        else if (convertChar && g === charG) who = (ref === 'user' && userG === charG) ? 'user' : 'char';
        else if (userG && g === userG && ref === 'user') who = 'user';
      } else if (NOUNS[lw]) {
        [g, form] = NOUNS[lw];
        // Only descriptive predicates: "<ref> is/was a … woman", "[Char], a … woman", "the … woman herself" no.
        const before = seg.slice(Math.max(0, m.index - 40), m.index);
        if (/(\b(is|was|being|as|am)|['’]s)\s+(an?|the|your|my|his|her|their)\s+(\w+[\s-]+){0,3}$/i.test(before) || /,\s+(an?)\s+(\w+[\s-]+){0,3}$/i.test(before)) {
          if (ref === 'char' && convertChar && g === charG) who = 'char';
          else if (ref === 'user' && userG && g === userG) who = 'user';
        }
      }
      if (!who) continue;
      const tok = who === 'char' ? 'CharGender' : 'Gender';
      const f = /^[A-Z]/.test(word) ? cap(form) : form;
      rebuilt += seg.slice(last, m.index) + `[${tok}:${f}]`;
      last = m.index + word.length;
      out[who]++;
      if (WORDS[lw] && form === 'they') { sentenceRef = who; lastRef = who; priorRef = null; lastRefAge = 0; }
    }
    result += rebuilt + seg.slice(last);
  }
  out.text = result;
  return out;
}

/**
 * What gender does the card assume the player is? Pronouns that directly follow a [Player] mention
 * (same sentence, no character mention in between) and are NOT the character's gender. Needs a
 * clear majority; '' when the card never says (most cards just use "you").
 */
function detectUserGender(text, charGender) {
  const t = String(text || '');
  let m = 0; let f = 0;
  const re = /(\[Player\]|\{\{user\}\})([^.!?\n]{0,80})/gi;
  let x;
  while ((x = re.exec(t))) {
    const tail = x[2].split(/\[Char\]/i)[0].toLowerCase();
    for (const w of tail.match(/\b(he|him|his|himself|she|her|hers|herself|man|woman|boy|girl|husband|wife|boyfriend|girlfriend)\b/g) || []) {
      const isM = ['he', 'him', 'his', 'himself', 'man', 'boy', 'husband', 'boyfriend'].includes(w);
      if (charGender === (isM ? 'male' : 'female') && !['husband', 'wife', 'boyfriend', 'girlfriend', 'man', 'woman', 'boy', 'girl'].includes(w)) continue;
      if (isM) m++; else f++;
    }
  }
  if (m >= 2 && m > f * 2) return 'male';
  if (f >= 2 && f > m * 2) return 'female';
  if (m >= 1 && f === 0 && charGender === 'female') return 'male';
  if (f >= 1 && m === 0 && charGender === 'male') return 'female';
  return '';
}

module.exports = { FORMS, WORDS, NOUNS, RELATIVES, slotFor, genderKey, resolveGenderTokens, convertCardPronouns, detectUserGender };
