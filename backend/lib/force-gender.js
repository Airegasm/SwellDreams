/**
 * Global "Character gender" override (Settings → Global): play every card as one gender.
 *
 * forceCardGender() returns a rewritten COPY of a card for prompt building — nothing here is ever
 * saved. Unlike the import-side convertCardPronouns (which leaves anything unclear alone), this one
 * assumes an unattributed pronoun is the character, because the user asked for the whole card to
 * change. What it can't reach (names, anatomy, quoted speech, old chat) is covered by the prompt
 * line from genderDirective().
 */
const { WORDS, NOUNS, RELATIVES, slotFor, genderKey, resolveGenderTokens } = require('./gender-tokens');

const TARGETS = ['female', 'male', 'nonbinary'];
const PRONOUNS = { female: 'she/her', male: 'he/him', nonbinary: 'they/them' };
const WORD_FOR = { female: 'a woman', male: 'a man', nonbinary: 'nonbinary' };

// The active override, or '' when off.
function forcedGender(settings) {
  const g = settings?.globalCharacterControls?.forceCharacterGender;
  return TARGETS.includes(g) ? g : '';
}

// Cards are about adults: girl/boy become woman/man, never the neutral "kid".
const adultForm = (form) => (form === 'kid' ? 'person' : form === 'kids' ? 'people' : form);
function resolveCharTokens(text, gender) {
  if (typeof text !== 'string' || !/\[CharGender/i.test(text)) return text;
  const adult = text.replace(/\[CharGender:(kids?)\]/gi, (m, f) => `[CharGender:${f[0] === 'K' ? (f.length > 3 ? 'People' : 'Person') : adultForm(f)}]`);
  return resolveGenderTokens(adult, 'CharGender', gender);
}

// Which gender is this text written for? A clear pronoun majority beats the card's gender field
// (imported cards are often mistagged or blank).
function writtenGender(text, stated) {
  const t = String(text || '');
  const f = (t.match(/\b(she|her|hers|herself)\b/gi) || []).length;
  const m = (t.match(/\b(he|him|his|himself)\b/gi) || []).length;
  if (f >= 3 && f >= m * 3) return 'female';
  if (m >= 3 && m >= f * 3) return 'male';
  if (stated === 'male' || stated === 'female') return stated;
  return f > m ? 'female' : m > f ? 'male' : '';
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Rewrite one text. opts: { from: ['female'|'male'], to, names, prose }
 *   prose: true for description-type fields — quoted text is included and loose nouns
 *   ("your devoted girlfriend", "Gender: Female") are converted.
 */
function forceText(text, { from, to, names = [], prose = false }) {
  if (!text || typeof text !== 'string') return text;
  let src = text;
  if (from.some(g => g !== to)) {
    const nameAlt = ['[Char]', '{{char}}', ...names].filter(n => n && n.length >= 2).map(esc).join('|');
    const tokenRe = new RegExp(`(\\[Player\\]|\\{\\{user\\}\\})|(${nameAlt})(?!\\w)|\\[[^\\]\\n]{1,60}\\]|["“”]|\\b([A-Za-z]+)\\b`, 'gi');
    src = text.split(/((?:[.!?…]+["'”’*)]*|\n)\s*)/).map((seg, i) => {
      if (i % 2 === 1) return seg;
      let out = ''; let last = 0; let m;
      let ref = null; let sawChar = false; let inQuote = false;
      tokenRe.lastIndex = 0;
      while ((m = tokenRe.exec(seg))) {
        const [whole, user, char, word] = m;
        if (/^["“”]$/.test(whole)) { inQuote = whole === '“' ? true : whole === '”' ? false : !inQuote; continue; }
        if (user) { ref = 'user'; continue; }
        if (char) { ref = 'char'; sawChar = true; continue; }
        // A bracketed run that isn't a variable ("[Brittany info: she…") is prose: step inside it.
        if (!word) { if (/\s/.test(whole)) tokenRe.lastIndex = m.index + 1; continue; }
        if (inQuote && !prose) continue;
        const lw = word.toLowerCase();
        const before = seg.slice(Math.max(0, m.index - 24), m.index);
        if (RELATIVES.has(lw) && /\b(her|his|their|my|your|a|an|the)\s+$|['’]s\s+$/i.test(before)
          && !/\b(is|was|as|being|am|are)\s+(\w+)\s+$/i.test(before)) { ref = 'other'; continue; }
        let g; let form;
        if (Object.prototype.hasOwnProperty.call(WORDS, lw)) {
          [g, form] = slotFor(lw, (seg.slice(m.index + word.length).match(/^\s*([A-Za-z]+)/) || [])[1]);
          if (ref === 'other' && form === 'they') continue;
          // "[Player]'s belly strains her shirt" is the player; "[Char] tells [Player] she…" is the character.
          if (ref === 'user' && !sawChar) continue;
        } else if (Object.prototype.hasOwnProperty.call(NOUNS, lw)) {
          [g, form] = NOUNS[lw];
          if (/^(men|women|boys|girls)$/.test(lw) || ref === 'user' || ref === 'other') continue; // groups / someone else
          const described = /(\b(is|was|being|as|am)|['’]s)\s+(an?|the|your|my|his|her|their)\s+(\w+[\s-]+){0,3}$/i.test(seg.slice(Math.max(0, m.index - 60), m.index));
          if (!described && !prose) continue;
          form = adultForm(form);
        } else continue;
        if (!from.includes(g) || g === to) continue;
        out += seg.slice(last, m.index) + `[CharGender:${/^[A-Z]/.test(word) ? form[0].toUpperCase() + form.slice(1) : form}]`;
        last = m.index + word.length;
        if (WORDS[lw] && form === 'they') { ref = 'char'; sawChar = true; }
      }
      return out + seg.slice(last);
    }).join('');
  }
  return resolveCharTokens(src, to);
}

// Card fields holding prose about the character. Everything else (ids, names, trigger keywords,
// media, settings) is left untouched.
const PROSE_KEYS = new Set(['description', 'personality', 'shortDescription', 'hardInstruct', 'obsessions']);
const TEXT_KEYS = new Set(['text', 'character', 'mission', 'authorsNote', 'scenario', 'content']);
const SKIP_KEYS = new Set(['extensions', 'generatedBy']);

const nameList = (n) => { const s = String(n || '').trim(); const first = s.split(/\s+/)[0]; return [s, first.length >= 3 ? first : ''].filter(Boolean); };

function rewrite(node, opts, key) {
  if (typeof node === 'string') {
    if (PROSE_KEYS.has(key)) return forceText(node, { ...opts, prose: true });
    return TEXT_KEYS.has(key) ? forceText(node, opts) : node;
  }
  if (Array.isArray(node)) return node.map(x => rewrite(x, opts, key));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = SKIP_KEYS.has(k) ? v : rewrite(v, opts, k);
  return out;
}

const storyText = (card) => (card.stories || []).flatMap(st => [...(st.scenarios || []), ...(st.welcomeMessages || [])].map(x => x?.text || '')).join('\n');

// Which genders the card is written in, and the names its text uses for its characters.
function cardVoice(card) {
  const members = card.multiChar?.enabled ? (card.multiChar.characters || []) : [];
  const own = writtenGender([card.description, card.personality, members.length ? '' : storyText(card)].join('\n'), card.gender);
  const memberGender = members.map(m => writtenGender([m?.description, m?.personality].join('\n'), m?.gender));
  return { own, memberGender, from: [...new Set([own, ...memberGender].filter(Boolean))], names: [card.name, ...members.map(m => m?.name)].flatMap(nameList) };
}

/** One authored line (rule / trigger message) spoken or narrated for this card's characters. */
function forceLine(text, card, to) {
  if (!card || !TARGETS.includes(to)) return text;
  const { from, names } = cardVoice(card);
  return forceText(text, { from, to, names });
}

// Someone other than the character or the player is in this paragraph, so a loose "he" may be them.
const OTHERS = /\b(guy|guys|man|men|woman|women|boy|girl|guard|soldier|landlord|driver|waiter|doctor|nurse|scientist|professor|voice|stranger|customer|clerk|officer|someone|somebody)\b/i;

/**
 * Greetings and example dialogue written for a male (or female) reader: narration's leftover "he"
 * is the player, so it becomes a [Gender:…] token (= the active persona's pronouns). Paragraphs that
 * bring in anyone else are left alone, and so is quoted speech.
 */
function forcePlayer(text, { written, player, names }) {
  if (!text || typeof text !== 'string') return text;
  const key = genderKey(player);
  const from = written === 'male' ? 'bro(?:ther)?' : 'sis(?:ter)?';
  let src = text;
  if (key !== written) {
    src = src.replace(new RegExp(`\\b(step[- ]?)${from}\\b`, 'gi'), (m, s) => {
      const short = m.length - s.length === 3;
      return s + { male: short ? 'bro' : 'brother', female: short ? 'sis' : 'sister', neutral: 'sibling' }[key];
    });
    if (key !== 'neutral') src = src.replace(written === 'male' ? /\bgood boy\b/gi : /\bgood girl\b/gi, m => m.slice(0, 5) + (key === 'male' ? 'boy' : 'girl'));
  }
  const own = new Set(names.flatMap(n => n.toLowerCase().split(/\s+/)));
  return src.split(/(\n+)/).map((para) => {
    const narration = para.replace(/"[^"]*"|“[^”]*”/g, ' ').replace(/\[[^\]\n]*\]|\{\{\w+\}\}|\bstep[- ]?(?:bro|sis|sib)\w*/gi, ' ');
    if (OTHERS.test(narration)) return para;
    if ([...narration.matchAll(/\b(\w+)\b/g)].some(m => RELATIVES.has(m[1].toLowerCase()))) return para;
    if ([...narration.matchAll(/[a-z,;]\s+([A-Z][a-z]+)/g)].some(m => !own.has(m[1].toLowerCase()))) return para;
    let inQuote = false;
    return para.replace(/["“”]|\[[^\]\n]*\]|\b(?:he|him|his|himself|she|her|hers|herself)\b/gi, (w, at) => {
      if (/^["“”]$/.test(w)) { inQuote = w === '“' ? true : w === '”' ? false : !inQuote; return w; }
      if (inQuote || w[0] === '[' || WORDS[w.toLowerCase()][0] !== written) return w;
      const form = slotFor(w, (para.slice(at + w.length).match(/^\s*([A-Za-z]+)/) || [])[1])[1];
      return `[Gender:${/^[A-Z]/.test(w) ? form[0].toUpperCase() + form.slice(1) : form}]`;
    });
  }).join('');
}

// Card copy with the player side settled. Only for one-character cards of a clear gender: there the
// other gender in the greeting can only be the player.
function withPlayer(card, own, names, player) {
  // A card whose text and gender field disagree is mostly about the player: too unclear to touch.
  if (!player || !own || card.multiChar?.enabled || (['male', 'female'].includes(card.gender) && card.gender !== own)) return card;
  const o = { written: own === 'female' ? 'male' : 'female', player, names };
  return { ...card, stories: (card.stories || []).map(st => ({
    ...st,
    welcomeMessages: Array.isArray(st.welcomeMessages) ? st.welcomeMessages.map(w => ({ ...w, text: forcePlayer(w?.text, o) })) : st.welcomeMessages,
    exampleDialogues: Array.isArray(st.exampleDialogues) ? st.exampleDialogues.map(e => ({ ...e, character: forcePlayer(e?.character, o) })) : st.exampleDialogues,
  })) };
}

/**
 * A copy of the card with every character in it (group members included) played as `to`.
 * `player` = the active persona's pronouns; when given, text that calls the player "he" follows them.
 */
function forceCardGender(original, to, player = '') {
  if (!original || !TARGETS.includes(to)) return original;
  const voice = cardVoice(original);
  const card = withPlayer(original, voice.own, voice.names, player);
  const { own, memberGender, from, names } = voice;
  const { multiChar, ...rest } = card;
  const out = rewrite(rest, { from, to, names });
  // The card's own description is about one person, so only that person's gender converts there.
  for (const k of ['description', 'personality']) {
    if (typeof card[k] === 'string') out[k] = forceText(card[k], { from: own ? [own] : [], to, names: nameList(card.name), prose: true });
  }
  out.gender = to;
  if (multiChar) {
    out.multiChar = { ...multiChar, characters: (multiChar.characters || []).map((m, i) => (m && typeof m === 'object'
      ? { ...rewrite(m, { from: memberGender[i] ? [memberGender[i]] : [], to, names: nameList(m.name) }), gender: to } : m)) };
  }
  return out;
}

/**
 * Which body each person has. Pronouns alone leave the model guessing (it gave a she/her persona a
 * penis), so say it outright. people: [{ name, gender: 'female'|'male'|pronouns, sure }]; sure = the
 * global override decided it, otherwise a description that says different wins (futa, trans, creatures).
 */
const BODY = {
  female: "a woman with a vulva, clitoris and vagina. Arousal shows as wetness, flushing and a swollen clitoris. She masturbates by rubbing her clit or fingering herself; it is never called jerking or jacking off. No penis, testicles, erection or semen",
  male: 'a man with a penis and testicles. Arousal shows as an erection. No vulva, clitoris or vagina',
};
function bodyNote(people) {
  const lines = (people || []).filter(p => p?.name && BODY[genderKey(p.gender)])
    .map(p => `- ${p.name} is ${BODY[genderKey(p.gender)]}${p.sure ? '' : ` (unless ${p.name}'s own description says otherwise)`}.`);
  return lines.length ? `\n[BODIES. Describe each person only with the anatomy they have:\n${lines.join('\n')}]\n` : '';
}
// The card's people for bodyNote(): the override decides, else how the card is clearly written.
function cardBodies(card, forced) {
  if (!card) return [];
  const { own, memberGender } = cardVoice(card);
  const members = card.multiChar?.enabled ? (card.multiChar.characters || []) : [];
  const pick = (stated, written) => (forced ? (forced === 'nonbinary' ? '' : forced) : stated === 'nonbinary' ? '' : written || stated || '');
  return [{ name: card.name, gender: pick(card.gender, own), sure: !!forced, about: `${card.description || ''} ${card.personality || ''}` },
    ...members.slice(1).map((m, i) => ({ name: m?.name, gender: pick(m?.gender, memberGender[i + 1]), sure: !!forced, about: `${m?.description || ''} ${m?.personality || ''}` }))];
}

/**
 * Backstop for the same slip in a finished reply: a woman "jerks herself off" → "gets herself off",
 * "I jerk off" → "I masturbate". who: 'all' = everyone in the scene is a woman (any use is wrong),
 * 'speaker' = only the speaker is, so just I/she/myself/herself. A "he" doing it is left alone.
 */
const ING = "ing|in['’]?";
const GET = { '': 'get', s: 'gets', ed: 'got' };
const MAST = { '': 'masturbate', s: 'masturbates', ed: 'masturbated' };
const inflect = (map, suf, ing) => map[suf.toLowerCase()] ?? ing;
const keepCap = (from, to) => (/^[A-Z]/.test(from) ? to[0].toUpperCase() + to.slice(1) : to);
const MALE_SUBJECT = /\b(he|him|his|himself|guys?|men|man|boys?|boyfriend|husband|dudes?)\b[^.!?"“”\n]*$/i;
function femaleWording(text, who) {
  if (!who || typeof text !== 'string' || !/\b(jerk|jack)/i.test(text)) return text;
  const male = (at, s) => MALE_SUBJECT.test(s.slice(Math.max(0, at - 60), at));
  const objs = who === 'all' ? 'myself|herself|yourself|ourselves|themselves|me|her|you|each other' : 'myself|herself';
  return text
    .replace(new RegExp(`\\b(?:jerk|jack)(s|ed|${ING}|)(\\s+(?:${objs})\\s+off)\\b`, 'gi'), (m, suf, rest, at, s) => (male(at, s) ? m : keepCap(m, inflect(GET, suf, 'getting') + rest)))
    .replace(new RegExp(`\\b(?:jerk|jack)(s|ed|${ING}|)\\s+(?:off\\b(?!\\s+(?:of|the|a|my|her|his|your|him|that|this)\\b)|it\\b(?=\\s+(?:to|off|while|every|all)\\b|\\s*[.,!?"”*…]))`, 'gi'), (m, suf, at, s) => {
      if (male(at, s) || (/it$/i.test(m) && /^jerk/i.test(m))) return m;
      if (who !== 'all' && !/\b(?:[Ii]|[Ss]he)(?:['’][a-z]+)?(?:\s+(?!(?:while|as|and|when|if|that|watch\w*|see|saw|hear\w*|you|they|we|let|make|made|catch|caught)\b)[a-z'’]+){0,3}\s+$/.test(s.slice(Math.max(0, at - 45), at))) return m;
      return keepCap(m, inflect(MAST, suf, 'masturbating'));
    });
}
// 'all' | 'speaker' | '' from the scene's people ([{ gender, sure, about }]); speaker = index, or -1 for a narrator.
const OTHER_BODY = /\b(futa\w*|trans(gender|sexual)?|penis|cock|dick|intersex|hermaphrodite)\b/i;
function wordingScope(people, speaker = -1) {
  const woman = (p) => !!p && genderKey(p.gender) === 'female' && (p.sure || !OTHER_BODY.test(p.about || ''));
  if (!people.length) return '';
  return people.every(woman) ? 'all' : woman(people[speaker]) ? 'speaker' : '';
}

/** The instruction that settles whatever the text rewrite can't reach. */
function genderDirective(names, to, player = {}) {
  const who = names.filter(Boolean);
  if (!who.length || !TARGETS.includes(to)) return '';
  const many = who.length > 1;
  const list = many ? `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}` : who[0];
  return `\n[CHARACTER GENDER: ${list} ${many ? 'are each' : 'is'} ${WORD_FOR[to]} (${PRONOUNS[to]}). Always use ${PRONOUNS[to]} pronouns and a matching adult body, voice, clothing and titles for ${many ? 'them' : list}, even where a name, the card or earlier messages suggest another gender. ${player.name && player.pronouns ? `${player.name}, the player, keeps ${player.pronouns}.` : "This does not change the player's gender."}]\n`;
}

module.exports = { TARGETS, forcedGender, forceText, forceLine, forceCardGender, genderDirective, bodyNote, cardBodies, femaleWording, wordingScope, resolveCharTokens };
