// Character Creator → Story Rules. The Creator still plans the story as stages, moments and reactions
// (its generation prompts are unchanged); this turns that plan into rules when the card is saved, so
// generated cards use the one automation system.
import { uid } from './ruleCatalog';

const node2step = (n) => {
  const p = n?.params || {};
  switch (n?.type) {
    case 'pump': {
      const s = { id: uid('s'), type: 'pump', who: p.who || 'player', state: p.state === 'off' ? 'off' : 'on', by: p.by || '' };
      if (p.state !== 'off' && p.durationMode === 'percent_until') Object.assign(s, { forMode: 'until', untilPercent: Number(p.duration) || 100, waitForIt: !!p.awaitCompletion });
      return s;
    }
    case 'set_scene_state': return { id: uid('s'), type: 'scene', who: p.who || 'player', field: p.field || 'emotion', value: p.value ?? '' };
    case 'ai_message': return { id: uid('s'), type: 'message', from: 'character', mode: p.llmEnhance === false ? 'exact' : 'ai', text: p.context || '' };
    case 'toast': return { id: uid('s'), type: 'message', from: 'toast', text: p.text || '' };
    default: return null;
  }
};
const nodes2steps = (nodes) => (Array.isArray(nodes) ? nodes : []).map(node2step).filter(Boolean);

function eventSteps(ev, events, depth = 0) {
  if (!ev || depth > 3) return [];
  const out = [];
  if (String(ev.steer?.text || '').trim()) out.push({ id: uid('s'), type: 'direct', text: ev.steer.text, replies: ev.steer.replies || 2 });
  const d = ev.direction || {};
  if (d.pick && d.pick !== 'off' && (d.options || []).length) {
    out.push({
      id: uid('s'), type: 'ask', mode: 'options', prompt: ev.name || 'What happens next?',
      decider: d.pick === 'char' ? 'character' : d.pick === 'random' ? 'random' : 'player', by: d.by || 'base',
      mandatory: !!d.mandatory, replies: d.replies || 2,
      options: d.options.map(o => ({
        id: uid('o'), label: o.short || o.label || o.text || 'Option', text: o.text || '',
        do: o.thenEventId ? eventSteps(events.find(e => e.id === o.thenEventId), events, depth + 1) : [],
      })),
    });
  }
  const dp = ev.devicePick;
  if (dp && (dp.deviceIds || []).length) {
    out.push({ id: uid('s'), type: 'item', state: 'on', item: dp.deviceIds[0], who: dp.on || 'player', by: dp.by || '' });
  }
  out.push(...nodes2steps(ev.actions?.inline?.nodes));
  if (ev.thenEventId) out.push(...eventSteps(events.find(e => e.id === ev.thenEventId), events, depth + 1));
  return out;
}

export function creatorStoryToRules(story) {
  const events = story.events || [];
  const evById = (id) => events.find(e => e.id === id);
  const welcomes = story.welcomeMessages || [];
  const rules = [];
  const once = { repeat: 'once', chance: 100, cooldown: 0, condition: '' };
  for (const bs of (story.beatSets || [])) {
    // Greetings that open with this beat set (a set no greeting names = the story default = all).
    const linked = welcomes.filter(w => w.beatSetId === bs.id).map(w => w.id);
    const greetings = linked.length && (story.beatSets || []).length > 1 ? linked : [];
    for (const b of (bs.beats || [])) {
      if (b.mode === 'while') {
        if (!String(b.steer || '').trim()) continue;
        rules.push({ id: uid('rule'), name: b.label ? `Stage ${b.label}` : `Stage ${b.from}–${b.to}%`, enabled: true,
          when: { type: 'capacity_within', who: b.body || 'player', from: b.from ?? 0, to: b.to ?? 100 },
          onlyIf: { repeat: 'always', chance: 100, cooldown: 0, condition: b.when || '', greetings },
          do: [{ id: uid('s'), type: 'direct', text: b.steer, replies: 1 }] });
        continue;
      }
      const steps = [];
      if (String(b.steer || '').trim()) steps.push({ id: uid('s'), type: 'direct', text: b.steer, replies: b.steerReplies || 2, ending: b.steerEnd || '' });
      if (b.eventId) steps.push(...eventSteps(evById(b.eventId), events));
      if (!steps.length) continue;
      const ev = b.eventId ? evById(b.eventId) : null;
      const words = (t) => String(t || '').replace(/[*"\[\]]/g, '').split(/\s+/).filter(Boolean).slice(0, 6).join(' ');
      const nm = ev?.name ? ev.name.replace(/^W\d+:\s*/, '') : `${b.at}% · ${words(b.steer) || b.label || 'moment'}`;
      rules.push({ id: uid('rule'), name: nm, enabled: true,
        when: { type: 'capacity_reaches', who: b.body || 'player', percent: b.at ?? 0, direction: 'up' },
        onlyIf: { ...once, chance: b.chance === '' || b.chance == null ? 100 : Number(b.chance), condition: b.when || '', greetings },
        do: steps });
    }
  }
  // Session Start + reactions (the scene profiles' scripts)
  for (const p of (story.checkpointProfiles || [])) {
    const tr = p.treeRefs || {};
    const ss = nodes2steps(tr.sessionStart?.inline?.nodes);
    const linked = welcomes.filter(w => w.checkpointProfileId === p.id).map(w => w.id);
    const greetings = linked.length && (story.checkpointProfiles || []).length > 1 ? linked : [];
    if (ss.length) rules.push({ id: uid('rule'), name: 'Session start', enabled: true, when: { type: 'session_start' }, onlyIf: { ...once, greetings }, do: ss });
    for (const r of (tr.events || [])) {
      const steps = eventSteps(evById(r.eventId), events);
      if (!steps.length) continue;
      const f = r.filter || {};
      if (r.event === 'player_speaks' && String(f.keywords || '').trim()) {
        rules.push({ id: uid('rule'), name: (r.name || 'Keyword reaction').replace(/^W\d+:\s*/, ''), enabled: r.enabled !== false,
          when: { type: 'player_says', keywords: f.keywords, wholeWords: f.matchWholeWords !== false },
          onlyIf: { repeat: 'always', chance: 100, cooldown: Number(f.cooldown) || 4, condition: '', greetings }, do: steps });
      } else if (r.event === 'random') {
        rules.push({ id: uid('rule'), name: (r.name || 'Interruption').replace(/^W\d+:\s*/, ''), enabled: r.enabled !== false,
          when: { type: 'each_reply' },
          onlyIf: { repeat: 'always', chance: Math.max(1, Number(f.probability) || 10), cooldown: 3, condition: '', greetings }, do: steps });
      }
    }
  }
  return rules;
}

// Strip the Creator's intermediate plan off the story once it's been turned into rules.
export function finalizeCreatorStory(story) {
  story.rules = creatorStoryToRules(story);
  delete story.beatSets; delete story.defaultBeatSetId; delete story.events;
  story.checkpointProfiles = (story.checkpointProfiles || []).map(p => ({ id: p.id, name: p.name, rules: p.rules || '' }));
  for (const w of (story.welcomeMessages || [])) delete w.beatSetId;
  return story;
}
