// Adults only. Checks card/persona text for signs that a person is a minor.
//   block — wording that clearly makes someone under 18 (high school, "15-year-old", underage…)
//   warn  — wording that often does (teen, teenager, schoolgirl…) unless an adult age is stated
// Used before saving a persona or character, and by the generators' output.

const BLOCK = [
  /\b(high|middle|grade|elementary|primary|junior high|secondary)[\s-]?school(er|ers)?\b/i,
  /\b(freshman|sophomore|junior|senior) (year )?(in|at) (high|middle) school\b/i,
  /\bunder[\s-]?age(d)?\b/i,
  /\b(is|still|was|being|as) a minor\b/i,
  /\b(loli|lolicon|shota|shotacon)\b/i,
  /\b(1[0-7]|[1-9]|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)[\s-]?(years?[\s-]?old|yo|y\/o|yr[\s-]?old)\b/i,
  /\b(aged?|age:?)\s*(1[0-7]|[1-9])\b(?![,.]?\d|\s*(hundred|thousand|million|centur)|[\s-]?(cc|%|ft|feet|in|inch|"|'))/i,
  /\bage\b[ \t]*[:=("'*\][+-][ \t:=("'*\][+-]*(1[0-7]|[1-9])\b(?![,.]?\d|\s*(hundred|thousand|million|centur|cc\b|%|ft\b|feet\b|foot\b|in\b|inch))/i,
  /\b(preteen|pre-teen|tween)s?\b/i,
  /\b(\d{1,2})(st|nd|rd|th) grade(r)?\b/i,
];
const WARN = [
  /\bteen(s|age|ager|agers)?\b/i,
  /\bschool[\s-]?(girl|boy)s?\b/i,
  /\b(summer )?camper(s)?\b/i,
  /\bstudent\b/i,
  /\blittle (girl|boy)\b/i,
];
// An explicitly adult age clears the "warn" level (not "block").
const ADULT_AGE = /\b(1[89]|[2-9]\d)[\s-]?(years?[\s-]?old|yo|y\/o)\b|\bage[sd]?:?\s*(1[89]|[2-9]\d)\b|\b(adult|grown woman|grown man|college|university|in (her|his|their) (twenties|thirties|forties))\b/i;

function hit(list, text) {
  for (const re of list) { const m = text.match(re); if (m) return m[0]; }
  return '';
}

// Every prose string inside a card/persona object (skips images, ids, urls and timestamps).
const SKIP_KEYS = /^(id|avatar|avatarData|portrait|image|images|stagedPortraits|createdAt|updatedAt|sourceId|.*Id|.*Ids)$/;
export function textOf(obj, out = [], depth = 0) {
  if (depth > 8 || obj == null) return out;
  if (typeof obj === 'string') { if (!/^(data:|\/api\/|https?:\/\/)/.test(obj)) out.push(obj); return out; }
  if (Array.isArray(obj)) { obj.forEach(v => textOf(v, out, depth + 1)); return out; }
  if (typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (!SKIP_KEYS.test(k)) textOf(v, out, depth + 1);
  return out;
}

// fields: array of strings (or one string). Returns { level: ''|'warn'|'block', match }.
export function checkMinorCues(fields) {
  const text = (Array.isArray(fields) ? fields : [fields]).filter(x => typeof x === 'string').join('\n');
  const b = hit(BLOCK, text);
  if (b) return { level: 'block', match: b };
  const w = hit(WARN, text);
  if (w && !ADULT_AGE.test(text)) return { level: 'warn', match: w };
  return { level: '', match: '' };
}

// Shows the message and returns true if the save may go ahead.
export function confirmAdultsOnly(fields, what = 'This') {
  const { level, match } = checkMinorCues(fields);
  if (level === 'block') {
    alert(`${what} can't be saved: “${match}” describes someone under 18.\n\nSwellDreams is adults only — every character and persona must be 18 or older. Edit the text to make them clearly adult.`);
    return false;
  }
  if (level === 'warn') {
    return window.confirm(`${what} mentions “${match}”. Every character and persona must be 18 or older.\n\nIf they're an adult, it helps to say so (e.g. "a 22-year-old"). Save anyway?`);
  }
  return true;
}

// Line added to every generator prompt.
export const ADULTS_ONLY_RULE = 'Every person you write is an adult, 18 or older — never a minor, never under-18 teenagers, never school-age students. If a setting suggests school or camp, make them adult staff, college students or adult guests.';
