// Mock volume display helpers. "Volume at 100%" (cc) lives on cards (volumeAt100), group members and
// personas; the current volume is capacity × that (mirrors backend charVolumeOf / [CharVolume]).

// Max cc for a card's base character or one of its members. Group base falls back to members[0].
export function maxVolumeFor(card, member, isBase) {
  const v = isBase ? (card?.volumeAt100 || member?.volumeAt100) : member?.volumeAt100;
  return Math.max(0, parseInt(v, 10) || 0);
}

// "4,250cc" for a capacity % against a max, or null when no volume is set.
export function ccText(capacity, maxCc) {
  if (!maxCc) return null;
  return `${Math.round(((Number(capacity) || 0) * maxCc) / 100).toLocaleString('en-US')}cc`;
}
