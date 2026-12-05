import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useError } from '../../context/ErrorContext';

// Generate → Persona: make a standalone player persona with the AI (separate from the Character
// Creator's "also create a persona" option). Fills every persona field — incl. body, belly shape,
// what characters call you, default outfit, likes and voice examples — then lets you review/edit
// before saving.
const GENDERS = [
  { value: 'female', label: 'Female', pronouns: 'she/her' },
  { value: 'male', label: 'Male', pronouns: 'he/him' },
  { value: 'nonbinary', label: 'Non-binary', pronouns: 'they/them' },
];
const TYPES = ['Shy', 'Nervous', 'Curious', 'Playful', 'Bratty', 'Defiant', 'Eager', 'Stoic', 'Sarcastic', 'Sweet', 'Proud', 'Clumsy'];
const DESIRES = ['terrified', 'reluctant', 'nervous', 'neutral', 'curious', 'eager', 'obsessed'];
const POPS = ['terrified', 'dreading', 'anxious', 'resigned', 'indifferent', 'curious', 'willing', 'eager'];
const BELLIES = ['swells round and forward', 'spreads wide across the hips', 'rides high under the ribs', 'sits low and heavy', 'grows evenly in every direction'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function PersonaGeneratorTab() {
  const { api, setPersonas, characters } = useApp();
  const [fitCardId, setFitCardId] = useState(''); // "fit to a card": design a player for that story
  const { showSuccess, showError } = useError();
  const [gender, setGender] = useState('female');
  const [ptype, setPtype] = useState('Nervous');
  const [desire, setDesire] = useState('nervous');
  const [body, setBody] = useState('');
  const [guidance, setGuidance] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(null);

  const generate = async () => {
    const g = GENDERS.find(x => x.value === gender) || GENDERS[0];
    setBusy(true);
    try {
      const fit = (characters || []).find(c => c.id === fitCardId);
      const fitStory = fit?.stories?.find(x => x.id === fit.activeStoryId) || fit?.stories?.[0];
      const fitScen = fitStory?.scenarios?.find(x => x.id === fitStory.activeScenarioId)?.text || fitStory?.scenarios?.[0]?.text || '';
      const fitBrief = fit ? `\nDesign them to fit THIS story — the main character is ${fit.name}: ${String(fit.description || '').slice(0, 600)}\nScenario: ${String(fitScen).slice(0, 600)}` : '';
      const prompt = `Create a PLAYER persona for an interactive inflation roleplay app — the person the user plays. They are ${g.label.toLowerCase()} (${g.pronouns}), personality type: ${ptype}, and feel ${desire} about being inflated.${body.trim() ? ` Body: ${body.trim()}.` : ''}${fitBrief}${guidance.trim() ? `\nCreator's guidance (must follow): ${guidance.trim()}` : ''}
Use EXACTLY this format, one field per line:
NAME: <first and last name>
APPEARANCE: <2 sentences: looks and style>
BODY: <short: height, build, notable features>
BELLY: <ONE of: ${BELLIES.join(' / ')}>
PERSONALITY: <6-8 comma-separated traits, then one sentence on how they act>
VOICE: <one sentence starting with "Speak like", a concrete modern speaking style>
LINES: <3 short example things they'd say, separated by " | ">
CALLME: <what others call them: name and maybe a nickname>
OUTFIT: <what they usually wear>
LIKES: <3 short comma-separated things they enjoy in a scene>
POP: <ONE word — how they feel about popping: ${POPS.join(', ')}>
PAIN: <ONE of: very_low, low, normal, high, very_high — their pain tolerance>
VOLUME: <a number of cc their belly holds at full capacity, between 3000 and 12000>
TRAITS: <0-100 each: dominant=N, submissive=N, sadistic=N, masochistic=N, sensual=N, sexual=N>`;
      const r = await api.generateText({ prompt, maxTokens: 520, temperature: 0.8, trimIncomplete: false });
      const t = String(r?.text || '');
      const grab = (k) => ((t.match(new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, 'im')) || [])[1] || '').trim().replace(/^["“]|["”]$/g, '');
      const oneOf = (v, list, d) => { const w = String(v).toLowerCase(); return list.find(x => w.includes(x)) || d; };
      const name = grab('NAME') || 'New Persona';
      let voice = grab('VOICE');
      if (voice && !/^speak like/i.test(voice)) voice = `Speak like ${voice}`;
      setDraft({
        displayName: name,
        pronouns: g.pronouns,
        appearance: grab('APPEARANCE'),
        personality: grab('PERSONALITY'),
        hardInstruct: voice,
        bodyProfile: grab('BODY'),
        bellyShape: oneOf(grab('BELLY'), BELLIES, ''),
        callMe: grab('CALLME') || name.split(' ')[0],
        defaultOutfit: grab('OUTFIT'),
        likes: grab('LIKES').split(',').map(x => x.trim()).filter(Boolean).join('\n'),
        voiceExamples: grab('LINES').split('|').map(x => x.trim()).filter(Boolean).join('\n'),
        inflationKnowledge: ['curious', 'eager', 'obsessed'].includes(desire) ? 'informed' : 'partial',
        inflationDesire: desire,
        popDesire: oneOf(grab('POP'), POPS, 'terrified'),
        painTolerance: oneOf(grab('PAIN'), ['very_low', 'very_high', 'low', 'high', 'normal'], 'normal'),
        volumeAt100: Math.max(0, Math.min(20000, parseInt((grab('VOLUME').match(/\d+/) || [0])[0], 10) || 0)),
        responseContext: '',
        relationshipWithInflation: '',
        attributes: Object.fromEntries(['dominant', 'submissive', 'sadistic', 'masochistic', 'sensual', 'sexual']
          .map(k => [k, Math.max(0, Math.min(100, parseInt(((grab('TRAITS').match(new RegExp(`${k}\\s*[=:]\\s*(\\d+)`, 'i')) || [])[1]) || '0', 10)))])
          .filter(([, v]) => v > 0)),
      });
    } catch (e) {
      showError(`Generation failed: ${e?.message || e}`);
    } finally { setBusy(false); }
  };

  const save = async () => {
    try {
      const created = await api.createPersona(draft);
      if (typeof setPersonas === 'function' && created) setPersonas(prev => [...(prev || []), created]);
      showSuccess(`Persona “${draft.displayName}” created — find it in the Personas tab.`);
      setDraft(null);
    } catch (e) { showError(`Could not save persona: ${e?.message || e}`); }
  };

  const field = (k, label, rows = 1) => (
    <div className="form-group" key={k}>
      <label>{label}</label>
      {rows > 1
        ? <textarea rows={rows} value={draft[k] || ''} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
        : <input type="text" value={draft[k] || ''} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />}
    </div>
  );

  return (
    <div style={{ padding: '8px 4px', maxWidth: 720 }}>
      <p className="section-hint">Generate a player persona on its own. Everything it fills in is editable before you save.</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
        <div className="form-group"><label>Gender</label>
          <select value={gender} onChange={(e) => setGender(e.target.value)}>{GENDERS.map(g => <option key={g.value} value={g.value}>{g.label}</option>)}</select></div>
        <div className="form-group"><label>Personality</label>
          <select value={ptype} onChange={(e) => setPtype(e.target.value)}>{TYPES.map(t => <option key={t}>{t}</option>)}</select></div>
        <div className="form-group"><label>Feels about inflation</label>
          <select value={desire} onChange={(e) => setDesire(e.target.value)}>{DESIRES.map(d => <option key={d} value={d}>{d}</option>)}</select></div>
        <button type="button" className="btn btn-sm btn-secondary" style={{ marginBottom: 12 }}
          onClick={() => { setGender(pick(GENDERS).value); setPtype(pick(TYPES)); setDesire(pick(DESIRES)); }}>🎲 Surprise me</button>
      </div>
      <div className="form-group"><label>Fit to a card <span className="section-hint">(optional — designs a player for that story)</span></label>
        <select value={fitCardId} onChange={(e) => setFitCardId(e.target.value)}>
          <option value="">— any story —</option>
          {(characters || []).filter(c => !c?.instructor?.enabled).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></div>
      <div className="form-group"><label>Body <span className="section-hint">(optional)</span></label>
        <input type="text" value={body} onChange={(e) => setBody(e.target.value)} placeholder="e.g. petite and curvy" /></div>
      <div className="form-group"><label>Guidance <span className="section-hint">(optional)</span></label>
        <textarea rows={2} value={guidance} onChange={(e) => setGuidance(e.target.value)} placeholder="Anything specific — job, age range, vibe, backstory…" /></div>
      <button type="button" className="btn btn-primary" onClick={generate} disabled={busy}>{busy ? 'Generating…' : draft ? 'Regenerate' : 'Generate persona'}</button>

      {draft && (
        <div style={{ marginTop: 14, borderTop: '1px solid var(--border-color, #3d4147)', paddingTop: 10 }}>
          {field('displayName', 'Name')}
          {field('appearance', 'Appearance', 2)}
          {field('bodyProfile', 'Body')}
          {field('personality', 'Personality', 2)}
          {field('hardInstruct', 'Voice (Hard Instruct)')}
          {field('voiceExamples', 'How they talk (one per line)', 3)}
          {field('callMe', 'What characters call them')}
          {field('defaultOutfit', 'Default outfit')}
          {field('likes', 'Likes (one per line)', 3)}
          <p className="section-hint">Belly: {draft.bellyShape || 'not specified'} · Desire: {draft.inflationDesire} · Pop: {draft.popDesire} · Pain tolerance: {String(draft.painTolerance).replace('_', ' ')} · Volume: {draft.volumeAt100 ? `${draft.volumeAt100.toLocaleString()} cc` : '—'} · Traits: {Object.entries(draft.attributes || {}).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}. Add soft/hard limits after saving (Personas → edit).</p>
          <button type="button" className="btn btn-primary" onClick={save}>Save persona</button>
        </div>
      )}
    </div>
  );
}

export default PersonaGeneratorTab;
