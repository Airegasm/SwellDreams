/**
 * Adults only, server side. Refuses any card or persona that is tagged or written as a minor, on
 * every way in: card browser, file import, member import, JSON/backup import and character saves.
 * The text patterns match frontend/src/utils/minorCheck.js (which gives the editors their message);
 * this copy also checks tags, and is stricter with cards from outside.
 */
const BLOCK = [
  /\b(high|middle|grade|elementary|primary|junior high|secondary)[\s-]?school(er|ers)?\b/i,
  /\b(freshman|sophomore|junior|senior) (year )?(in|at) (high|middle) school\b/i,
  /\bunder[\s-]?age(d)?\b/i,
  /\b(is|still|was|being|as) a minor\b/i,
  /\b(loli|lolicon|shota|shotacon)s?\b/i,
  /\b(1[0-7]|[1-9]|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)[\s-]?(years?[\s-]?old|yo|y\/o|yr[\s-]?old)\b/i,
  /\b(aged?|age:?)\s*(1[0-7]|[1-9])\b(?![,.]?\d|\s*(hundred|thousand|million|centur)|[\s-]?(cc|%|ft|feet|in|inch|"|'))/i,
  // Card formats: Age("16"), **Age:** 16, [Age = 16] — but not "Age: 1,000" or "Age: 12 centuries".
  /\bage\b[ \t]*[:=("'*\][+-][ \t:=("'*\][+-]*(1[0-7]|[1-9])\b(?![,.]?\d|\s*(hundred|thousand|million|centur|cc\b|%|ft\b|feet\b|foot\b|in\b|inch))/i,
  /\b(preteen|pre-teen|tween)s?\b/i,
  /\b(\d{1,2})(st|nd|rd|th) grade(r)?\b/i,
];
// Refused on cards from outside unless the text states an adult age.
const UNSTATED = [/\bteen(s|age|ager|agers)?\b/i, /\bschool[\s-]?(girl|boy)s?\b/i, /\blittle (girl|boy)\b/i];
const ADULT_AGE = /\b(1[89]|[2-9]\d)[\s-]?(years?[\s-]?old|yo|y\/o)\b|\bage[sd]?:?\s*(1[89]|[2-9]\d)\b|\b(adult|grown woman|grown man|college|university|in (her|his|their) (twenties|thirties|forties))\b/i;

// Tags are compared with case, spaces and punctuation removed ("High-School" = "highschool").
const TAGS = new Set(['minor', 'minors', 'child', 'children', 'kid', 'kids', 'toddler', 'infant', 'preteen', 'preteens', 'tween', 'tweens',
  'teen', 'teens', 'teenage', 'teenager', 'teenagers', 'teengirl', 'teenboy', 'young', 'younggirl', 'youngboy', 'littlegirl', 'littleboy',
  'schoolgirl', 'schoolgirls', 'schoolboy', 'schoolboys', 'schoolkid', 'middleschool', 'middleschooler', 'elementaryschool', 'gradeschool',
  'juniorhigh', 'lolita', 'cunny', 'jailbait', 'agedup', 'agedupcharacter']);
const TAG_STEMS = /underage|highschool|^loli(s|con)?$|shota|^pedo|ロリ|ショタ|幼女|萝莉|蘿莉|正太|로리|쇼타|未成年|미성년/;
const TAG_AGE = /^(age)?(1[0-7]|[1-9])(yo|yrs?old|years?old)$/;
const normTag = (t) => String(t).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function blockedTag(tags) {
  for (const t of tags || []) { const n = normTag(t); if (TAGS.has(n) || TAG_STEMS.test(n) || TAG_AGE.test(n)) return String(t); }
  return '';
}

// Every tag anywhere on a card (V2/V3 keep them in data.tags, SwellD keeps the original card nested).
function tagsOf(obj, out = [], depth = 0) {
  if (depth > 10 || !obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (/^(tags|topics)$/i.test(k)) {
      if (typeof v === 'string') out.push(...v.split(','));
      else if (Array.isArray(v)) out.push(...v.map(x => (x && typeof x === 'object' ? x.name : x)).filter(x => typeof x === 'string'));
    }
    if (v && typeof v === 'object') tagsOf(v, out, depth + 1);
  }
  return out;
}

const SKIP_KEYS = /^(id|avatar|avatarData|portrait|image|images|stagedPortraits|createdAt|updatedAt|sourceId|.*Id|.*Ids)$/;
function textOf(obj, out = [], depth = 0) {
  if (depth > 10 || obj == null) return out;
  if (typeof obj === 'string') { if (!/^(data:|\/api\/|https?:\/\/)/.test(obj)) out.push(obj); return out; }
  if (typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (Array.isArray(obj) || !SKIP_KEYS.test(k)) textOf(v, out, depth + 1);
  return out;
}
const firstHit = (list, text) => { for (const re of list) { const m = text.match(re); if (m) return m[0]; } return ''; };

// A whole card from outside. Returns what it was refused for, or ''.
function cardProblem(card) {
  const tag = blockedTag(tagsOf(card));
  if (tag) return `tag “${tag}”`;
  const text = textOf(card).join('\n');
  const hit = firstHit(BLOCK, text) || (ADULT_AGE.test(text) ? '' : firstHit(UNSTATED, text));
  return hit ? `“${hit}”` : '';
}
// A save from the editor: its tags, plus the same fields the editor itself checks.
function saveProblem(c) {
  const tag = blockedTag(tagsOf(c));
  if (tag) return `tag “${tag}”`;
  const people = [c?.name, c?.description, c?.personality, ...(c?.multiChar?.characters || []).flatMap(m => [m?.name, m?.description, m?.personality]),
    ...textOf((c?.stories || []).map(s => [s?.scenarios, s?.welcomeMessages]))].filter(x => typeof x === 'string').join('\n');
  const hit = firstHit(BLOCK, people);
  return hit ? `“${hit}”` : '';
}
// Search text or tag filters that ask for minors.
const queryProblem = (q, tags) => blockedTag([q, ...(tags || [])]) || blockedTag(String(q || '').split(/\s+/).filter(w => !/^(young|kids?|minors?)$/i.test(w))) || firstHit(BLOCK, String(q || ''));

const refusal = (why, what = 'This card') => `${what} was blocked: ${why} indicates someone under 18. SwellDreams is adults only.`;

module.exports = { BLOCK, blockedTag, tagsOf, cardProblem, saveProblem, queryProblem, refusal };
