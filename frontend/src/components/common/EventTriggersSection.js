import React, { useState, useEffect } from 'react';
import ScopeTreeSection from './ScopeTreeSection';
import { useApp } from '../../context/AppContext';

// Phase 3 (Flow→Trigger): per-card Event Triggers — the tree-side replacement for a flow's
// trigger node. Each binding = { id, event, filter, ref } and fires its Trigger Tree when the
// chosen event occurs. Stored on the card's treeRefs.events array.
//
//   event  ∈ device_on | device_off | player_state_change | char_state_change | idle | random
//   filter = { deviceId } | { stateType, operator, value, fireOnce } | { idleSeconds } | { probability }
//            (+ optional { cooldown } = minimum messages between fires)
//   ref    = {inline}|{treeId} (handled by ScopeTreeSection)

const EVENT_TYPES = [
  { value: 'every_reply', label: 'Every reply (always-on)' },
  { value: 'device_on', label: 'Device turns ON' },
  { value: 'device_off', label: 'Device turns OFF' },
  { value: 'ai_speaks', label: 'AI speaks (keyword)' },
  { value: 'player_speaks', label: 'Player speaks (keyword optional)' },
  { value: 'player_state_change', label: 'Player state change' },
  { value: 'char_state_change', label: 'Character state change' },
  { value: 'idle', label: 'Idle (no activity)' },
  { value: 'random', label: 'Random (per reply)' },
  { value: 'minigame_miss', label: 'MiniGame miss' },
];

const PLAYER_STATES = [
  { value: 'capacity', label: 'Capacity (%)' },
  { value: 'pain', label: 'Pain (0–10)' },
  { value: 'emotion', label: 'Emotion' },
];
const CHAR_STATES = [{ value: 'characterCapacity', label: 'Character Capacity (%)' }];
const OPERATORS = ['>=', '>', '<=', '<', '==', '!='];

const rid = () => `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const newBinding = () => ({
  id: rid(),
  event: 'device_on',
  filter: {},
  ref: { inline: { id: `tree-${rid()}`, name: 'Event Script', nodes: [] } },
});

function EventTriggersSection({ events = [], onChange, rowProps = {}, source = 'from card', storyEvents = [] }) {
  const { api } = useApp();
  const [devices, setDevices] = useState([]);
  useEffect(() => { api.getDevices().then(d => setDevices(Array.isArray(d) ? d : [])).catch(() => {}); }, [api]);

  const list = Array.isArray(events) ? events : [];
  const update = (id, patch) => onChange(list.map(b => (b.id === id ? { ...b, ...patch } : b)));
  const updateFilter = (id, fpatch) => onChange(list.map(b => (b.id === id ? { ...b, filter: { ...(b.filter || {}), ...fpatch } } : b)));
  const add = () => onChange([...list, newBinding()]);
  const remove = (id) => onChange(list.filter(b => b.id !== id));

  const deviceValue = (d) => d.deviceId || d.ip || '';
  const deviceLabel = (d) => `${d.name || d.deviceType || 'Device'} (${deviceValue(d)})`;

  const renderFilter = (b) => {
    const f = b.filter || {};
    switch (b.event) {
      case 'every_reply':
        return <span className="section-hint">runs this tree every reply (recurring nodes each turn, once nodes once) — the Always-On replacement</span>;
      case 'device_on':
      case 'device_off':
        return (
          <select value={f.deviceId || ''} onChange={(e) => updateFilter(b.id, { deviceId: e.target.value })} title="Which device (blank = any)">
            <option value="">— any device —</option>
            {devices.map(d => <option key={deviceValue(d)} value={deviceValue(d)}>{deviceLabel(d)}</option>)}
          </select>
        );
      case 'player_state_change':
      case 'char_state_change': {
        const states = b.event === 'char_state_change' ? CHAR_STATES : PLAYER_STATES;
        return (
          <>
            <select value={f.stateType || states[0].value} onChange={(e) => updateFilter(b.id, { stateType: e.target.value })}>
              {states.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <select value={f.operator || '>='} onChange={(e) => updateFilter(b.id, { operator: e.target.value })}>
              {OPERATORS.map(op => <option key={op} value={op}>{op}</option>)}
            </select>
            <input type="number" value={f.value ?? ''} placeholder="value" style={{ width: 70 }}
              onChange={(e) => updateFilter(b.id, { value: e.target.value === '' ? '' : Number(e.target.value) })} />
            <label className="tree-check" title="Fire only once per crossing — re-arms when the condition becomes false again">
              <input type="checkbox" checked={!!f.fireOnce} onChange={(e) => updateFilter(b.id, { fireOnce: e.target.checked })} /> once
            </label>
          </>
        );
      }
      case 'player_speaks':
        return (
          <>
            <input type="text" value={f.keywords || ''} placeholder="keywords (comma-sep, blank = ANY player message)" style={{ minWidth: 200 }}
              onChange={(e) => updateFilter(b.id, { keywords: e.target.value })} title="Fire when the player's message contains any of these (comma-separated). Blank = every player message." />
            <label className="tree-check" title="Match whole words only">
              <input type="checkbox" checked={f.matchWholeWords !== false} onChange={(e) => updateFilter(b.id, { matchWholeWords: e.target.checked })} /> whole words
            </label>
          </>
        );
      case 'ai_speaks':
        return (
          <>
            <input type="text" value={f.keywords || ''} placeholder="keywords (comma-sep, blank = any)" style={{ minWidth: 200 }}
              onChange={(e) => updateFilter(b.id, { keywords: e.target.value })} title="Fire when the AI's reply contains any of these (comma-separated). Blank = every AI message." />
            <label className="tree-check" title="Match whole words only">
              <input type="checkbox" checked={f.matchWholeWords !== false} onChange={(e) => updateFilter(b.id, { matchWholeWords: e.target.checked })} /> whole words
            </label>
          </>
        );
      case 'idle':
        return (
          <label className="section-hint" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            after
            <input type="number" value={f.idleSeconds ?? 300} min={5} style={{ width: 80 }}
              onChange={(e) => updateFilter(b.id, { idleSeconds: Number(e.target.value) })} /> s idle
          </label>
        );
      case 'random':
        return (
          <label className="section-hint" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="number" value={f.probability ?? 0} min={0} max={100} style={{ width: 70 }}
              onChange={(e) => updateFilter(b.id, { probability: Number(e.target.value) })} /> % chance / reply
          </label>
        );
      case 'minigame_miss':
        return <span className="section-hint">fires on every wrong move in a tree-called MiniGame (e.g. a Simon miss) — put penalty pumps/messages here</span>;
      default:
        return null;
    }
  };

  return (
    <div className="event-triggers-section">
      {list.length === 0 && (
        <p className="section-hint">No reactions. Add one to fire a story Event (or run a script) when something happens: the player says a keyword, a device toggles, a state crosses a threshold, the session goes idle, or at random each reply.</p>
      )}
      {list.map(b => (
        <div key={b.id} className="event-trigger-binding" style={{ border: '1px solid var(--border-color, #444)', borderRadius: 6, padding: 8, marginBottom: 10 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
            <label className="tree-check" title="Enabled — untick to keep this trigger dormant (a Reaction Toggle block can flip it in-session by name)">
              <input type="checkbox" checked={b.enabled !== false} onChange={(e) => update(b.id, { enabled: e.target.checked })} />
            </label>
            <input type="text" value={b.name || ''} placeholder="name (optional)" style={{ width: 110 }}
              onChange={(e) => update(b.id, { name: e.target.value })}
              title="Optional name — Reaction Toggle blocks target reactions by this name" />
            <select value={b.event} onChange={(e) => update(b.id, { event: e.target.value, filter: {} })} title="Event that fires this tree">
              {EVENT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            {renderFilter(b)}
            {b.event !== 'random' && (
              <label className="section-hint" style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Minimum messages between fires (0 = no cooldown)">
                cooldown
                <input type="number" value={b.filter?.cooldown ?? 0} min={0} style={{ width: 60 }}
                  onChange={(e) => updateFilter(b.id, { cooldown: Number(e.target.value) })} /> msgs
              </label>
            )}
            <label className="tree-check" title="Priority — when this and other reactions conflict (match the same turn), this one fires FIRST and suppresses the others. One-shot: after it fires once it steps aside permanently, letting the conflicting trigger(s) take over.">
              <input type="checkbox" checked={!!b.priority} onChange={(e) => update(b.id, { priority: e.target.checked })} /> priority
            </label>
            <button type="button" className="btn btn-sm btn-danger" style={{ marginLeft: 'auto' }} onClick={() => remove(b.id)} title="Delete this reaction">🗑️</button>
          </div>
          {storyEvents.length > 0 && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
              <span className="section-hint">Fire story event:</span>
              <select value={b.eventId || ''} onChange={(e) => update(b.id, { eventId: e.target.value })} title="A story Event (Beats & Events tab) fired when this reaction happens — and/or run the script below">
                <option value="">(none — script only)</option>
                {storyEvents.map(ev => <option key={ev.id} value={ev.id}>⚡ {ev.name || ev.id}</option>)}
              </select>
            </div>
          )}
          <ScopeTreeSection defaultOnce={b.event === 'every_reply' || b.event === 'random'} label="" hint="" refValue={b.ref} onChange={(r) => update(b.id, { ref: r })}
            defaultName="Event Script" source={source} rowProps={rowProps} />
        </div>
      ))}
      <button type="button" className="btn btn-sm btn-primary" onClick={add}>+ Add Reaction</button>
    </div>
  );
}

export default EventTriggersSection;
