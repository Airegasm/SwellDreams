/**
 * Typed commands for campaign play ("go lab", "look mara", "fit nozzle to ivy", "pump ivy 5").
 *
 * parse() returns { action } (an engine action), { look }, { help }, { end }, { error }, or null when
 * the text is roleplay. Bare text only counts as a command when the WHOLE line resolves to things that
 * really are here, so "take it easy" or "look at me" stay roleplay. A leading "/" insists on a command
 * and reports what went wrong instead.
 */
const { validTargets } = require('./zones');

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}%' -]/gu, ' ').replace(/\s+/g, ' ').trim();
const strip = (s) => norm(s).replace(/^(?:to|at|the|a|an|my|into|in|on|with)\s+/, '').replace(/^(?:the|a|an|my)\s+/, '').trim();

// The one entry whose name matches: exact, then first name / whole word, then prefix. Ties = no match.
function find(list, text, nameOf) {
  const q = strip(text).replace(/'s$/, '');
  if (!q) return null;
  const all = list.map(x => ({ x, n: norm(nameOf(x)) }));
  const tests = [n => n === q, n => n.split(' ')[0] === q, n => ` ${n} `.includes(` ${q} `), n => q.length >= 3 && n.split(' ').some(w => w.startsWith(q))];
  for (const t of tests) {
    const hit = all.filter(o => t(o.n));
    if (hit.length === 1 || (hit.length && hit.every(o => o.n === hit[0].n))) return hit[0].x;
  }
  return null;
}

const HELP = [
  'Just type to talk or act: whoever is here can answer. Everything below also works by clicking.',
  'Type a number (1, 2, 3…) to pick that suggestion. Enter in the empty box scrolls the story on.',
  'go <exit> · look · look <person or thing> · who · inventory · wait',
  'take <item> · drop <item> · fit <item> to <person> · remove <item> from <person>',
  'pump <person> [times] · start <pump> · stop <pump> · squeeze <person> · release <person>',
  'call <person> · send <person> back (people the campaign lets you call)',
  'struggle (when restrained) · free <person>',
  'sit, stand, lie… [on <furniture>] · done (finish the current interaction)',
  'Start with / to insist on a command (/go lab). Put words in "quotes" to always say them.',
].join('\n');

module.exports = function createZoneCommands({ person, live, inm, canCall = () => false, canSend = () => false }) {
  function parse(zone, world, save, input) {
    const raw = String(input || '').trim();
    const forced = raw.startsWith('/');
    const text = forced ? raw.slice(1).trim() : raw;
    if (!text || (!forced && (/["“”*\n]/.test(text) || text.length > 80))) return null;
    const fail = (error) => (forced ? { error } : null);
    const words = norm(text).split(' ');
    const verb = words[0];
    const rest = words.slice(1).join(' ');
    // "Wait!" / "Stop?" with punctuation is someone talking, not a command.
    if (!forced && /[!?…]|\.\s*$|,/.test(text)) return null;

    const pid = save.activePersonaId;
    const pst = save.chars[pid];
    const room = zone.rooms.find(r => r.id === pst?.roomId);
    if (!pst || !room) return fail('You are nowhere.');
    const me = person(zone, pid);
    const here = live(zone).filter(c => save.chars[c.id]?.roomId === room.id);
    const who = (t) => (/^(me|myself|self)$/.test(strip(t)) ? me : find(here, t, c => c.name));
    const name = (i) => inm(world, i);
    const ground = save.ground[room.id] || [];
    const exits = room.exits.map(x => ({ ...x, room: zone.rooms.find(r => r.id === x.to)?.name || '' }));
    const exitFor = (t) => find(exits, t, x => x.label || x.room) || find(exits, t, x => x.room);
    const gear = (c) => save.chars[c.id].equipped.map(e => ({ e, c }));
    const itemDef = (e) => world.items.find(i => i.id === e.itemId);

    if (/^(help|\?|commands)$/.test(text.toLowerCase())) return { help: HELP };
    if (/^(look|l|examine|x|inspect)$/.test(verb)) {
      if (!rest || /^(around|room|here)$/.test(rest)) return { look: { type: 'room' } };
      if (!forced && /^at me$/.test(rest)) return null; // said to someone
      const c = who(rest);
      if (c) return { look: { type: 'person', id: c.id } };
      const it = find([...ground, ...pst.inventory, ...here.flatMap(p => save.chars[p.id].equipped)], rest, name);
      if (it) return { look: { type: 'item', id: it.id } };
      const f = find(room.furniture || [], rest, x => x.name);
      return f ? { look: { type: 'furniture', id: f.id } } : fail(`You don't see “${rest}” here.`);
    }
    if (/^(inventory|inv|i)$/.test(text.toLowerCase())) return { look: { type: 'inventory' } };
    if (/^who$/.test(text.toLowerCase())) return { look: { type: 'who' } };
    if (/^(wait|z)$/.test(text.toLowerCase())) return { action: { type: 'wait' } };
    if (/^done$/.test(text.toLowerCase())) return save.interaction?.ixId ? { end: true } : fail('There is no interaction to finish.');

    if (/^(go|walk|enter|head)$/.test(verb)) {
      const ex = exitFor(rest);
      return ex ? { action: { type: 'move', exitId: ex.id } } : fail(rest ? `There is no way to “${rest}” from here.` : 'Go where?');
    }
    if ((/^(take|get|grab)$/.test(verb) && !/^get (free|loose)\b/.test(text.toLowerCase())) || /^pick up /.test(`${text.toLowerCase()} `)) {
      const what = verb === 'pick' ? rest.replace(/^up\s*/, '') : rest;
      const g = find(ground, what, name);
      return g ? { action: { type: 'pickup', instId: g.id } } : fail(`There is no “${what}” to take.`);
    }
    if (verb === 'drop') {
      const i = find(pst.inventory, rest, name);
      return i ? { action: { type: 'drop', instId: i.id } } : fail(`You aren't carrying “${rest}”.`);
    }
    if (/^(fit|equip|wear|attach|connect|use)$/.test(verb)) {
      const m = rest.match(/^(.+?)\s+(?:to|on|onto|into)\s+(.+)$/);
      const T = m ? who(m[2]) : me;
      const inst = find([...pst.inventory, ...ground.filter(g => itemDef(g)?.stationary)], m ? m[1] : rest, name);
      if (!inst || !T) return fail(!inst ? `You aren't carrying “${m ? m[1] : rest}”.` : `Nobody called “${m[2]}” is here.`);
      const spot = validTargets(world, save.chars[T.id].equipped, inst.itemId)[0];
      if (!spot) return fail(`${name(inst)} doesn't fit anywhere on ${T.name} right now.`);
      return { action: { type: ground.includes(inst) ? 'connect' : 'equip', charId: T.id, instId: inst.id, on: spot } };
    }
    if (/^(remove|unequip|detach)$/.test(verb)) {
      const m = rest.match(/^(.+?)\s+(?:from|off)\s+(.+)$/);
      const pool = (m ? [who(m[2])].filter(Boolean) : here).flatMap(gear);
      const g = find(pool, m ? m[1] : rest, o => name(o.e));
      return g ? { action: { type: 'unequip', charId: g.c.id, instId: g.e.id } } : fail(`Nothing like “${rest}” is fitted here.`);
    }
    if (/^(start|stop)$/.test(verb) || /^(switch|turn) (on|off) /.test(`${norm(text)} `)) {
      const on = verb === 'start' || words[1] === 'on';
      const what = /^(start|stop)$/.test(verb) ? rest : words.slice(2).join(' ');
      if (!on && /^squeezing/.test(what)) {
        const T = what === 'squeezing' ? here.find(c => save.squeezing.includes(c.id)) : who(what.replace(/^squeezing\s*/, ''));
        return T && save.squeezing.includes(T.id) ? { action: { type: 'squeeze', charId: T.id, on: false } } : fail('You are not squeezing them.');
      }
      const pumps = here.flatMap(gear).filter(o => itemDef(o.e)?.pump && itemDef(o.e).pumpKind !== 'manual' && save.running.includes(o.e.id) !== on);
      const p = (/^(the )?pump$/.test(what) && pumps.length === 1) ? pumps[0] : find(pumps, what, o => name(o.e));
      return p ? { action: { type: 'pump', charId: p.c.id, instId: p.e.id, on } } : fail(`No pump like “${what}” to ${on ? 'start' : 'stop'}.`);
    }
    if (verb === 'pump') {
      const m = rest.match(/^(.*?)(?:\s+x?(\d{1,2})(?:\s*(?:times|x))?)?$/);
      const T = m && m[1] ? who(m[1]) : null;
      if (!T) return fail(`Pump who?`);
      const e = save.chars[T.id].equipped.find(x => itemDef(x)?.pump && itemDef(x).pumpKind === 'manual');
      if (!e) return fail(`${T.name} has no hand pump fitted.`);
      return { action: { type: 'manual', charId: T.id, instId: e.id, count: Number(m[2]) || ((itemDef(e).ccPerUse || 40) >= 100 ? 2 : 5) } };
    }
    if (/^(call|summon|fetch)$/.test(verb)) {
      const c = find(live(zone).filter(x => x.kind === 'char' && save.chars[x.id]?.roomId !== room.id), rest.replace(/^for /, '').replace(/ in$/, ''), x => x.name);
      return c && canCall(zone, world, save, pid, c) ? { action: { type: 'call', charId: c.id } } : fail(c ? `You can't call ${c.name} here.` : `There is nobody called “${rest}” to call.`);
    }
    if (/^(send|dismiss)$/.test(verb)) {
      const c = find(here.filter(x => x.id !== pid), rest.replace(/ (back|away|out|home)$/, ''), x => x.name);
      return c && canSend(zone, world, save, c) ? { action: { type: 'dismiss', charId: c.id } } : fail(c ? `${c.name} belongs here.` : `Nobody called “${rest}” is here.`);
    }
    if (/^(struggle|escape)$/.test(text.toLowerCase()) || /^(struggle|get|break) (free|loose)$/.test(text.toLowerCase())) return pst.restraint ? { action: { type: 'struggle' } } : fail("You aren't restrained.");
    if (/^(free|untie|unstrap|uncuff|release)$/.test(verb)) {
      const T = who(rest);
      if (T && T.id !== pid && save.chars[T.id].restraint && !(verb === 'release' && save.squeezing.includes(T.id))) return { action: { type: 'free', charId: T.id } };
      if (T?.id === pid && pst.restraint) return { action: { type: 'struggle' } };
      if (verb !== 'release') return fail(T ? `${T.name} isn't restrained.` : `Nobody called “${rest}” is here.`);
    }
    if (/^(squeeze|release)$/.test(verb)) {
      const T = who(rest.replace(/\s*(belly|stomach|tummy)$/, ''));
      return T && T.id !== pid ? { action: { type: 'squeeze', charId: T.id, on: verb === 'squeeze' } } : fail(`Nobody called “${rest}” to ${verb}.`);
    }
    // Poses: the World's own names ("sit", "sitting", "kneel on couch").
    const stem = (w) => norm(w).split(' ')[0].replace(/ing$/, '').replace(/(.)\1$/, '$1').replace(/^ly$/, 'lie').replace(/e$/, '');
    const pose = world.poses.find(p => stem(p.name) === stem(verb));
    if (pose) {
      const m = rest.replace(/^(down|up|back)\s*/, '');
      const f = m ? find(room.furniture || [], m, x => x.name) : null;
      if (!m || f || /^(on )?(the )?(floor|ground)$/.test(m)) return { action: { type: 'pose', pose: pose.id, on: f?.id || '' } };
      return fail(`There is no “${strip(m)}” here.`);
    }
    // Just the name of an exit walks there.
    const direct = exits.find(x => [norm(x.label), norm(x.room)].includes(norm(text)));
    if (direct) return { action: { type: 'move', exitId: direct.id } };
    return fail(`Unknown command “${verb}”. Type help for the list.`);
  }
  /**
   * What the player can type right now, as short commands for the panel above the text box. Built from
   * the game state on every look, and each one is checked with parse(), so nothing here ever fails.
   * role: a player on the receiving end isn't shown the equipment commands (they still work).
   */
  function available(zone, world, save, role, blocked = () => '') {
    const pst = save.chars[save.activePersonaId];
    const room = zone.rooms.find(r => r.id === pst?.roomId);
    if (!pst || !room) return [];
    const low = (t) => String(t || '').toLowerCase();
    const others = live(zone).filter(c => c.id !== save.activePersonaId && save.chars[c.id]?.roomId === room.id && save.chars[c.id].status !== 'dead');
    const def = (i) => world.items.find(x => x.id === i.itemId);
    const floor = save.ground[room.id] || [];
    const pose = (re) => world.poses.find(p => re.test(p.name));
    const sit = pose(/^sit/i); const stand = pose(/^stand/i);
    const out = [];
    if (pst.restraint) out.push('struggle');
    out.push(...room.exits.map(x => `go ${low(x.label || zone.rooms.find(r => r.id === x.to)?.name)}`), 'look');
    if (stand && pst.pose !== stand.id) out.push('stand');
    if (sit) out.push(...(room.furniture || []).filter(f => pst.poseOn !== f.id).slice(0, 3).map(f => `sit on ${low(f.name)}`));
    out.push(...others.slice(0, 6).map(c => `look ${low(c.name)}`));
    out.push(...others.filter(c => save.chars[c.id].restraint).map(c => `free ${low(c.name)}`));
    out.push(...floor.filter(g => !def(g)?.stationary).slice(0, 4).map(g => `take ${low(inm(world, g))}`));
    if (role !== 'receives') for (const c of others.slice(0, 4)) {
      const st = save.chars[c.id];
      out.push(...pst.inventory.filter(i => validTargets(world, st.equipped, i.itemId).length).slice(0, 3).map(i => `fit ${low(inm(world, i))} to ${low(c.name)}`));
      for (const e of st.equipped) if (def(e)?.pump) out.push(def(e).pumpKind === 'manual' ? `pump ${low(c.name)}` : `${save.running.includes(e.id) ? 'stop' : 'start'} ${low(inm(world, e))}`);
      out.push(`${save.squeezing.includes(c.id) ? 'release' : 'squeeze'} ${low(c.name)}`);
    }
    out.push(...live(zone).filter(c => canCall(zone, world, save, save.activePersonaId, c)).slice(0, 4).map(c => `call ${low(c.name)}`), ...others.filter(c => canSend(zone, world, save, c)).slice(0, 4).map(c => `send ${low(c.name)} back`));
    if (pst.inventory.length) out.push('inventory');
    if (save.interaction?.ixId) out.push('done');
    out.push('wait');
    return [...new Set(out)].filter((t) => { const c = parse(zone, world, save, `/${t}`); return c && !c.error && !(c.action && blocked(c.action)); }).slice(0, 24);
  }
  return { parse, available };
};
