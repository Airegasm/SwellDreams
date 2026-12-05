import React, { useState, useEffect, useCallback } from 'react';
import { useApp } from '../../context/AppContext';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';

// Pump/device behavior controls, migrated out of "Global Character Controls" into the
// Automatic Pumps → Settings sub-tab. All values persist to settings.globalCharacterControls.
function PumpSettings() {
  const { settings, api } = useApp();
  const [cc, setCc] = useState(settings?.globalCharacterControls || {});

  useEffect(() => {
    if (settings?.globalCharacterControls) setCc(settings.globalCharacterControls);
  }, [settings?.globalCharacterControls]);

  // What actually applies right now (the smallest of the stacked limits wins).
  const [eff, setEff] = useState(null);
  useEffect(() => {
    apiFetch(`${API_BASE}/api/pump/effective`).then(setEff).catch(() => setEff(null));
  }, [cc]);

  const update = useCallback((key, value) => {
    setCc(prev => {
      const next = { ...prev, [key]: value };
      api.updateSettings?.({ globalCharacterControls: next }).catch(() => {});
      return next;
    });
  }, [api]);

  // On-by-default master switches (undefined => on).
  const master = cc.allowLlmDeviceControl ?? true;
  const autoCap = cc.useAutoCapacity ?? true;

  return (
    <div className="pump-settings">
      <p className="section-description">
        How the AI drives pumps and how capacity is tracked. These apply to every card.
      </p>

      {/* 1. AI Pump Control master switch (on by default) */}
      <div className="character-control-row">
        <label className="toggle-switch">
          <input type="checkbox" checked={master}
            onChange={(e) => update('allowLlmDeviceControl', e.target.checked)} />
          <span className="toggle-slider"></span>
        </label>
        <div className="control-label-group">
          <span className="toggle-label">AI Pump Control (Master Switch)</span>
          <span className="control-hint">The AI can operate pumps and devices by including [pump on], [vibe on], etc. in its responses. Master switch for all AI device control.</span>
        </div>
      </div>

      <div className="character-control-row">
        <label className="toggle-switch">
          <input type="checkbox" checked={cc.detectPlayerPumpActions ?? true}
            onChange={(e) => update('detectPlayerPumpActions', e.target.checked)} />
          <span className="toggle-slider"></span>
        </label>
        <div className="control-label-group">
          <span className="toggle-label">Follow pump actions in my messages</span>
          <span className="control-hint">When you write that you switch a pump on or off — yours or a character's (“I flip my pump on”, “I shut off Mia's pump”) — that pump follows and the character reacts. Your own pump only turns ON while AI Pump Control is on; a locked pump (Release Button) can't be switched off this way.</span>
        </div>
      </div>

      {eff && master && (
        <div className="character-control-row sub-control" style={{ fontSize: '0.85rem', background: 'rgba(76,175,80,0.08)', border: '1px solid rgba(76,175,80,0.3)', borderRadius: 6, padding: '6px 10px' }}>
          <span>
            <strong>In effect now:</strong> each AI [pump on] runs {eff.latch ? 'until [pump off] (latched)' : eff.minOn ? `${eff.minOn}–${eff.maxOn}s (random)` : `${eff.maxOn}s`}
            {!eff.latch && <> — the limit comes from {eff.maxFrom}.</>}
            {eff.storyPumpDisabled && <> The pump is currently <em>disabled in the story</em>.</>}
          </span>
        </div>
      )}
      {/* Player volume at 100% — fixed, so cc / manual-pump squeezes line up with the calibration. */}
      <div className="character-control-row sub-control" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        title="Your belly's volume at 100% capacity. Calibration is the seconds your pump takes to reach 100%, so this ties cc to pump time: a bulb squeeze (50cc) or bike stroke (200cc) runs the pump for exactly its share. Past 100% is over-inflation.">
        <label className="control-inline-label">Player volume at 100%:</label>
        <input type="number" min="1000" max="30000" step="500" className="control-number-input"
          value={cc.playerVolumeAt100 || 8000}
          onChange={(e) => update('playerVolumeAt100', Math.max(1000, parseInt(e.target.value, 10) || 8000))} />
        <span className="control-inline-hint">cc (bulb squeeze = 50cc, bike stroke = 200cc)</span>
      </div>
      {/* 2. Max On Duration (only when the master switch is on) */}
      {master && (
        <div className="character-control-row sub-control" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--spacing-lg)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <label className="control-inline-label">Max On Duration:</label>
            <input type="number" min="5" max="300" step="5" className="control-number-input"
              value={cc.llmDeviceControlMaxSeconds ?? 30}
              onChange={(e) => update('llmDeviceControlMaxSeconds', parseInt(e.target.value) || 30)} />
            <span className="control-inline-hint">sec</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}
            title="Optional. When set, each AI [pump on] runs a random length between this and Max On Duration instead of always the max. Blank/0 = always the max.">
            <label className="control-inline-label">Min On Duration:</label>
            <input type="number" min="0" max="300" step="1" className="control-number-input"
              value={cc.llmDeviceControlMinSeconds || ''} placeholder="off"
              onChange={(e) => update('llmDeviceControlMinSeconds', Math.max(0, parseInt(e.target.value, 10) || 0))} />
            <span className="control-inline-hint">sec (random between min–max)</span>
          </div>
        </div>
      )}

      {/* 3. Pump Trigger Phrase Assist (off by default) — only relevant when the master switch is on;
             with AI Pump Control off, prose reinforcement is ignored, so hide it to avoid confusion. */}
      {master && (
        <div className="character-control-row">
          <label className="toggle-switch">
            <input type="checkbox" checked={!!cc.allowProseReinforcement}
              onChange={(e) => update('allowProseReinforcement', e.target.checked)} />
            <span className="toggle-slider"></span>
          </label>
          <div className="control-label-group">
            <span className="toggle-label">Pump Trigger Phrase Assist</span>
            <span className="control-hint">Helps weaker models: scans the AI's narration for pump trigger phrases and fires the pump even when it forgets the [pump on] tag. Off by default. (Turning the pump OFF from narration is always on.)</span>
          </div>
        </div>
      )}

      <hr className="control-divider" />

      {/* 4. Use Auto-Capacity (on by default) */}
      <div className="character-control-row">
        <label className="toggle-switch">
          <input type="checkbox" checked={autoCap}
            onChange={(e) => update('useAutoCapacity', e.target.checked)} />
          <span className="toggle-slider"></span>
        </label>
        <div className="control-label-group">
          <span className="toggle-label">Use Auto-Capacity</span>
          <span className="control-hint">Track capacity automatically from a calibrated pump's run time. Calibrate pumps in the Pumps tab.</span>
        </div>
      </div>

      {/* 5. Allow Over-Inflation */}
      <div className="character-control-row">
        <label className="toggle-switch">
          <input type="checkbox" checked={!!cc.allowOverInflation}
            onChange={(e) => update('allowOverInflation', e.target.checked)} />
          <span className="toggle-slider"></span>
        </label>
        <div className="control-label-group">
          <span className="toggle-label">Allow Over-Inflation</span>
          <span className="control-hint">When OFF, pumps auto-stop at 100% capacity and cannot be reactivated until capacity drops.</span>
        </div>
      </div>

      {/* 6. Capacity Multiplier */}
      <div className="character-control-row">
        <label className="control-inline-label">Capacity Multiplier:</label>
        <input type="range" min="0.25" max="3" step="0.25" className="multiplier-slider"
          value={cc.autoCapacityMultiplier ?? 1.0}
          onChange={(e) => update('autoCapacityMultiplier', parseFloat(e.target.value))} />
        <span className="multiplier-value">{cc.autoCapacityMultiplier ?? 1.0}x</span>
        <span className="control-inline-hint">Speed of capacity tracking (1x = calibrated rate)</span>
      </div>

      <hr className="control-divider" />

      {/* 7. Auto-Pop Roleplay + Hide from Details */}
      <div className="character-control-row">
        <label className="toggle-switch">
          <input type="checkbox" checked={!!cc.enableAutoPopRoleplay}
            onChange={(e) => update('enableAutoPopRoleplay', e.target.checked)} />
          <span className="toggle-slider"></span>
        </label>
        <div className="control-label-group">
          <span className="toggle-label">Enable Auto-Pop Roleplay</span>
          {!cc.allowOverInflation ? (
            <span className="control-hint">Display POP portrait at 100% capacity.</span>
          ) : (
            <div className="control-hint auto-pop-options">
              <label className="radio-option">
                <input type="radio" name="autoPopMode" checked={(cc.autoPopMode || 'fixed') === 'fixed'}
                  onChange={() => update('autoPopMode', 'fixed')} disabled={!cc.enableAutoPopRoleplay} />
                <span>Display POP portrait at</span>
                <input type="number" min="100" max="999" className="auto-pop-input"
                  value={cc.autoPopFixedPercent ?? 110}
                  onChange={(e) => update('autoPopFixedPercent', parseInt(e.target.value) || 100)}
                  disabled={!cc.enableAutoPopRoleplay || (cc.autoPopMode || 'fixed') !== 'fixed'} />
                <span>%</span>
              </label>
              <label className="radio-option">
                <input type="radio" name="autoPopMode" checked={cc.autoPopMode === 'random'}
                  onChange={() => update('autoPopMode', 'random')} disabled={!cc.enableAutoPopRoleplay} />
                <span>Random between</span>
                <input type="number" min="100" max="999" className="auto-pop-input"
                  value={cc.autoPopRandomMin ?? 100}
                  onChange={(e) => update('autoPopRandomMin', parseInt(e.target.value) || 100)}
                  disabled={!cc.enableAutoPopRoleplay || cc.autoPopMode !== 'random'} />
                <span>% and</span>
                <input type="number" min="100" max="999" className="auto-pop-input"
                  value={cc.autoPopRandomMax ?? 150}
                  onChange={(e) => update('autoPopRandomMax', parseInt(e.target.value) || 150)}
                  disabled={!cc.enableAutoPopRoleplay || cc.autoPopMode !== 'random'} />
                <span>%</span>
              </label>
            </div>
          )}
        </div>
      </div>

      <div className="character-control-row">
        <label className="toggle-switch">
          <input type="checkbox" checked={cc.hidePlayerBurstFromDetails ?? true}
            onChange={(e) => update('hidePlayerBurstFromDetails', e.target.checked)} />
          <span className="toggle-slider"></span>
        </label>
        <div className="control-label-group">
          <span className="toggle-label">Hide from Details Panel</span>
          <span className="control-hint">Hide the player Auto-Pop threshold from the info panel below the character portrait.</span>
        </div>
      </div>
    </div>
  );
}

export default PumpSettings;
