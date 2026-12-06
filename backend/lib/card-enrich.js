/**
 * V2/V3 import enrichment: a plain SillyTavern-style card only carries prose (description,
 * personality, scenario, greetings). SwellDreams cards also have gender, a tagline, a speech-style
 * line, obsessions, the Nature trait sliders, inflation knowledge/desires, pain tolerance, belly
 * volume (cc), and each greeting's starting outfit/mood. This fills those by READING the card:
 * one short LLM classification (JSON), with text heuristics as the fallback when the LLM is
 * offline or answers badly. Nothing the card already set is overwritten.
 */

const ENUMS = {
  gender: ['female', 'male', 'nonbinary'],
  knowledge: ['unaware', 'confused', 'partial', 'informed', 'expert'],
  inflateDesire: ['terrified', 'reluctant', 'nervous', 'neutral', 'curious', 'eager', 'obsessed'],
  popDesire: ['terrified', 'dreading', 'anxious', 'resigned', 'indifferent', 'curious', 'willing', 'eager'],
  inflateOthers: ['none', 'reluctant', 'indifferent', 'willing', 'eager', 'obsessed', 'sadistic'],
  popOthers: ['none', 'avoidant', 'careless', 'curious', 'willing', 'eager', 'sadistic'],
  pain: ['very_low', 'low', 'normal', 'high', 'very_high'],
  build: ['petite', 'slim', 'average', 'curvy', 'large'],
  emotions: ['neutral', 'happy', 'excited', 'aroused', 'horny', 'loving', 'submissive', 'dominant', 'shy', 'embarrassed',
    'confused', 'curious', 'playful', 'mischievous', 'defiant', 'bratty', 'eager', 'reluctant', 'resigned', 'stoic',
    'desperate', 'panicked', 'frightened', 'anxious', 'nervous', 'vulnerable', 'overwhelmed', 'sad', 'angry',
    'aggressive', 'drunk', 'dazed', 'exhausted', 'blissful', 'euphoric', 'smug', 'flirtatious', 'detached', 'fearful'],
};
const TRAITS = ['dominant', 'submissive', 'sadistic', 'psychopathic', 'sensual', 'sexual'];
// Belly volume at 100% by build — the Creator's generated characters sit at 6500–7200cc.
const VOLUME_BY_BUILD = { petite: 5500, slim: 6000, average: 6800, curvy: 7500, large: 8500 };
const INFLATION_RE = /\b(inflat\w*|bloat\w*|belly\s*(expan|swell|grow)\w*|swell\w*|pump\w*|enema|balloon\w*|stuff\w*|blimp\w*|burst\w*|pop(ped|ping|s)?\b|expan\w*|distend\w*)/gi;

const pick = (v, list, dflt) => (list.includes(String(v || '').toLowerCase().trim()) ? String(v).toLowerCase().trim() : dflt);
const pct = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null; };
const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').replace(/^["'*\s]+|["'*\s]+$/g, '').slice(0, max).trim();

function guessGender(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  const f = (t.match(/\b(she|her|hers|herself|woman|girl|lady)\b/g) || []).length;
  const m = (t.match(/\b(he|him|his|himself|man|boy|guy)\b/g) || []).length;
  if (f > m * 1.5 && f >= 3) return 'female';
  if (m > f * 1.5 && m >= 3) return 'male';
  return '';
}

// Heuristic fallback — only what text alone can say with some confidence.
function heuristics(character, cardText) {
  const hits = (String(cardText).match(INFLATION_RE) || []).length;
  return {
    gender: guessGender(`${character.description} ${character.personality}`),
    inflationThemed: hits >= 3,
  };
}

function buildPrompt(character, story) {
  const greet = `GREETING 1:\n${String(story.welcomeMessages?.[0]?.text || '').slice(0, 2000)}`;
  return `You are filling in a character profile for an inflation-fetish roleplay app from an imported character card. Read the card and answer ONLY with one JSON object.

NAME: ${character.name}
DESCRIPTION:
${String(character.description || '').slice(0, 4000)}

PERSONALITY:
${String(character.personality || '').slice(0, 1500)}

SCENARIO:
${String(story.scenarios?.[0]?.text || '').slice(0, 1500)}

${greet}

JSON fields (use exactly these keys and only the listed values):
{
  "gender": ${ENUMS.gender.map(x => `"${x}"`).join(' | ')},
  "tagline": "<3-6 short phrases joined by ' · ' — e.g. 'Bratty · Older sister · Lake house · Teases relentlessly'>",
  "voice": "<one sentence: HOW they talk (tone, vocabulary, verbal habits) — written as an instruction, e.g. 'Speak in clipped, sarcastic one-liners and call everyone kiddo.'>",
  "obsession": "<what they fixate on most, under 12 words, or ''>",
  "traits": { ${TRAITS.map(t => `"${t}": 0-100`).join(', ')} },
  "inflatable": true | false   (is THIS character themselves meant to be inflated / bloated / filled in the story?),
  "knowledge": ${ENUMS.knowledge.map(x => `"${x}"`).join(' | ')}   (how well they understand inflation; "unaware" if the card never touches it),
  "inflateDesire": ${ENUMS.inflateDesire.map(x => `"${x}"`).join(' | ')}   (wanting to BE inflated),
  "popDesire": ${ENUMS.popDesire.map(x => `"${x}"`).join(' | ')}   (wanting to BE popped),
  "inflateOthers": ${ENUMS.inflateOthers.map(x => `"${x}"`).join(' | ')},
  "popOthers": ${ENUMS.popOthers.map(x => `"${x}"`).join(' | ')},
  "painTolerance": ${ENUMS.pain.map(x => `"${x}"`).join(' | ')},
  "build": ${ENUMS.build.map(x => `"${x}"`).join(' | ')},
  "outfit": "<what ${character.name} is wearing at the start of GREETING 1, under 12 words — from the greeting, else the description; '' if never stated>",
  "mood": "<${character.name}'s mood at the start of GREETING 1, one of: ${ENUMS.emotions.join(', ')}>"
}`;
}

function parseJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

/**
 * Fill a freshly converted V2/V3 character in place. `deps` = { llmService, settings, timeoutMs }.
 * Returns { filled: [field names], via: 'llm' | 'heuristics' }.
 */
async function enrichImportedCharacter(character, deps = {}) {
  const story = character.stories?.[0] || {};
  const v = character.extensions?.v2v3Import || {};
  const cardText = [character.description, character.personality, ...(story.scenarios || []).map(s => s.text), ...(story.welcomeMessages || []).map(w => w.text)].join('\n');
  const h = heuristics(character, cardText);
  const filled = [];
  const setIfEmpty = (obj, key, val) => { if (val === undefined || val === null || val === '') return; if (obj[key] === undefined || obj[key] === null || obj[key] === '') { obj[key] = val; filled.push(key); } };

  let r = null;
  if (deps.llmService && deps.settings?.llm) {
    try {
      const call = deps.llmService.generate({ prompt: buildPrompt(character, story), settings: { ...deps.settings.llm, maxTokens: 900, temperature: 0.2, stopSequences: [], streaming: false, trimIncompleteSentences: false } });
      const res = await Promise.race([call, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), deps.timeoutMs || 60000))]);
      r = parseJson(res?.text);
      if (!r) console.warn('[Import] card enrichment: model answer was not JSON — using heuristics:', String(res?.text || '').slice(-600));
    } catch (e) { console.warn('[Import] card enrichment LLM failed — using heuristics:', e?.message || e); }
  }

  // ---- Identity ----
  setIfEmpty(character, 'gender', r ? pick(r.gender, ENUMS.gender, h.gender) : h.gender);
  setIfEmpty(character, 'shortDescription', r ? oneLine(r.tagline, 120) : (v.tags || []).slice(0, 5).join(' · '));
  if (r) {
    setIfEmpty(character, 'hardInstruct', oneLine(r.voice, 300));
    setIfEmpty(character, 'obsessions', oneLine(r.obsession, 120));
  }

  // ---- Nature (trait sliders live on every story) ----
  if (r?.traits && typeof r.traits === 'object') {
    const attrs = {};
    for (const t of TRAITS) { const n = pct(r.traits[t]); if (n !== null) attrs[t] = n; }
    if (Object.keys(attrs).length) {
      for (const st of character.stories || []) st.attributes = { ...attrs, ...(st.attributes || {}) };
      filled.push('traits');
    }
  }

  // ---- Inflation ----
  const themed = r ? (r.inflatable === true || pick(r.knowledge, ENUMS.knowledge, 'unaware') !== 'unaware') : h.inflationThemed;
  const inflatable = r ? r.inflatable === true : h.inflationThemed;
  if (character.isPumpable === undefined) { character.isPumpable = inflatable; filled.push('isPumpable'); }
  setIfEmpty(character, 'charInflateKnowledge', r ? pick(r.knowledge, ENUMS.knowledge, themed ? 'informed' : 'unaware') : (themed ? 'informed' : 'unaware'));
  if (r) {
    setIfEmpty(character, 'charInflateDesire', pick(r.inflateDesire, ENUMS.inflateDesire, 'neutral'));
    setIfEmpty(character, 'charPopDesire', pick(r.popDesire, ENUMS.popDesire, 'terrified'));
    setIfEmpty(character, 'desireToInflateOthers', pick(r.inflateOthers, ENUMS.inflateOthers, 'none'));
    setIfEmpty(character, 'desireToPopOthers', pick(r.popOthers, ENUMS.popOthers, 'none'));
  }
  setIfEmpty(character, 'painTolerance', r ? pick(r.painTolerance, ENUMS.pain, 'normal') : 'normal');
  setIfEmpty(character, 'volumeAt100', VOLUME_BY_BUILD[r ? pick(r.build, ENUMS.build, 'average') : 'average']);
  if (character.isPumpable) {
    // Same defaults a Creator-made inflatable character gets: the story drives their (simulated) pump.
    setIfEmpty(character, 'characterCalibrationTime', 120);
    setIfEmpty(character, 'charBurstPercent', 100);
    if (character.charSyncCalibrationWithPlayer === undefined) character.charSyncCalibrationWithPlayer = true;
    if (character.charPumpsFollowStory === undefined) { character.charPumpsFollowStory = true; filled.push('charPumpsFollowStory'); }
  }

  // ---- Per-greeting starting scene: outfit + mood ----
  for (const st of character.stories || []) {
    if (themed && !(st.dictionaryGroupIds || []).length) st.dictionaryGroupIds = ['dict-builtin-inflation-tools'];
    const first = r || {};
    const mood = pick(first.mood, ENUMS.emotions, '');
    if (mood && (!st.startingEmotion || st.startingEmotion === 'neutral')) { st.startingEmotion = mood; filled.push('startingEmotion'); }
    const base = { ...((st.startingSceneState || {}).base || {}) };
    if (!base.outfit && oneLine(first.outfit, 120)) { base.outfit = oneLine(first.outfit, 120); filled.push('outfit'); }
    if (!base.emotion && mood) base.emotion = mood;
    if (Object.keys(base).length) st.startingSceneState = { ...(st.startingSceneState || {}), base };
  }

  // ---- V3 post-history instructions: our per-card Author's Note (kept on top of the global prompt) ----
  const phi = String(v.preservedData?.post_history_instructions || '').trim();
  if (phi && !character.authorsNote) {
    const gp = String(deps.settings?.globalPrompt || '').trim();
    character.authorsNote = gp ? `${gp}\n\n${phi}` : phi;
    filled.push('authorsNote');
  }

  const via = r ? 'llm' : 'heuristics';
  console.log(`[Import] "${character.name}" enriched via ${via}: ${[...new Set(filled)].join(', ') || 'nothing to add'}`);
  return { filled: [...new Set(filled)], via };
}

module.exports = { enrichImportedCharacter };
