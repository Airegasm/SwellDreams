import React from 'react';
import { useApp } from '../context/AppContext';
import MemberCapacityGauge from './chat/MemberCapacityGauge';
import { maxVolumeFor, ccText } from '../utils/volume';

// Auto-pump rows: one compact row per pumpable character in the session —
// name · live capacity · AUTO-PUMP toggle. The toggle's armed state lives in AppContext
// (autoPumpArmed / toggleAutoPump) so the desktop strip and the mobile block stay in sync;
// its behavior gets wired later. Rendered in two places:
//   • AutoPumpHeader (default export) — fixed strip hanging from the desktop top frame
//   • AutoPumpRows — embedded in-flow under the mobile chat header (Chat.js)
export function AutoPumpRows() {
  const { characters, personas, settings, sessionState, toggleAutoPump, sendWsMessage, devices, pumpStatus } = useApp();

  const active = (characters || []).find(c => c.id === settings?.activeCharacterId);
  if (!active) return null;
  // The player's row comes first: same gauge (tap to set), cc from the fixed player volume, pain,
  // and their pump control (electric on/off, or one squeeze / stroke for a manual pump).
  const persona = (personas || []).find(p => p.id === settings?.activePersonaId);
  const playerCap = sessionState.capacity ?? 0;
  const playerMaxCc = parseInt(settings?.globalCharacterControls?.playerVolumeAt100, 10) || 8000;
  const pDev = (devices || []).find(d => d.isPrimaryPump === true) || (devices || []).find(d => d.deviceType === 'PUMP');
  const pKey = pDev ? (['govee', 'tuya', 'wyze'].includes(String(pDev.brand || '').toLowerCase()) ? pDev.deviceId : pDev.ip) : null;
  const playerPumpOn = !!(pKey && (pumpStatus || {})[pKey]) || !!sessionState.simulatedPumpOn; // simulated counts as running
  const manual = sessionState.pumpInit === 'manual';
  const playerRow = (
    <div className="auto-pump-row apr-player" key="player">
      <span className="apr-name" title={persona?.displayName || 'You'}>{persona?.displayName || 'You'}</span>
      <MemberCapacityGauge
        name={persona?.displayName || 'You'}
        capacity={playerCap}
        className="apr-cap"
        popupClassName="apr-cap-slider-popup"
        volumeText={`${ccText(playerCap, playerMaxCc)} · pain ${typeof sessionState.pain === 'number' ? sessionState.pain : 0}/10`}
        onChangeCapacity={(pct) => sendWsMessage('update_capacity', { capacity: pct })}
      />
      <button type="button"
        className={`apr-btn ${!manual && playerPumpOn ? 'on' : ''}`}
        onClick={() => (manual ? sendWsMessage('manual_pump', {}) : sendWsMessage(playerPumpOn ? 'primary_pump_off' : 'primary_pump_on', {}))}
        title={manual ? `One ${sessionState.pumpType === 'bike' ? 'stroke of the bike pump (200cc)' : 'squeeze of the bulb (40cc)'}` : (playerPumpOn ? 'Your pump is running — click to stop' : 'Start your pump')}>
        {manual ? (sessionState.pumpType === 'bike' ? 'STROKE' : 'SQUEEZE') : (playerPumpOn ? 'PUMP OFF' : 'PUMP ON')}
      </button>
    </div>
  );
  const mm = active.multiChar?.characters || [];
  const isGroup = !!active.multiChar?.enabled && mm.length > 1;

  // Pumpable rows: group → members flagged isPumpable (base member rides the main character
  // capacity + the classic inflation engine); single → the card itself when isPumpable.
  const rows = isGroup
    ? mm.filter(m => m?.isPumpable && m?.name).map(m => ({
        id: m.id,
        name: m.name,
        isBase: !!mm[0] && m.id === mm[0].id,
        cap: mm[0] && m.id === mm[0].id ? (sessionState.characterCapacity ?? 0) : (sessionState.memberCapacities?.[m.id] ?? 0),
        maxCc: maxVolumeFor(active, m, !!mm[0] && m.id === mm[0].id)
      }))
    : (active.isPumpable ? [{ id: 'base', name: active.name, isBase: true, cap: sessionState.characterCapacity ?? 0, maxCc: maxVolumeFor(active, mm[0], true) }] : []);

  return (
    <>
      {playerRow}
      {rows.map(r => {
        // Lit = LIVE engine state, so bursts / e-stops / trigger-driven pumps reflect here too.
        const on = r.isBase ? !!sessionState.characterInflating : !!sessionState.memberInflating?.[r.id];
        return (
          <div className="auto-pump-row" key={r.id}>
            <span className="apr-name" title={r.name}>{r.name}</span>
            {/* Tap the gauge to set this character's capacity (moved here from the portrait overlay). */}
            <MemberCapacityGauge
              name={r.name}
              capacity={r.cap}
              className="apr-cap"
              popupClassName="apr-cap-slider-popup"
              volumeText={ccText(r.cap, r.maxCc)}
              onChangeCapacity={(pct) => r.isBase
                ? sendWsMessage('update_character_capacity', { characterCapacity: pct })
                : sendWsMessage('update_member_capacity', { memberId: r.id, capacity: pct })}
            />
            <button type="button"
              className={`apr-btn ${on ? 'on' : ''}`}
              onClick={() => toggleAutoPump(r.isBase ? '' : r.id, !on)}
              title={on ? `${r.name}'s auto-pump is inflating — click to stop` : `Start ${r.name}'s auto-pump (mock inflation at the card's calibration rate)`}>
              {on ? 'AUTO-PUMP OFF' : 'AUTO-PUMP ON'}
            </button>
          </div>
        );
      })}
    </>
  );
}

// Desktop strip: fixed under the top frame, centered between the corner toppers.
function AutoPumpHeader({ visible }) {
  const { characters, settings } = useApp();
  if (!visible) return null;
  // Cheap emptiness pre-check so we don't render an empty shell (AutoPumpRows also self-nulls).
  const active = (characters || []).find(c => c.id === settings?.activeCharacterId);
  if (!active) return null; // the player's own row is always shown

  return (
    <div className="auto-pump-header">
      <AutoPumpRows />
    </div>
  );
}

export default AutoPumpHeader;
