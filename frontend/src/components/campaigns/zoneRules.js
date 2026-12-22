// Equipment rules — mirror of backend/lib/zones.js (validTargets / equipPoints). An equipped
// instance is { id, itemId, on: { slot } | { item: <instanceId> } }; a slot or item holds one thing.
export const newId = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function validTargets(world, equipped, itemId) {
  const item = (world?.items || []).find(i => i.id === itemId);
  if (!item) return [];
  const usedSlots = new Set(equipped.filter(e => e.on?.slot).map(e => e.on.slot));
  const usedParents = new Set(equipped.filter(e => e.on?.item).map(e => e.on.item));
  const out = [];
  for (const s of item.attachTo?.slots || []) if (!usedSlots.has(s)) out.push({ slot: s });
  for (const e of equipped) if ((item.attachTo?.items || []).includes(e.itemId) && !usedParents.has(e.id)) out.push({ item: e.id });
  return out;
}

export function equipPoints(world, equipped) {
  let p = 0;
  for (const e of equipped) {
    const it = (world?.items || []).find(i => i.id === e.itemId);
    if (it && !it.activeOnly) p += Number(it.burstPoints) || 0;
  }
  return Math.round(p * 100) / 100;
}

// Remove an equipped instance and everything attached below it; all of them return to the inventory.
export function unequip(char, instId) {
  const drop = new Set([instId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of char.equipped) if (e.on?.item && drop.has(e.on.item) && !drop.has(e.id)) { drop.add(e.id); grew = true; }
  }
  const back = char.equipped.filter(e => drop.has(e.id)).map(({ id, itemId }) => ({ id, itemId }));
  return { ...char, equipped: char.equipped.filter(e => !drop.has(e.id)), inventory: [...char.inventory, ...back] };
}
