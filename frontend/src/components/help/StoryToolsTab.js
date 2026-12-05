import React, { useState } from 'react';
import './HelpTabs.css';

// Help → Story Tools: the scene/story systems that replaced Flows and classic checkpoints.
const SECTIONS = [
  { key: 'overview', title: 'How a story is put together', body: (
    <>
      <p>Each character story has four places to build it, all in the character editor:</p>
      <ul className="help-list">
        <li><strong>Scene</strong> — how the session opens (Session Start, the gated Intro) and Event Triggers that run regardless of capacity (device on/off, idle, random, every reply).</li>
        <li><strong>Beats &amp; Events</strong> — what happens as bellies fill. Beats say <em>when</em>; Events say <em>what</em>; Story Devices are props used along the way.</li>
        <li><strong>Session Defaults</strong> (Main tab) — starting capacities, scene state (outfits, restraints, nozzle, pump device &amp; operator), readable gauge, auto-tracking.</li>
        <li><strong>Custom Buttons</strong> — steps you can trigger yourself from the chat.</li>
      </ul>
    </>
  ) },
  { key: 'beats', title: 'Beats — the capacity timeline', body: (
    <>
      <p>One lane per person (player, character, each group member). Click a lane to add a beat at that %.</p>
      <ul className="help-list">
        <li><strong>◆ At</strong> — fires once when that person's capacity reaches the point: a steer for a few replies, actions, and/or an Event. Optional chance, an “only if” condition, and re-arming.</li>
        <li><strong>▬ While</strong> — steers the story the whole time capacity is inside the range, and can run actions every reply.</li>
        <li><strong>Beat Sets</strong> — alternate timelines; a welcome version or the “Set Beat Set” action switches them.</li>
        <li><strong>Preview</strong> — drag to a % to see what's steering and what would have fired.</li>
        <li><strong>Converting old checkpoints</strong> — “Convert this story's checkpoints → beats” moves everything over losslessly (Undo available).</li>
      </ul>
    </>
  ) },
  { key: 'events', title: 'Events — reusable “what happens”', body: (
    <>
      <ul className="help-list">
        <li><strong>Steer</strong> — a story direction for N replies, with optional round-by-round notes and a “when it ends” line.</li>
        <li><strong>Direction Pick</strong> — a few options; picked at random, by a character (the AI chooses in their voice — can pick several), or by you in the choice bar. Options can have “only if” conditions and fire a follow-up event — e.g. Mia picks, then Jo reacts to what Mia chose.</li>
        <li><strong>Use a story device</strong> — pick one of the story's devices for N rounds (0 = until removed).</li>
        <li><strong>Actions</strong> — any steps. Fire an event from a beat, the “⚡ Fire Event” action, a button or a choice; “⚡ Fire now” tests it live.</li>
      </ul>
    </>
  ) },
  { key: 'devices', title: 'Story Devices', body: (
    <p>Props (gag, cuffs, timer, camera…) from a shared library — tick which ones each story allows. While one is in use the AI is reminded every reply (new → still in use, round by round → taken off with your “when it comes off” text). The auto-tracker also notices them being put on or removed in the story.</p>
  ) },
  { key: 'state', title: 'Scene state, pump setup & the readable gauge', body: (
    <>
      <p>Emotion, outfit (incl. nude), restraint, nozzle, pump device and who operates it — per person, sent to the AI every reply. Set the start in Session Defaults, change it live in chat (⚙ → Scene &amp; pump setup), with the <strong>Set Scene State</strong> action (optionally for N rounds, then it reverts), or let the <strong>auto-tracker</strong> follow the story.</p>
      <p>With no <strong>readable gauge</strong> in the scene, characters never quote a capacity % or volume — only how the belly looks and feels. Turn it on when a dial or marked bag is visible.</p>
    </>
  ) },
  { key: 'macros', title: 'Macros & conditional text', body: (
    <>
      <p>Write <code>[If CharCapacity &gt;= 70]…[ElseIf …]…[Else]…[EndIf]</code> anywhere macros work — only the matching branch is kept. Conditions compare macro names without brackets, numbers or "quoted text", with <code>= != &gt; &gt;= &lt; &lt;= contains</code> and <code>and / or / not</code>.</p>
      <p>Useful macros: <code>[CharCapacity:Mia]</code>, <code>[CharPain:Mia]</code>, <code>[CharEmotion:Mia]</code>, <code>[Outfit]</code>, <code>[Restraint]</code>, <code>[Nozzle]</code>, <code>[Volume]</code>, <code>[PumpOn]</code>, <code>[GaugeVisible]</code>, <code>[DeviceInUse]</code>, <code>[LastPick]</code>. The full list is under System Variables in the character editor.</p>
    </>
  ) },
  { key: 'triggers', title: 'Triggers & Common Triggers', body: (
    <p>Every script uses the same step editor: <strong>+ Step</strong> picks an action from categories; <strong>+ More</strong> adds If/Random/Choice/Loop/Go To/Wait. Each step shows <em>1× once</em> or <em>↻ every time</em>. ⭐ saves a step to <strong>Common Triggers</strong> (Triggers page) so you can insert a copy anywhere via + More.</p>
  ) },
  { key: 'inspector', title: 'Seeing what the AI was told', body: (
    <p>Click 🔍 on any character message to see the exact prompt it was generated from — every section with token estimates, the chat history, and the samplers in effect.</p>
  ) },
];

function StoryToolsTab() {
  const [open, setOpen] = useState({ overview: true });
  return (
    <div className="help-tab">
      <h2>Story Tools</h2>
      {SECTIONS.map(s => (
        <div className="help-section" key={s.key}>
          <h3 className="section-header" onClick={() => setOpen(o => ({ ...o, [s.key]: !o[s.key] }))}>
            {s.title}
            <span className="expand-icon">{open[s.key] ? '−' : '+'}</span>
          </h3>
          {open[s.key] && <div className="section-content">{s.body}</div>}
        </div>
      ))}
    </div>
  );
}

export default StoryToolsTab;
