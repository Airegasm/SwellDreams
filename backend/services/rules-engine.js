// ============================================================================
// Story Rules — the ONE automation system (plan: .claude/plans/rules-rebuild-2026-12-05.md)
//
//   Rule = WHEN → ONLY IF → DO
//
// Every rule lives on the story (story.rules) or in the shared library (rules-library.json, linked by
// id). A rule fires from its WHEN, passes its ONLY IF (condition, chance, once / N times / always,
// cooldown, greeting scope) and then its DO steps run as an independent RUN.
//
// Runs are plain continuations (a stack of {steps, index} frames) — there are no gotos — so any number
// of runs can be waiting at once (capacity, replies, seconds, », words). Questions to the player queue:
// exactly one is on screen at a time; the rest wait their turn. Actions reuse the server's existing,
// working implementations via deps.exec (executeTrigger) — this module owns only the flow.
// ============================================================================

const MAX_FRAMES = 40;
const MAX_STEPS_PER_RUN = 400; // runaway-loop guard (Repeat without an exit)

function createRulesEngine(deps) {
  const {
    sessionState, broadcast, log = console.log,
    getActive,        // () => { card, story }
    getLibraryRules,  // () => [Rule]
    exec,             // async (legacyTrigger, source, card, settings) — executeTrigger
    deliverInReply,   // (text, llmEnhance) — weave a message into the reply being built
    addSteer,         // (text, replies, source, endText, rounds)
    sub,              // (text) => text with variables resolved
    evalCondition,    // (cond) => bool   ([If] syntax without brackets)
    capacityOf,       // (key, card) => number
    peopleOf,         // (card) => [{ key, name }]   player + base + members
    pickByChar,       // async (pickerName, options[{short,text}], count, context) => [idx]
    setVariable,      // (name, op, value)
    getSettings,      // () => settings
    llmOptions,       // async (prompt, n) => [label]   (Ask → AI suggests options)
    loadGame,         // (gameId, card) => game | null
  } = deps;

  // ---------------------------------------------------------------------------------------------
  // State (persisted with the session: sessionState.rules)
  // ---------------------------------------------------------------------------------------------
  const st = () => {
    if (!sessionState.rules || typeof sessionState.rules !== 'object') sessionState.rules = {};
    const r = sessionState.rules;
    r.state = r.state || {};         // per rule: { count, lastReply, armed:{}, inRange:{}, condWas }
    r.overrides = r.overrides || {}; // per rule: true/false (Turn on/off)
    r.replyCount = r.replyCount || 0;
    return r;
  };
  const ruleState = (id) => (st().state[id] = st().state[id] || { count: 0, lastReply: -1e9, armed: {}, inRange: {}, condWas: false });

  const runs = new Map();     // runId → run
  const askQueue = [];        // runIds waiting to show a question
  let askShown = null;        // runId whose question is on screen
  let runSeq = 0;

  // ---------------------------------------------------------------------------------------------
  // Rules lookup
  // ---------------------------------------------------------------------------------------------
  function allRules() {
    const { story } = getActive();
    const own = Array.isArray(story?.rules) ? story.rules : [];
    const lib = (() => { try { return getLibraryRules() || []; } catch (e) { return []; } })();
    const linked = (story?.linkedRules || []).map(id => lib.find(r => r.id === id)).filter(Boolean);
    return [...own, ...linked].filter(r => r && r.id && r.when);
  }
  function findRule(ref) {
    if (!ref) return null;
    const all = allRules();
    const lib = (() => { try { return getLibraryRules() || []; } catch (e) { return []; } })();
    const low = String(ref).toLowerCase();
    return all.find(r => r.id === ref) || all.find(r => String(r.name || '').toLowerCase() === low)
      || lib.find(r => r.id === ref) || lib.find(r => String(r.name || '').toLowerCase() === low) || null;
  }
  const isOn = (rule) => {
    const ov = st().overrides[rule.id];
    return ov === undefined ? rule.enabled !== false : !!ov;
  };

  // ---------------------------------------------------------------------------------------------
  // ONLY IF
  // ---------------------------------------------------------------------------------------------
  function passes(rule, { ignoreChance = false } = {}) {
    if (!isOn(rule)) return false;
    const o = rule.onlyIf || {};
    const rs = ruleState(rule.id);
    const greetings = Array.isArray(o.greetings) ? o.greetings.filter(Boolean) : [];
    if (greetings.length) {
      const wm = sessionState.welcomeVariant?.wmId;
      if (!wm || !greetings.includes(wm)) return false;
    }
    const repeat = o.repeat || (rule.when?.type === 'button' || rule.when?.type === 'called' ? 'always' : 'once');
    if (repeat === 'once' && rs.count >= 1) return false;
    if (repeat === 'times' && rs.count >= Math.max(1, Number(o.times) || 1)) return false;
    const cd = Math.max(0, Number(o.cooldown) || 0);
    if (cd && st().replyCount - rs.lastReply < cd) return false;
    if (String(o.condition || '').trim()) {
      let ok = false;
      try { ok = !!evalCondition(String(o.condition)); } catch (e) { ok = false; }
      if (!ok) return false;
    }
    if (!ignoreChance) {
      const ch = o.chance === '' || o.chance == null ? 100 : Number(o.chance);
      if (Math.random() * 100 >= ch) return false;
    }
    return true;
  }

  // Fire = count it + start a run of its DO.
  function fire(rule, why, { delivery = 'standalone', vars = {} } = {}) {
    const rs = ruleState(rule.id);
    rs.count++;
    rs.lastReply = st().replyCount;
    log(`[Rules] '${rule.name || rule.id}' fired (${why})`);
    return startRun(rule, rule.do || [], { delivery, vars });
  }

  // ---------------------------------------------------------------------------------------------
  // Runs
  // ---------------------------------------------------------------------------------------------
  function startRun(rule, steps, { delivery = 'standalone', vars = {} } = {}) {
    const run = {
      id: `run-${++runSeq}`, ruleId: rule?.id || null, ruleName: rule?.name || 'rule',
      frames: [{ steps: Array.isArray(steps) ? steps : [], i: 0, loop: null }],
      delivery, vars: { ...vars }, waiting: null, stepsRun: 0, stopped: false,
    };
    runs.set(run.id, run);
    return advance(run);
  }

  async function advance(run) {
    const { card } = getActive();
    const settings = getSettings();
    while (run.frames.length && !run.stopped) {
      const f = run.frames[run.frames.length - 1];
      if (f.i >= f.steps.length) {
        // A Repeat frame loops until its count / condition runs out.
        if (f.loop) {
          f.loop.done++;
          const more = f.loop.times ? f.loop.done < f.loop.times : true;
          const cond = String(f.loop.whileCond || '').trim();
          let ok = more;
          if (ok && cond) { try { ok = !!evalCondition(cond); } catch (e) { ok = false; } }
          if (ok && f.loop.done < 100) { f.i = 0; continue; }
        }
        run.frames.pop();
        continue;
      }
      const step = f.steps[f.i++];
      if (!step || typeof step !== 'object' || step.disabled) continue;
      if (++run.stepsRun > MAX_STEPS_PER_RUN) { log(`[Rules] '${run.ruleName}' stopped — too many steps (loop with no exit?)`); break; }
      let res;
      try { res = await runStep(run, step, card, settings); }
      catch (e) { log(`[Rules] step '${step.type}' in '${run.ruleName}' failed: ${e?.message || e}`); }
      if (res === 'wait') return run; // suspended — resumed by tick / answer / player message
      if (res === 'stop') { run.stopped = true; break; }
    }
    runs.delete(run.id);
    return run;
  }

  const pushFrame = (run, steps, loop = null) => {
    if (run.frames.length >= MAX_FRAMES) { log(`[Rules] '${run.ruleName}' — nesting too deep, branch skipped`); return; }
    run.frames.push({ steps: Array.isArray(steps) ? steps : [], i: 0, loop });
  };
  // Blank weight = 1; 0 switches a path off.
  const weightOf = (o) => { const n = o.weight == null || o.weight === '' ? 1 : Number(o.weight); return Number.isFinite(n) ? Math.max(0, n) : 1; };
  const pickWeighted = (all) => {
    const opts = all.filter(o => weightOf(o) > 0);
    const total = opts.reduce((n, o) => n + weightOf(o), 0);
    let r = Math.random() * total;
    for (const o of opts) { r -= weightOf(o); if (r <= 0) return o; }
    return opts[opts.length - 1];
  };
  const itemInUse = (who) => (sessionState.activeDevices || []).some(d => d.on === who && (!d.total || (d.used || 0) < d.total));
  const S = (t) => (t == null ? '' : String(sub(String(t))));

  // ---------------------------------------------------------------------------------------------
  // Steps
  // ---------------------------------------------------------------------------------------------
  async function runStep(run, s, card, settings) {
    const src = `rule:${run.ruleId || 'x'}`;
    const ex = (t) => exec(t, src, card, settings);
    switch (s.type) {
      // ---------------- Story ----------------
      case 'direct': {
        const text = S(s.text);
        if (text.trim()) addSteer(text, Math.max(1, Number(s.replies) || 3), `${src}:${s.id || ''}`, S(s.ending) || undefined, s.rounds || undefined);
        return;
      }
      case 'message': {
        const text = S(s.text);
        if (!text.trim()) return;
        const ai = s.mode !== 'exact';
        const from = s.from || 'character';
        if (from === 'toast') { broadcast('trigger_toast', { text, preset: s.style || 'midnight' }); return; }
        if (from === 'narrator') { await ex({ type: 'system_message', text }); return; }
        if (from === 'player') {
          if (ai && String(s.lead || '').trim()) { await ex({ type: 'impersonate', prependVerbatim: true, prependText: S(s.lead), context: text, maxTokens: Number(s.maxTokens) || undefined }); return; }
          await ex(ai ? { type: 'impersonate', context: text, maxTokens: Number(s.maxTokens) || undefined }
                      : { type: 'impersonate', prependVerbatim: true, prependText: text, context: 'Add nothing — the line above is the whole message.', maxTokens: 1 });
          return;
        }
        if (from === 'member' && s.member) { await ex({ type: 'ai_message_member', targetMember: s.member, context: text, llmEnhance: ai }); return; }
        if (run.delivery === 'inReply') deliverInReply(text, ai);
        else await ex({ type: 'ai_message', context: text, llmEnhance: ai });
        return;
      }
      case 'ask': return ask(run, s, card);
      case 'wait': return waitStep(run, s);
      case 'run': {
        const target = findRule(s.rule);
        if (!target) { log(`[Rules] Run rule: '${s.rule}' not found`); return; }
        if (s.stopOthers) stopAll(run.id);
        if (s.inline !== false) { pushFrame(run, target.do || []); return; } // runs as part of THIS run (sub-tree)
        startRun(target, target.do || [], { delivery: 'standalone' });
        return;
      }
      case 'toggle': {
        const on = s.on !== false;
        if (s.target === 'library') { await ex({ type: 'toggle_library_entry', reminderId: s.ref, enabled: on }); return; }
        if (s.target === 'dictionary') { await ex({ type: 'toggle_dictionary', termId: s.ref, enabled: on }); return; }
        const r = findRule(s.ref);
        if (r) { st().overrides[r.id] = on; broadcastButtons(); }
        return;
      }
      case 'stop': return 'stop';

      // ---------------- Body & pumps ----------------
      case 'pump': {
        const who = s.who || 'player';
        const state = s.state || 'on';
        if (state === 'manual') { await ex({ type: 'manual_pump', who, device: s.device === 'bike' ? 'bike' : 'bulb', count: S(s.count ?? 1), awaitCompletion: !!s.waitForIt }); return; }
        if (state === 'release') { await ex({ type: 'release_button', label: S(s.label) || 'Release', hint: S(s.hint), lockPump: true }); return; }
        if (state === 'disable' || state === 'enable') { await ex({ type: 'story_pump', enabled: state === 'enable', targetMember: who === 'player' || who === 'base' ? '' : who }); return; }
        const t = { type: 'pump', who, by: s.by || '', state: state === 'off' ? 'off' : 'on' };
        if (state !== 'off' && s.forMode === 'seconds' && Number(s.seconds) > 0) Object.assign(t, { durationMode: 'seconds', duration: String(s.seconds) });
        if (state !== 'off' && s.forMode === 'until' && Number(s.untilPercent) > 0) Object.assign(t, { durationMode: 'percent_until', duration: String(s.untilPercent), awaitCompletion: !!s.waitForIt });
        await ex(t);
        return;
      }
      case 'capacity': {
        if (s.op === 'burst') { await ex({ type: 'set_burst', who: s.who || 'player', value: s.value }); return; }
        await ex({ type: 'set_capacity', who: s.who || 'player', operation: ['inc', 'dec'].includes(s.op) ? s.op : 'set', value: s.value });
        return;
      }
      case 'scene': {
        if (s.field === 'gauge') { await ex({ type: 'set_gauge_visible', enabled: s.value === 'on' || s.value === true }); return; }
        if (s.field === 'muted') {
          // Mute / un-mute group members (no turns, no lines). 'base' = member 0; 'all' = everyone.
          const mm = card?.multiChar?.enabled ? (card.multiChar.characters || []) : [];
          if (mm.length < 2) { log('[Rules] Scene → Muted only applies to group members — skipped'); return; }
          const who = s.who || 'base';
          const ids = (who === 'all' || who === 'all_chars') ? mm.map(m => m.id) : [who === 'base' ? mm[0]?.id : who].filter(id => mm.some(m => m.id === id));
          const list = new Set(sessionState.mutedMembers || []);
          const mute = !(s.value === 'off' || s.value === false);
          for (const id of ids) { if (mute) list.add(id); else list.delete(id); }
          sessionState.mutedMembers = [...list];
          sessionState.awayMembers = (sessionState.awayMembers || []).filter(id => !ids.includes(id));
          broadcast('member_mute_update', { mutedMembers: sessionState.mutedMembers });
          return;
        }
        if (s.field === 'canInflate') { await ex({ type: 'pump_connected', who: s.who || 'player', enabled: s.value === 'on' || s.value === true }); return; }
        await ex({ type: 'set_scene_state', who: s.who || 'player', field: s.field || 'emotion', value: s.value ?? '' });
        return;
      }
      case 'item': {
        // "Wait its turn": one item per person at a time, so queue behind the one in use instead of
        // replacing it. Released one run at a time (tick), then this step runs again.
        const myTurn = run.itemTurn; run.itemTurn = false;
        const lineUp = [...runs.values()].some(r => r !== run && r.waiting?.kind === 'item_free' && r.waiting.who === (s.who || 'player'));
        if (s.queue && s.state !== 'off' && (itemInUse(s.who || 'player') || (lineUp && !myTurn))) {
          run.frames[run.frames.length - 1].i--;
          run.waiting = { kind: 'item_free', who: s.who || 'player', freeAt: null };
          return 'wait';
        }
        const rounds = s.replies === '' || s.replies == null ? {} : { rounds: Math.max(0, Number(s.replies) || 0) };
        await ex({ type: 'story_device', who: s.who || 'player', by: s.by || '', state: s.state === 'off' ? 'off' : 'on', value: s.item || '', ...rounds });
        return;
      }
      case 'character': {
        if (s.what === 'desire') { await ex({ type: 'set_disposition', who: s.who || 'base', field: s.field || 'inflateDesire', value: s.value }); return; }
        await ex({ type: 'attribute', who: s.who || 'base', mode: s.mode === 'nudge' ? 'nudge' : 'set', trait: s.trait || 'dominant', value: s.value });
        return;
      }

      // ---------------- Devices & media ----------------
      case 'device': {
        const a = s.action || 'on';
        if (a === 'off') await ex({ type: 'device_off', device: s.device });
        else if (a === 'cycle') await ex({ type: 'start_cycle', device: s.device, duration: s.seconds, interval: s.interval, cycles: s.cycles });
        else if (a === 'stop_cycle') await ex({ type: 'stop_cycle', device: s.device });
        else await ex({ type: 'device_on', device: s.device, duration: s.seconds });
        return;
      }
      case 'media': {
        const t = { image: 'show_image', video: 'play_video', audio: 'play_audio' }[s.kind || 'image'];
        await ex({ type: t, tag: s.tag, blocking: !!s.blocking });
        return;
      }

      // ---------------- Data & settings ----------------
      case 'variable': {
        if (!String(s.name || '').trim()) return;
        if (s.op === 'random') { await ex({ type: 'random_number', variable: s.name, min: s.min ?? 1, max: s.max ?? 6 }); return; }
        setVariable(String(s.name).trim(), ['inc', 'dec'].includes(s.op) ? s.op : 'set', s.value ?? '');
        return;
      }
      case 'setting': {
        if (s.setting === 'skin') { await ex({ type: 'set_skin', skinId: s.value }); return; }
        if (s.setting === 'device_control') { await ex({ type: 'toggle_device_control', enabled: s.value !== false && s.value !== 'off' }); return; }
        await ex({ type: 'toggle_auto_reply', enabled: s.value !== false && s.value !== 'off' });
        return;
      }

      // ---------------- Blocks ----------------
      case 'if': {
        for (const b of (s.branches || [])) {
          let ok = false;
          try { ok = !!evalCondition(String(b.when || '').trim() || 'false'); } catch (e) { ok = false; }
          if (ok) { pushFrame(run, b.do); return; }
        }
        pushFrame(run, s.else);
        return;
      }
      case 'random': {
        if (s.mode === 'chance') { if (Math.random() * 100 < (Number(s.chance) || 0)) pushFrame(run, s.do); return; }
        let opts = (s.options || []).filter(o => o && Array.isArray(o.do));
        if (!opts.length) return;
        // "No repeats": like dealing from a deck — nothing comes up twice until all have been used.
        if (s.noRepeat && s.id && opts.length > 1) {
          const drawn = st().drawn = st().drawn || {};
          const all = opts;
          let used = drawn[s.id] || [];
          opts = all.filter(o => !used.includes(o.id));
          if (!opts.length) { // deck used up: reshuffle, but never the same one twice in a row
            used = [];
            const last = drawn[s.id][drawn[s.id].length - 1];
            opts = all.filter(o => o.id !== last);
          }
          const o = pickWeighted(opts);
          drawn[s.id] = [...used, o.id];
          pushFrame(run, o.do);
          return;
        }
        pushFrame(run, pickWeighted(opts).do);
        return;
      }
      case 'repeat': {
        const times = s.mode === 'while' ? 0 : Math.max(1, Math.min(100, Number(s.times) || 1));
        if (s.mode === 'while') { let ok = false; try { ok = !!evalCondition(String(s.whileCond || 'false')); } catch (e) { ok = false; } if (!ok) return; }
        pushFrame(run, s.do, { times, whileCond: s.mode === 'while' ? s.whileCond : '', done: 0 });
        return;
      }
      default:
        log(`[Rules] unknown step type '${s.type}' — skipped`);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Ask the player (one question on screen at a time; the rest queue)
  // ---------------------------------------------------------------------------------------------
  async function ask(run, s, card) {
    const decider = s.decider || 'player';
    const opts = (s.options || []).filter(o => o && String(o.label || '').trim());
    // Options decided WITHOUT the player — no UI, no wait.
    if ((s.mode || 'options') === 'options' && decider !== 'player') {
      if (!opts.length) return;
      let idx = 0;
      if (decider === 'random') idx = Math.floor(Math.random() * opts.length);
      else {
        const people = peopleOf(card);
        const picker = people.find(p => p.key === (s.by || 'base'))?.name || card?.name;
        try { idx = (await pickByChar(picker, opts.map(o => ({ short: S(o.label), text: S(o.text || o.label) })), 1, ''))[0] ?? 0; } catch (e) { idx = 0; }
      }
      const o = opts[idx] || opts[0];
      sessionState.lastPick = S(o.label);
      if (String(o.text || '').trim()) addSteer(S(o.text), Math.max(1, Number(s.replies) || 2), `rule:${run.ruleId}:pick`);
      pushFrame(run, o.do);
      return;
    }
    if (s.mode === 'ai_options') {
      // The AI writes the options from the scene; then it's a normal options question.
      let labels = [];
      try { labels = await llmOptions(S(s.prompt || 'What does the player do next?'), Math.max(2, Math.min(4, Number(s.count) || 3))); } catch (e) { labels = []; }
      if (!labels.length) return;
      s = { ...s, mode: 'options', options: labels.map((l, i) => ({ id: `ai${i}`, label: l, text: l, do: s.then || [] })) };
    }
    run.waiting = { kind: 'ask', step: s };
    if (!askQueue.includes(run.id)) askQueue.push(run.id);
    showNextAsk();
    return 'wait';
  }

  function showNextAsk() {
    if (askShown && runs.has(askShown)) return;
    askShown = null;
    while (askQueue.length) {
      const id = askQueue.shift();
      const run = runs.get(id);
      if (!run || run.waiting?.kind !== 'ask') continue;
      askShown = id;
      present(run);
      return;
    }
  }

  function present(run) {
    const s = run.waiting.step;
    const prompt = S(s.prompt);
    const mandatory = !!s.mandatory;
    switch (s.mode || 'options') {
      case 'options':
      case 'multi': {
        const opts = (s.options || []).filter(o => o && String(o.label || '').trim());
        if (s.mode === 'multi') broadcast('tree_choose_multi', { prompt, options: opts.map(o => ({ id: o.id, label: S(o.label) })), min: s.min || 1, max: s.max || opts.length, rule: true });
        else broadcast('checkpoint_choice', { description: prompt, choices: opts.map(o => ({ id: o.id, label: S(o.label), description: S(o.text || '') })), addRandom: !!s.allowRandom, addCancel: !mandatory, rule: true });
        return;
      }
      case 'words': {
        const words = S(s.words).split(',').map(w => w.trim()).filter(Boolean);
        broadcast('await_state', { kind: 'input', words, speaker: 'player', mandatory, prompt, rule: true });
        return;
      }
      case 'input': {
        const rows = (s.rows || []).map((r, i) => ({ n: i + 1, label: S(r.label) || `Value ${i + 1}`, type: r.type === 'text' ? 'text' : 'num', min: Number(r.min ?? 0), max: Number(r.max ?? 100), def: r.def ?? '' }));
        broadcast('tree_player_input', { prompt, rows, rule: true, mandatory });
        return;
      }
      case 'person': {
        const { card } = getActive();
        const ppl = peopleOf(card).filter(p => (s.include || 'chars') === 'all' || p.key !== 'player');
        broadcast('tree_select_member', { prompt, members: ppl.map(p => ({ id: p.key, name: p.name })), rule: true });
        return;
      }
      case 'game': {
        const { card } = getActive();
        const game = loadGame(s.gameId, card);
        if (!game) { log('[Rules] Ask → game: not found, skipped'); finishAsk(run, null); return; }
        broadcast('tree_minigame', { gameId: game.id, type: game.type, name: game.name, config: game.config || {}, round: 1, rounds: Math.max(1, parseInt(game.config?.rounds, 10) || 1), rule: true });
        return;
      }
      default: finishAsk(run, null);
    }
  }

  function clearAskUi(mode) {
    if (mode === 'words') broadcast('await_state', null);
    else if (mode === 'input') broadcast('tree_player_input_clear', {});
    else if (mode === 'person') broadcast('tree_select_member_clear', {});
    else if (mode === 'game') broadcast('tree_minigame_clear', {});
    else broadcast('checkpoint_choice_clear', {});
  }

  // Resume a run after its question was answered. branch = steps to run first (or null = none).
  function finishAsk(run, branch, { dismissed = false } = {}) {
    const s = run.waiting?.step || {};
    clearAskUi(s.mode || 'options');
    run.waiting = null;
    if (askShown === run.id) askShown = null;
    if (dismissed) { // Dismiss = skip the question's branches AND the rest of this rule
      runs.delete(run.id);
      showNextAsk();
      return;
    }
    if (branch) pushFrame(run, branch);
    showNextAsk();
    advance(run).catch(e => log(`[Rules] resume failed: ${e?.message || e}`));
  }

  // Answers coming back from the chat UI. Returns true when a rule owned the question.
  function answer(channel, data) {
    const run = askShown ? runs.get(askShown) : null;
    if (!run || run.waiting?.kind !== 'ask') return false;
    const s = run.waiting.step;
    const mode = s.mode || 'options';
    if (channel === 'choice' && mode === 'options') {
      if (data === '__cancel__' || data == null) { if (s.mandatory) return true; finishAsk(run, s.dismissed || null, { dismissed: !(s.dismissed || []).length }); return true; }
      const o = (s.options || []).find(x => x.id === data);
      if (!o) return true;
      sessionState.lastPick = S(o.label);
      if (String(o.text || '').trim()) addSteer(S(o.text), Math.max(1, Number(s.replies) || 2), `rule:${run.ruleId}:pick`);
      finishAsk(run, o.do || []);
      return true;
    }
    if (channel === 'multi' && mode === 'multi') {
      const ids = Array.isArray(data) ? data : [];
      const steps = (s.options || []).filter(o => ids.includes(o.id)).flatMap(o => o.do || []);
      sessionState.lastPick = (s.options || []).filter(o => ids.includes(o.id)).map(o => S(o.label)).join(', ');
      finishAsk(run, steps);
      return true;
    }
    if (channel === 'words' && mode === 'words') {
      if (data === '__dismiss__') { if (s.mandatory) return true; finishAsk(run, s.dismissed || null, { dismissed: !(s.dismissed || []).length }); return true; }
      finishAsk(run, s.answered || []);
      return true;
    }
    if (channel === 'input' && mode === 'input') {
      if (data == null) { if (s.mandatory) return true; finishAsk(run, null, { dismissed: true }); return true; }
      const vals = Array.isArray(data) ? data : [];
      sessionState.playerInputs = sessionState.playerInputs || {};
      (s.rows || []).forEach((r, i) => {
        sessionState.playerInputs[i + 1] = vals[i];
        if (String(r.variable || '').trim()) setVariable(String(r.variable).trim(), 'set', vals[i]);
      });
      finishAsk(run, s.then || []);
      return true;
    }
    if (channel === 'person' && mode === 'person') {
      if (data == null) { if (s.mandatory) return true; finishAsk(run, null, { dismissed: true }); return true; }
      sessionState.selectedChar = (() => { const { card } = getActive(); return peopleOf(card).find(p => p.key === data)?.name || null; })();
      finishAsk(run, s.then || []);
      return true;
    }
    if (channel === 'game' && mode === 'game') {
      const exit = data?.exit || 'completed';
      setVariable('GameResult', 'set', exit);
      if (data?.winner != null) setVariable('GameWinner', 'set', data.winner);
      finishAsk(run, exit === 'failed' ? (s.failed || []) : (s.completed || []));
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------------------------
  // Wait
  // ---------------------------------------------------------------------------------------------
  function waitStep(run, s) {
    const until = s.until || 'replies';
    if (until === 'seconds') { run.waiting = { kind: 'seconds', at: Date.now() + Math.max(0, Number(s.n) || 1) * 1000 }; return 'wait'; }
    if (until === 'replies') { run.waiting = { kind: 'replies', left: Math.max(1, Number(s.n) || 1) }; return 'wait'; }
    if (until === 'capacity') { run.waiting = { kind: 'capacity', who: s.who || 'player', pct: Number(s.percent) || 0, below: s.direction === 'down' }; return 'wait'; }
    if (until === 'next') { run.waiting = { kind: 'next' }; broadcast('next_gate', { active: true }); return 'wait'; }
    if (until === 'words') { run.waiting = { kind: 'words', words: S(s.words).toLowerCase().split(',').map(w => w.trim()).filter(Boolean) }; return 'wait'; }
    if (until === 'condition') { run.waiting = { kind: 'condition', cond: s.condition || 'false' }; return 'wait'; }
    return;
  }
  function release(run) { run.waiting = null; advance(run).catch(e => log(`[Rules] resume failed: ${e?.message || e}`)); }

  // ---------------------------------------------------------------------------------------------
  // Dispatcher hooks (called by the server)
  // ---------------------------------------------------------------------------------------------
  // Every second: capacity crossings, ranges entered, conditions, timed waits, button visibility.
  async function tick() {
    const { card, story } = getActive();
    if (!card || !story) return;
    const people = peopleOf(card);
    const keysFor = (who) => (who === 'any' ? people.map(p => p.key) : [who || 'player']);
    for (const rule of allRules()) {
      const w = rule.when || {};
      if (w.type === 'capacity_reaches') {
        const rs = ruleState(rule.id);
        // "or at": two points — each session picks ONE at random, and only that one fires.
        const alt = w.percentAlt === '' || w.percentAlt == null ? null : Number(w.percentAlt);
        if (alt !== null && Number.isFinite(alt) && rs.pickPct === undefined) {
          rs.pickPct = Math.random() < 0.5 ? (Number(w.percent) || 0) : alt;
          log(`[Rules] "${rule.name || rule.id}": this session it comes at ${rs.pickPct}%`);
        }
        const pct = alt !== null && Number.isFinite(alt) ? rs.pickPct : (Number(w.percent) || 0);
        const down = w.direction === 'down';
        for (const k of keysFor(w.who)) {
          const cap = capacityOf(k, card);
          const reached = down ? cap <= pct : cap >= pct;
          if (rs.armed[k] === undefined) { rs.armed[k] = !reached; continue; } // first look: arm only if not already past
          if (!reached) { if (down ? cap > pct + 2 : cap < pct - 2) rs.armed[k] = true; continue; }
          if (!rs.armed[k]) continue;
          rs.armed[k] = false;
          if (passes(rule)) { sessionState.selectedChar = people.find(p => p.key === k)?.name || null; await fire(rule, `${people.find(p => p.key === k)?.name || k} reached ${pct}%`); }
        }
      } else if (w.type === 'capacity_within') {
        const from = Number(w.from) || 0; const to = w.to === '' || w.to == null ? 1000 : Number(w.to);
        const rs = ruleState(rule.id);
        for (const k of keysFor(w.who)) {
          const cap = capacityOf(k, card);
          const inside = cap >= from && cap <= to;
          const was = !!rs.inRange[k];
          rs.inRange[k] = inside;
          // Entering the range runs the non-"Direct" steps once (Direct steps steer every reply instead).
          if (inside && !was && passes(rule, { ignoreChance: false })) {
            const steps = (rule.do || []).filter(s => s?.type !== 'direct');
            if (steps.length) { const r2 = ruleState(rule.id); r2.count++; r2.lastReply = st().replyCount; startRun(rule, steps); }
          }
        }
      } else if (w.type === 'condition_true') {
        const rs = ruleState(rule.id);
        let now = false; try { now = !!evalCondition(String(w.condition || 'false')); } catch (e) { now = false; }
        if (now && !rs.condWas && passes(rule)) await fire(rule, 'condition became true');
        rs.condWas = now;
      }
    }
    // Waiting runs
    let itemReleased = false; // one queued item per tick, and only a reply after the last one came off
    for (const run of [...runs.values()]) {
      const wt = run.waiting;
      if (!wt) continue;
      if (wt.kind === 'seconds' && Date.now() >= wt.at) release(run);
      else if (wt.kind === 'capacity') {
        const keys = wt.who === 'any' ? people.map(p => p.key) : [wt.who];
        if (keys.some(k => (wt.below ? capacityOf(k, card) <= wt.pct : capacityOf(k, card) >= wt.pct))) release(run);
      } else if (wt.kind === 'item_free') {
        if (itemInUse(wt.who)) wt.freeAt = null;
        else if (wt.freeAt === null) wt.freeAt = st().replyCount;
        else if (!itemReleased && st().replyCount > wt.freeAt) { itemReleased = true; run.itemTurn = true; release(run); }
      } else if (wt.kind === 'condition') {
        let ok = false; try { ok = !!evalCondition(String(wt.cond)); } catch (e) { ok = false; }
        if (ok) release(run);
      }
    }
    broadcastButtons();
  }

  // The player sent a message (before the reply is generated). Returns nothing; may weave messages.
  async function onPlayerMessage(text) {
    const low = String(text || '').toLowerCase();
    // Word waits / word questions
    for (const run of [...runs.values()]) {
      if (run.waiting?.kind === 'words' && run.waiting.words.some(w => low.includes(w))) release(run);
    }
    const shown = askShown ? runs.get(askShown) : null;
    if (shown?.waiting?.step?.mode === 'words') {
      const words = S(shown.waiting.step.words).toLowerCase().split(',').map(w => w.trim()).filter(Boolean);
      if (words.some(w => low.includes(w))) answer('words', 'said');
    }
    for (const rule of allRules()) {
      if (rule.when?.type !== 'player_says') continue;
      const kws = S(rule.when.keywords).toLowerCase().split(',').map(k => k.trim()).filter(Boolean);
      if (!kws.length) continue;
      const hit = kws.some(k => (rule.when.wholeWords !== false ? new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text) : low.includes(k)));
      if (hit && passes(rule)) await fire(rule, 'player said a keyword', { delivery: 'inReply' });
    }
  }

  // A reply turn is being built: count it, release reply-waits, random / every-N rules (woven in).
  async function onReplyTurn() {
    st().replyCount++;
    for (const run of [...runs.values()]) {
      if (run.waiting?.kind === 'replies' && --run.waiting.left <= 0) release(run);
    }
    const n = st().replyCount;
    for (const rule of allRules()) {
      const w = rule.when || {};
      if (w.type === 'each_reply' && passes(rule)) await fire(rule, 'random each-reply roll', { delivery: 'inReply' });
      else if (w.type === 'every_n_replies') {
        const every = Math.max(1, Number(w.n) || 1); const off = Math.max(0, Number(w.offset) || 0);
        if (n > off && (n - off) % every === 0 && passes(rule)) await fire(rule, `every ${every} replies`, { delivery: 'inReply' });
      }
    }
  }

  // The character finished a reply.
  async function onCharacterReply(text) {
    const low = String(text || '').toLowerCase();
    for (const rule of allRules()) {
      if (rule.when?.type !== 'character_says') continue;
      const kws = S(rule.when.keywords).toLowerCase().split(',').map(k => k.trim()).filter(Boolean);
      if (kws.some(k => low.includes(k)) && passes(rule)) await fire(rule, 'character said a keyword');
    }
  }

  async function onSessionStart() {
    reset();
    for (const rule of allRules()) if (rule.when?.type === 'session_start' && passes(rule)) await fire(rule, 'session start');
  }

  async function onItem(itemId, on) {
    for (const rule of allRules()) {
      const w = rule.when || {};
      if (w.type !== 'item_used') continue;
      if (w.item && w.item !== itemId) continue;
      if ((w.state || 'on') !== (on ? 'on' : 'off')) continue;
      if (passes(rule)) await fire(rule, `item ${on ? 'put on' : 'taken off'}`);
    }
  }

  async function pressButton(ruleId) {
    const rule = allRules().find(r => r.id === ruleId);
    if (!rule || rule.when?.type !== 'button') return false;
    if (!buttonVisible(rule)) return false;
    if (passes(rule)) await fire(rule, 'button pressed');
    return true;
  }

  // Run a list of steps directly (no rule) — used by the chat's automatic pump buttons.
  function runSteps(steps, name = 'action') {
    if (!Array.isArray(steps) || !steps.length || steps.length > 50) return false;
    startRun({ id: null, name }, steps, { delivery: 'standalone' });
    return true;
  }

  async function callRule(ref) {
    const rule = findRule(ref);
    if (!rule) return false;
    if (passes(rule)) await fire(rule, 'called');
    return true;
  }

  // "Direct the story" lines of every capacity_within rule whose range holds right now.
  function whileSteers() {
    const { card } = getActive();
    if (!card) return [];
    const people = peopleOf(card);
    const out = [];
    for (const rule of allRules()) {
      const w = rule.when || {};
      if (w.type !== 'capacity_within' || !isOn(rule)) continue;
      const from = Number(w.from) || 0; const to = w.to === '' || w.to == null ? 1000 : Number(w.to);
      const keys = w.who === 'any' ? people.map(p => p.key) : [w.who || 'player'];
      if (!keys.some(k => { const c = capacityOf(k, card); return c >= from && c <= to; })) continue;
      if (!passes(rule, { ignoreChance: true })) { const o = rule.onlyIf || {}; if (String(o.condition || '').trim()) continue; }
      for (const s of (rule.do || [])) if (s?.type === 'direct' && String(s.text || '').trim()) out.push(S(s.text));
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------
  // Buttons (rules with when.type === 'button') → the chat action bar
  // ---------------------------------------------------------------------------------------------
  function buttonVisible(rule) {
    if (!isOn(rule)) return false;
    const cond = String(rule.button?.showWhen || '').trim();
    if (!cond) return true;
    try { return !!evalCondition(cond); } catch (e) { return false; }
  }
  let lastButtons = '';
  function buttonList() {
    return allRules().filter(r => r.when?.type === 'button' && buttonVisible(r))
      .map(r => ({ id: r.id, label: S(r.button?.label || r.name || 'Button'), icon: r.button?.icon || '', color: r.button?.color || '' }));
  }
  function broadcastButtons(force = false) {
    const list = buttonList();
    const sig = JSON.stringify(list);
    if (!force && sig === lastButtons) return;
    lastButtons = sig;
    broadcast('rule_buttons', { buttons: list });
  }

  // ---------------------------------------------------------------------------------------------
  // Housekeeping
  // ---------------------------------------------------------------------------------------------
  function stopAll(exceptRunId) {
    for (const [id, run] of runs) {
      if (id === exceptRunId) continue;
      if (run.waiting?.kind === 'ask' && askShown === id) clearAskUi(run.waiting.step?.mode || 'options');
      if (run.waiting?.kind === 'next') broadcast('next_gate', { active: false });
      runs.delete(id);
    }
    askQueue.length = 0;
    if (askShown !== exceptRunId) askShown = null;
  }
  function reset() {
    stopAll(null);
    sessionState.rules = { state: {}, overrides: {}, replyCount: 0 };
    lastButtons = '';
    broadcastButtons(true);
  }
  // » pressed. Returns true when a rule run was waiting on it.
  function nextPressed() {
    const run = [...runs.values()].find(r => r.waiting?.kind === 'next');
    if (!run) return false;
    broadcast('next_gate', { active: false });
    release(run);
    return true;
  }
  const needsPlayer = () => !!askShown || [...runs.values()].some(r => r.waiting?.kind === 'next');
  const status = () => ({ running: runs.size, asking: askShown, queued: askQueue.length, replyCount: st().replyCount });
  // Mode of the question on screen ('options' | 'words' | …) or null when no rule is asking.
  const askingMode = () => { const r = askShown ? runs.get(askShown) : null; return r?.waiting?.kind === 'ask' ? (r.waiting.step.mode || 'options') : null; };

  return {
    tick, onPlayerMessage, onReplyTurn, onCharacterReply, onSessionStart, onItem, pressButton, callRule, runSteps,
    whileSteers, answer, nextPressed, needsPlayer, askingMode, buttonList, broadcastButtons, reset, stopAll, status, allRules,
  };
}

module.exports = { createRulesEngine };
