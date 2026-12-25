import React from 'react';
import { useApp } from '../../context/AppContext';
import { PUMP_DEVICE_OPTIONS, PUMP_FLUID_OPTIONS, FLUID_PUMP_DEVICES, OutfitDatalist } from '../../utils/pumpOptions';
import { ATTITUDES } from '../../constants/stateValues';

// Live Pump Setup (⚙ menu): which device is on each body and who operates it — changes apply to
// the very next reply. The card/story only provides the starting values; this is the real state.
// Text fields commit on blur / Enter (not per keystroke) so each change is one scene-state update.
function OutfitInput({ value, onCommit }) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => setV(value), [value]);
  return <input type="text" list="outfit-presets" value={v} placeholder="Outfit (blank = unspecified)" style={{ flex: 1, minWidth: 140 }}
    onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onCommit(v)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}
function RestraintInput({ value, onCommit }) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => setV(value), [value]);
  return <input type="text" value={v} placeholder="Restraint (blank = free)" style={{ flex: 1, minWidth: 140 }}
    onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onCommit(v)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

function PumpSetupPanel({ onClose }) {
  const { characters, personas, settings, sessionState, sendWsMessage, devices } = useApp();
  // Spare physical pumps a character's pump can drive (never the player's primary pump).
  const sparePumps = (devices || []).filter(d => d && d.deviceType === 'PUMP' && !d.isPrimaryPump);
  const card = (characters || []).find(c => c.id === settings?.activeCharacterId);
  const persona = (personas || []).find(p => p.id === settings?.activePersonaId);
  const mm = card?.multiChar?.enabled ? (card.multiChar.characters || []) : [];
  const isGroup = mm.length > 1;

  // Everyone in the scene gets outfit/restraint; pump rows only for those who can be pumped.
  const bodies = [{ key: 'player', name: persona?.displayName || 'Player', pumpable: true }];
  if (isGroup) mm.forEach((m, i) => { if (m?.name) bodies.push({ key: i === 0 ? 'base' : m.id, name: i === 0 ? (card.name || m.name) : m.name, pumpable: i === 0 ? !!(card.isPumpable || m.isPumpable) : !!m.isPumpable }); });
  else if (card?.name) bodies.push({ key: 'base', name: card.name, pumpable: !!card.isPumpable });

  const people = [persona?.displayName || 'Player', ...(isGroup ? mm.map((m, i) => (i === 0 ? card.name || m.name : m.name)) : (card?.name ? [card.name] : []))].filter(Boolean);
  const ss = sessionState.sceneState || {};
  const setField = (key, field, value) => sendWsMessage('scene_state_set', { target: key, field, value });

  return (
    <div className="pump-setup-overlay" onClick={onClose}>
      <div className="pump-setup-panel" onClick={(e) => e.stopPropagation()}>
        <div className="pump-setup-header">
          <strong>Scene &amp; pump setup</strong>
          <button type="button" className="pump-setup-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="pump-setup-hint">What each person is wearing, any restraint, and their pump. Sent to the AI every reply; changes apply from the next one. Pump actions with a “by” and the story itself keep the pumps up to date.</p>
        {/* Who's on what, worked by whom — the remembered pump ledger. */}
        <div className="pump-setup-devices">
          <div className="pump-setup-name">🎈 Pumps</div>
          {bodies.filter(b => b.pumpable).map(b => {
            const cur = ss[b.key] || {};
            const dev = PUMP_DEVICE_OPTIONS.find(o => o.value === cur.pumpDevice)?.label || 'default pump';
            const op = !cur.pumpOperator || cur.pumpOperator === 'auto' ? 'nobody set' : cur.pumpOperator === 'self' ? `${b.name} (self)` : cur.pumpOperator;
            return (
              <div key={`led-${b.key}`} className="pump-setup-dev">
                <span><strong>{b.name}</strong> — {dev} · worked by {op} · nozzle {cur.nozzle === 'in' ? 'in' : cur.nozzle === 'out' ? 'out' : '?'}{cur.hardwareDeviceId ? ` · real pump: ${(sparePumps.find(d => (d.id || d.deviceId || d.ip) === cur.hardwareDeviceId) || {}).label || 'linked'}` : ''}</span>
              </div>
            );
          })}
        </div>
        <OutfitDatalist />
        {(sessionState.activeDevices || []).length > 0 && (
          <div className="pump-setup-devices">
            <div className="pump-setup-name">🧰 In use</div>
            {(sessionState.activeDevices || []).map(d => (
              <div key={`${d.deviceId}-${d.on}`} className="pump-setup-dev">
                <span>{d.name} — on {bodies.find(b => b.key === d.on)?.name || d.on}{d.by ? `, by ${d.by}` : ''} · {d.total ? `${Math.max(0, d.total - (d.used || 0))} round(s) left` : 'until removed'}</span>
                <button type="button" className="pump-setup-nude" onClick={() => sendWsMessage('remove_story_device_now', { deviceId: d.deviceId, on: d.on })}>Remove</button>
              </div>
            ))}
          </div>
        )}
        {bodies.map(b => {
          const cur = ss[b.key] || {};
          const op = cur.pumpOperator || '';
          return (
            <div key={b.key} className="pump-setup-row">
              <div className="pump-setup-name">{b.name}</div>
              <OutfitInput value={cur.outfit || ''} onCommit={(v) => setField(b.key, 'outfit', v)} />
              <button type="button" className="pump-setup-nude" onClick={() => setField(b.key, 'outfit', 'nude')} title="Set outfit to nude">Nude</button>
              <RestraintInput value={cur.restraint || ''} onCommit={(v) => setField(b.key, 'restraint', v)} />
              <input type="text" key={`pose-${cur.pose || ''}`} defaultValue={cur.pose || ''} placeholder="Position (e.g. lying on the bed)" title="Body position" onBlur={(e) => e.target.value !== (cur.pose || '') && setField(b.key, 'pose', e.target.value)} />
              {b.key !== 'player' && <select value={cur.attitude || ''} onChange={(e) => setField(b.key, 'attitude', e.target.value)} title="How they feel about you overall. Shifts by itself while state tracking is on">
                <option value="">Attitude to you: not set</option>
                {ATTITUDES.map(a => <option key={a} value={a}>Attitude to you: {a}</option>)}
              </select>}
              {b.pumpable && (<>
              <button type="button" className={`pump-setup-nozzle ${cur.nozzle === 'in' ? 'in' : cur.nozzle === 'out' ? 'out' : ''}`}
                onClick={() => setField(b.key, 'nozzle', cur.nozzle === 'in' ? 'out' : 'in')}
                title="Tap to toggle whether the pump nozzle is inserted">
                {cur.nozzle === 'in' ? '● Nozzle inserted' : cur.nozzle === 'out' ? '○ Nozzle out' : '○ Nozzle: unspecified'}
              </button>
              <select value={cur.pumpDevice || ''} onChange={(e) => setField(b.key, 'pumpDevice', e.target.value)} title="Device">
                <option value="">Default ({b.key === 'player' && (sessionState.pumpType === 'bulb' || sessionState.pumpType === 'bike') ? sessionState.pumpType : 'electric on/off'})</option>
                {PUMP_DEVICE_OPTIONS.map(o => <option key={o.value} value={o.value} title={o.desc}>{o.label}</option>)}
              </select>
              {FLUID_PUMP_DEVICES.includes(cur.pumpDevice) && (
                <select value={cur.pumpFluid || 'water'} onChange={(e) => setField(b.key, 'pumpFluid', e.target.value)} title="Fluid">
                  {PUMP_FLUID_OPTIONS.map(o => <option key={o.value} value={o.value}>Fluid: {o.label}</option>)}
                </select>
              )}
              <select value={people.includes(op) || op === 'self' || op === '' || op === 'auto' ? op : '__other__'}
                onChange={(e) => setField(b.key, 'pumpOperator', e.target.value === '__other__' ? op : e.target.value)} title="Operated by">
                <option value="">Operated by: nobody / automatic</option>
                <option value="self">{b.name} (self)</option>
                {people.filter(n => n !== b.name).map(n => <option key={n} value={n}>{n}</option>)}
                {op && !people.includes(op) && op !== 'self' && op !== 'auto' && <option value="__other__">{op}</option>}
              </select>
              {bodies.filter(x => x.pumpable).length > 1 && (
                <button type="button" className={`pump-setup-nozzle ${cur.pumpTogether === 'yes' ? 'in' : ''}`}
                  onClick={() => setField(b.key, 'pumpTogether', cur.pumpTogether === 'yes' ? '' : 'yes')}
                  title="Pumps marked this way switch on and off as one: when any of them starts or stops, the rest follow. Needs at least two people marked.">
                  {cur.pumpTogether === 'yes' ? '● Runs with the others' : '○ Runs on its own'}
                </button>
              )}
              {b.key !== 'player' && sparePumps.length > 0 && (
                <select value={cur.hardwareDeviceId || ''} onChange={(e) => setField(b.key, 'hardwareDeviceId', e.target.value)}
                  title="A real pump that switches on and off with this character's pump (its own calibration sets their fill rate)">
                  <option value="">Real pump: none (simulated)</option>
                  {sparePumps.map(d => { const v = d.id || d.deviceId || d.ip; return <option key={v} value={v}>Real pump: {d.label || d.name || v}</option>; })}
                </select>
              )}
              </>)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default PumpSetupPanel;
