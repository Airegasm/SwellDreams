import React, { useState } from 'react';
import './HelpTabs.css';

// Help → Story Tools: Story Rules (the one automation system) and the scene/story tools around it.
const SECTIONS = [
  { key: 'overview', title: 'How a story is put together', body: (
    <>
      <p>All in the character editor:</p>
      <ul className="help-list">
        <li><strong>Story Rules</strong> — everything that <em>happens</em>: capacity points and ranges, what's said, random moments, buttons you press, the session start. One system for all of it.</li>
        <li><strong>Scene</strong> — how each session starts: per person their starting capacity, emotion, outfit, restraint, nozzle, pump, fluid, who works it and an optional real spare pump; plus the readable gauge, auto-tracking and memory.</li>
        <li><strong>Directions</strong> — everything that steers how the card writes: Author's Note, scene rules (always on), word swaps and a summary of the rest.</li>
        <li><strong>Rule Library</strong> (main menu) — shared rules any card can use.</li>
      </ul>
    </>
  ) },
  { key: 'rules', title: 'Story Rules — When, Only if, Do', body: (
    <>
      <p>A rule is: <strong>When</strong> something happens → <strong>Only if</strong> something holds → <strong>Do</strong> these steps.</p>
      <ul className="help-list">
        <li><strong>When</strong> — someone's capacity reaches a point (filling or emptying) · capacity is within a range · the session starts · the player says a keyword · a character says one · random, each reply · every few replies · a button is pressed (it shows in your action menu) · run by another rule · a condition becomes true · a story item is put on or taken off. Capacity rules show on the timeline above the list — drag them to move them.</li>
        <li><strong>Only if</strong> — once per session, a few times, or every time · a chance % · a cooldown in replies · a condition (<code>Capacity &gt;= 50</code>, <code>CharVar:defiance &gt; 2</code>, <code>CharEmotion:Mia = "scared"</code>) · only for certain greetings.</li>
        <li><strong>Do</strong> — steps, in order. <em>Direct the story</em> (a direction for N replies), <em>Message</em> (a character, a group member, the player, the narrator or a toast — written by the AI or exactly as typed), <em>Ask the player</em>, <em>Wait</em>, <em>Run a rule</em>, <em>Pump</em>, <em>Capacity</em>, <em>Scene</em>, <em>Story item</em>, <em>Traits &amp; desires</em>, <em>Device</em>, <em>Media</em>, <em>Variable</em>, <em>Turn on / off</em>, <em>Card setting</em>.</li>
        <li><strong>Branching</strong> — <em>If / else</em>, <em>Random</em> (one of several, weighted, or a chance), <em>Repeat</em> (N times or while a condition holds) and <em>Stop</em>. Every option of a question has its own steps; nest as deep as you like, or put shared steps in a rule of their own and <em>Run</em> it.</li>
        <li><strong>Range rules</strong> — a “capacity is within” rule's <em>Direct the story</em> steps steer every reply while capacity is in range; its other steps run once each time the range is entered.</li>
        <li><strong>Several at once</strong> — any number of rules can be waiting at the same time (for capacity, replies, seconds, », words). Questions to you queue and appear one at a time.</li>
      </ul>
    </>
  ) },
  { key: 'ask', title: 'Ask the player & Wait', body: (
    <>
      <ul className="help-list">
        <li><strong>Ask</strong> — pick an option · pick several · say a word (with buttons that say it for you) · enter values (saved as variables or <code>[PlayerInput:1]</code>) · pick a person (<code>[SelectedChar]</code>) · play a game (won / lost paths) · AI suggests options. Options can be decided by you, by a character's AI in their own voice, or at random. <em>Mandatory</em> removes Dismiss — the story waits; otherwise Dismiss runs the “If dismissed” steps (or ends the rule).</li>
        <li><strong>Wait</strong> — N replies · N seconds · until someone's capacity reaches a point · until you press » · until you say something · until a condition holds. Only that rule waits — everything else keeps running.</li>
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
        <li><strong>Hand bulb / bike pump</strong> — a squeeze is 40cc, a stroke 200cc. On you, your real pump runs for exactly that share of your volume; on a character, their capacity rises by it. Your PUMP button is one squeeze / stroke.</li>
        <li><strong>From the story</strong> — when you write that you work a pump, or a character works one in a reply, the squeezes / strokes are counted (or estimated from the pace) and applied. With a manual pump on you the AI writes no pump tags — the counting drives it.</li>
        <li><strong>Your buttons</strong> — every pump you work gets a button in your action panel automatically (P on mobile).</li>
        <li><strong>Your volume</strong> — your 100% is one fixed volume (Settings → Global → AI Pump Control, default 8000cc) so cc lines up with your pump calibration; past 100% is over-inflation.</li>
        <li><strong>Real pump per character</strong> — a spare physical pump can be linked to a character (Scene &amp; pump setup or the Starting Scene State): it switches on and off with their pump and its calibration sets their fill rate.</li>
      </ul>
    </>
  ) },
  { key: 'creator', title: 'Character Creator', body: (
    <>
      <p>Generates a complete card: description, personality, voice line (Hard Instruct), obsession, scenario, welcome(s), example dialogue — and the story itself as <strong>Story Rules</strong>: stage directions for each capacity range, moments at capacity points, choices, story items, keyword reactions, random interruptions, group members arriving, and the climax pump controls. Pick exactly who gets inflated with <em>Choose who…</em> (any mix of you, the character and members).</p>
      <p>Guidance you type is followed throughout, and names / relationships / genders you give for members are used as given (relatives share a surname). <strong>Ignore Hard Limits (Villain Mode)</strong> writes without your persona's Hard Limits.</p>
    </>
  ) },
  { key: 'retired', title: 'Retired', body: (
    <p>Beats &amp; Events, Reactions, Session Start / Intro scripts, Custom Buttons (card and persona), Checkpoints, Trigger trees and Common Triggers, Trigger Sets, Flows, the Keyword Gate, Pulse pump and Response Generation Context — all replaced by <strong>Story Rules</strong> and the <strong>Rule Library</strong>.</p>
  ) },
  { key: 'macros', title: 'Macros & conditional text', body: (
    <>
      <p>Write <code>[If CharCapacity &gt;= 70]…[ElseIf …]…[Else]…[EndIf]</code> anywhere macros work — only the matching branch is kept. Conditions compare macro names without brackets, numbers or "quoted text", with <code>= != &gt; &gt;= &lt; &lt;= contains</code> and <code>and / or / not</code>.</p>
      <p>Useful macros: <code>[CharCapacity:Mia]</code>, <code>[CharPain:Mia]</code>, <code>[CharEmotion:Mia]</code>, <code>[Outfit]</code>, <code>[Restraint]</code>, <code>[Nozzle]</code>, <code>[Volume]</code>, <code>[PumpOn]</code>, <code>[GaugeVisible]</code>, <code>[DeviceInUse]</code>, <code>[LastPick]</code>. The full list is under System Variables in the character editor.</p>
    </>
  ) },
  { key: 'library', title: 'Rule Library', body: (
    <p>Main menu → <strong>Rule Library</strong>: shared rules in the same editor. In a card's Story Rules, <em>From the library</em> lists them — switch one on to use it live (a fix in the library updates every card using it), or <em>Copy</em> it in to change it just for that card. <em>Run a rule</em> steps can run library rules too. Rules can belong to a <strong>set</strong> (Dungeon, Clinic, Game show…): one switch in the card turns the whole set on or off. Start with one set per story; several at once can crowd a scene.</p>
  ) },
  { key: 'memory', title: 'Memory & Campaigns', body: (
    <>
      <p><strong>Memory</strong> lets a character remember you across sessions (per persona). Every message is indexed as it happens; when you start a <strong>New Session</strong>, the one that ended is summarised into a short <em>chapter</em>. Each reply then gets the latest chapters plus a few past moments relevant to what is happening now, fenced as <em>the past</em> so they never get confused with the current scene. Capacity numbers and device tags are never remembered — live state always comes from the scene. Memory is <strong>off</strong> for a plain card unless you tick <em>Remember past sessions</em> on its Scene tab, and always on for characters in the active Campaign.</p>
      <p>Chat → ⚙ → <strong>🧠 Memory</strong> shows what is remembered: edit, pin or delete chapters, add a pinned note, search and delete moments, or forget a session / everything. Search is keyword-based out of the box; for meaning-based recall, point <em>Advanced</em> at an embeddings endpoint (e.g. a llama.cpp server started with <code>--embedding</code>).</p>
      <p><strong>Who you play</strong>: pick any of your own personas when you start a playthrough, or switch in the box at the top of the play screen; they step into the campaign's persona slot and keep its place, gear and story. A persona's <em>Role</em> in the zone editor decides the options you're offered: someone who is inflated by others gets things to say and do, while the characters fetch the gear, fit it and work the pumps, in order and not before you've talked a little (or said you're ready).</p>
      <p><strong>Playing a campaign zone</strong> works like a text adventure. Type anything: whoever is in the room can answer, and walking out ends the talk. Short commands (<code>go lab</code>, <code>look mara</code>, <code>take cup</code>, <code>pump ivy 5</code>) run instantly; looking, checking your inventory, picking things up and putting them down never use a turn, unless a campaign rule reacts to <em>The player picks up an item</em>. Click a person to open everything about them, including what they remember. ℹ️ on a reply shows what it changed, and <strong>Recap</strong> sums up what happened lately. <strong>Campaign Rules</strong> can also be offered as suggestions: choose <em>The player picks an option the AI offers</em>, say what it is about, and picking it runs your steps. <em>Can be called in by</em> on a person lets others (or you, with <code>call mara</code>) bring them into a scene. A rule can show a Media Album picture with the <em>Show an image</em> step, also inside a choice. The strip above the text box shows how full you are and every pump, each with an on/off switch that uses no turn. Type <code>help</code> for the list, or click a name, the map or a panel instead. Start with <code>/</code> to insist on a command. <strong>Impersonate</strong> writes your next line, <strong>Force response</strong> makes someone answer, and both take what's in the text box as direction. Hover a line (tap it on a phone) to edit, regenerate, browse versions, inspect, speak or delete it. Regenerating the newest reply also takes back what it changed, except fullness.</p>
      <p><strong>Restraints hold.</strong> Someone strapped to furniture, or with their legs bound, can't leave or reach others: <code>struggle</code> (it gets easier each try) or have someone <code>free</code> you. Cuffed hands alone don't stop you walking. <strong>Attitudes</strong> run hostile, wary, neutral, warming, fond, devoted; the story moves them one step at a time, and you can set them on a person's card. Liquid pumps have a fluid you can pick, and pain follows fullness and pain tolerance.</p>
      <p><strong>Campaigns</strong> (☰ menu → Campaigns) group characters into one continuing story with shared memory: a premise, ▶ Play per character, options to recap last time, carry capacity and carry the player's scene state between sessions, and <strong>chapters</strong> — goals that steer each session. A chapter advances when a session's recap says its goal was reached. <strong>✨ Chapter Generator</strong> writes an escalating chapter plan from the premise and cast. Use <code>[Remembers:phrase]</code> in [If] conditions or text.</p>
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
