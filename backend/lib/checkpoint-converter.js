// Backend copy of frontend/src/utils/checkpointConverter.js (keep the two in sync) — used by the
// startup migration that converts every card's classic checkpoints into Beats & Events.
// Convert a story's classic checkpoints into Beats (shared by the Beats & Events tab and the
// Character Creator). Lossless: every profile × range set becomes a beat set — steer text → ▬ While
// beats; sequential trigger blocks → ◆ At beats that run the ORIGINAL trigger list (same Fire% /
// gates / »); random blocks + Range Scripts → While beats that roll / run each reply. Profiles get
// migratedToBeats (the old engine stops running their range content; the data stays as a backup).
// Returns a story PATCH, or null when there's nothing to convert.
const RANGE_KEYS = { '1-10': [0, 10], '11-20': [11, 20], '21-30': [21, 30], '31-40': [31, 40], '41-50': [41, 50], '51-60': [51, 60], '61-70': [61, 70], '71-80': [71, 80], '81-90': [81, 90], '91-100': [91, 100], '100+': [100, 200] };
const rid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function convertStoryCheckpointsToBeats(story) {
  if (!story || story.checkpointsMigrated) return null;
  const profs = story.checkpointProfiles || [];
  const normT = (v) => Array.isArray(v) ? { sequential: v, random: [] } : { sequential: v?.sequential || [], random: v?.random || [] };
  const hasRef = (r) => !!(r && ((r.inline?.nodes || []).length || r.treeId));
  const cc = story.characterCheckpoints || {};
  const ccBeats = () => Object.entries(RANGE_KEYS).flatMap(([k, [from, to]]) => {
    const v = cc[k];
    const t = String(typeof v === 'string' ? v : (v?.mainTheme || '')).trim();
    return t ? [{ id: rid('bt'), label: `Char ${k}%`, body: 'base', mode: 'while', from, to, steer: t, when: '' }] : [];
  });
  const newSets = [];
  let defaultSetId = null;
  const nprofs = profs.map(p => {
    const sets = p.rangeSets?.length ? p.rangeSets
      : [{ id: `legacy-${p.id}`, name: 'Default', ranges: p.ranges || {}, checkpointTriggers: p.checkpointTriggers || {}, treeRefs: { ranges: p.treeRefs?.ranges || {} } }];
    for (const rs of sets) {
      const beats = [];
      for (const [k, [from, to]] of Object.entries(RANGE_KEYS)) {
        for (const [axis, body] of [['player', 'player'], ['char', 'base']]) {
          const theme = axis === 'player' ? String(rs.ranges?.[k]?.mainTheme || '').trim() : '';
          const t = normT(rs.checkpointTriggers?.[`${axis}-${k}`]);
          const script = rs.treeRefs?.ranges?.[`${axis}-${k}`];
          if (theme || hasRef(script) || t.random.length) {
            beats.push({ id: rid('bt'), label: `${axis === 'char' ? 'Char ' : ''}Range ${k}%`, body, mode: 'while', from, to, steer: theme, when: '',
              ...(hasRef(script) ? { actions: script } : {}), ...(t.random.length ? { randomBlocks: t.random } : {}) });
          }
          if (t.sequential.length) {
            beats.push({ id: rid('bt'), label: `${axis === 'char' ? 'Char ' : ''}Entering ${k}%`, body, mode: 'at', at: from === 0 ? 0 : from - 0.5,
              chance: 100, repeat: false, steer: '', steerReplies: 3, eventId: '', when: '', sequence: t.sequential });
          }
        }
      }
      beats.push(...ccBeats());
      const set = { id: rid('bs'), name: sets.length > 1 ? `${p.name} / ${rs.name}` : (p.name || 'Converted'), beats, fromProfile: p.id, fromRangeSet: rs.id };
      newSets.push(set);
      if (p.id === (story.defaultCheckpointProfileId || profs[0]?.id) && rs.id === (p.defaultRangeSetId || sets[0].id)) defaultSetId = set.id;
    }
    return { ...p, migratedToBeats: true };
  });
  if (!newSets.some(x => x.beats.length)) return null;
  return {
    beatSets: [...(story.beatSets || []), ...newSets],
    checkpointProfiles: nprofs,
    defaultBeatSetId: defaultSetId || newSets[0].id,
    ...(Object.keys(cc).length ? { characterCheckpointsMigrated: true } : {}),
    checkpointsMigrated: true,
    _newSetCount: newSets.length,
  };
}
module.exports = { RANGE_KEYS, convertStoryCheckpointsToBeats };
