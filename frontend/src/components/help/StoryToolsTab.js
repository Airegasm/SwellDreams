import React, { useState } from 'react';
import './HelpTabs.css';

// Help → Story Tools: the scene/story systems that replaced Flows and classic checkpoints.
const SECTIONS = [
  { key: 'overview', title: 'How a story is put together', body: (
    <>
      <p>Each character story has four places to build it, all in the character editor:</p>
      <ul className="help-list">
        <li><strong>Scene</strong> — how the session opens (Session Start, the gated Intro), the scene rules, and <strong>Reactions</strong>: when something happens (the player says a keyword, a device toggles, a state crosses a line, idle, random, every reply) → fire a story Event and/or run a script.</li>
        <li><strong>Beats &amp; Events</strong> — what happens as bellies fill. Beats say <em>when</em>; Events say <em>what</em>; Story Devices are props used along the way.</li>
        <li><strong>Session Defaults</strong> (Main tab) — starting capacities, the Starting Scene State (per person: emotion, nozzle, outfit, restraint, pump device, who works it, and optionally a real spare pump), readable gauge, auto-tracking.</li>
        <li><strong>Directions</strong> — everything that steers how the card writes, in one list: Author's Note (only edited here), scene rules, word swaps, and a summary of the rest.</li>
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
        <li><strong>Old checkpoints</strong> — converted to beats automatically (on startup and whenever a card is saved or imported); the original card is backed up in <code>data/backup/pre-beats/</code>.</li>
        <li><strong>Who / By</strong> — every action that touches a person (Pump, Capacity, Burst limit, Desire, Attribute, Pump connected, Story Item, Scene State) uses the same two dropdowns: <em>who</em> it happens to (Player, any character, Everyone, All characters, Random person, Selected member, or a CharVar) and, where it makes sense, <em>by</em> whom — the next reply then shows that person doing it (“Kendra switches Chelsea's pump on”).</li>
      </ul>
    </>
  ) },
  { key: 'events', title: 'Events — reusable “what happens”', body: (
    <>
      <ul className="help-list">
        <li><strong>Steer</strong> — a story direction for N replies, with optional round-by-round notes and a “when it ends” line.</li>
        <li><strong>Direction Pick</strong> — a few options; picked at random, by a character (the AI chooses in their voice — can pick several), or by you in the choice bar. Options can have “only if” conditions and fire a follow-up event — e.g. Mia picks, then Jo reacts to what Mia chose.</li>
        <li><strong>Use a story device</strong> — pick one of the story's devices for N rounds (0 = until removed). Tick <strong>Random</strong> to have it happen on its own now and then — only when an item fits what was just said, worked into the next reply or two — and <strong>Recurring</strong> to let it come back later.</li>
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
  { key: 'pumps', title: 'Pumps: who is on what, worked by whom', body: (
    <>
      <p>Every person has their own pump in the scene state — the device on them and who works it. Chat → ⚙ → <strong>Scene &amp; pump setup</strong> starts with a 🎈 <strong>Pumps</strong> list. It stays current on its own: a Pump action with a <em>by</em> records the operator, and the story updates it (“she hooks Kendra up to the bike pump”). Your own pump mode follows the pump on you.</p>
      <ul className="help-list">
        <li><strong>Electric pumps</strong> — when a character switches one on in the story it keeps running until they switch it off (the capacity / burst ceiling, the Release button and emergency stop still apply).</li>
        <li><strong>Hand bulb / bike pump</strong> — a squeeze is 50cc, a stroke 200cc. On you, your real pump runs for exactly that share of your volume; on a character, their capacity rises by it. Your PUMP button is one squeeze / stroke.</li>
        <li><strong>From the story</strong> — when you write that you work a pump, or a character works one in a reply, the squeezes / strokes are counted (or estimated from the pace) and applied. With a manual pump on you the AI writes no pump tags — the counting drives it.</li>
        <li><strong>Your buttons</strong> — every pump you work gets a button in your action panel automatically (P on mobile).</li>
        <li><strong>Your volume</strong> — your 100% is one fixed volume (Settings → Global → AI Pump Control, default 8000cc) so cc lines up with your pump calibration; past 100% is over-inflation.</li>
        <li><strong>Real pump per character</strong> — a spare physical pump can be linked to a character (Scene &amp; pump setup or the Starting Scene State): it switches on and off with their pump and its calibration sets their fill rate.</li>
      </ul>
    </>
  ) },
  { key: 'creator', title: 'Character Creator', body: (
    <>
      <p>Generates a complete card: description, personality, voice line (Hard Instruct), obsession, scenario, welcome(s), example dialogue — and the story itself as <strong>Beats &amp; Events</strong>: stage beats through each capacity band, story items it creates in the library if they're new, choices, interruptions, a twist, member arrivals and the climax pump controls. Group cards get each member's own traits, inflation desires, voice and obsession, plus how every member sees every other member and the player (Interactions).</p>
      <p>Guidance you type is followed throughout, and names / relationships / genders you give for members are used as given. <strong>Ignore Hard Limits (Villain Mode)</strong> writes without your persona's Hard Limits and sets the card to ignore them in play.</p>
    </>
  ) },
  { key: 'retired', title: 'Retired', body: (
    <p>Classic checkpoints (converted to beats automatically; instructor cards keep theirs), Trigger Sets (folded into whatever used them), Pulse pump, Response Generation Context (use Hard Instruct for voice), the Pump Type dropdowns (the pump on you decides) and Flows.</p>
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
  { key: 'memory', title: 'Memory & Campaigns', body: (
    <>
      <p><strong>Memory</strong> lets a character remember you across sessions (per persona). Every message is indexed as it happens; when you start a <strong>New Session</strong>, the one that ended is summarised into a short <em>chapter</em>. Each reply then gets the latest chapters plus a few past moments relevant to what is happening now, fenced as <em>the past</em> so they never get confused with the current scene. Capacity numbers and device tags are never remembered — live state always comes from the scene. Memory is <strong>off</strong> for a plain card unless you tick <em>Remember past sessions</em> on its Scene tab, and always on for characters in the active Campaign.</p>
      <p>Chat → ⚙ → <strong>🧠 Memory</strong> shows what is remembered: edit, pin or delete chapters, add a pinned note, search and delete moments, or forget a session / everything. Search is keyword-based out of the box; for meaning-based recall, point <em>Advanced</em> at an embeddings endpoint (e.g. a llama.cpp server started with <code>--embedding</code>).</p>
      <p><strong>Campaigns</strong> (Characters → Campaigns) group characters into one continuing story with shared memory: a premise, ▶ Play per character, options to recap last time, carry capacity and carry the player's scene state between sessions, and <strong>chapters</strong> — goals that steer each session. A chapter advances when a session's recap says its goal was reached. <strong>✨ Chapter Generator</strong> writes an escalating chapter plan from the premise and cast. Use <code>[Remembers:phrase]</code> in [If] conditions or text.</p>
    </>
  ) },
  { key: 'release', title: 'Release Button & pump locks', body: (
    <>
      <p>The <strong>Release Button</strong> action puts a persistent button above the chat input. <em>Pump on, locked</em>: the pump starts and keeps running — the AI's [pump off] is ignored and nobody may mention stopping — until you press the button, which turns it off and fires the chosen Event and/or story note. <em>Button only</em>: a persistent button that fires its event (tick <em>press stops pump</em> for a safeword). Factory Common Triggers include <em>Pump until they press “I'm full”</em> and <em>Safeword button</em>.</p>
      <p><strong>Pump actions in your messages</strong>: when you write that you switch a pump on or off — yours or a character's — that pump follows and the character reacts (Settings → Pumps → <em>Follow pump actions in my messages</em>). A locked pump can't be switched off this way.</p>
    </>
  ) },
  { key: 'words', title: 'Word swaps, removals & thinking', body: (
    <>
      <p><strong>Token Switching</strong> (Settings → Global) swaps overused words for alternatives and removes sentences or phrases. Each rule can have a chance %, apply only to narration or dialogue, match word forms (belly → bellies), and keep the first use; replacements rotate. Cards add their own rules in the editor's <strong>Directions</strong> tab. [Tags] like [pump on] are never touched. Use <em>Test</em> to try them on a sample reply.</p>
      <p>Reasoning models: their thinking is hidden from the reply and shown in a collapsed <strong>💭 Thoughts</strong> above it.</p>
    </>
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
