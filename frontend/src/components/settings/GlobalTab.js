import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { API_BASE } from '../../config';
import { apiFetch } from '../../utils/api';
import { useError } from '../../context/ErrorContext';
import DataTab from './DataTab';
import './SettingsTabs.css';

function GlobalTab() {
  const { sessionState, sendWsMessage, settings, api, controlMode, setControlMode, simulationRequired, simulationReason, devices, characters } = useApp();
  const { showError } = useError();
  const navigate = useNavigate();
  const [showFlowModal, setShowFlowModal] = useState(false);

  // Timer refs for calibration
  const pumpTimerRef = useRef(null);
  const selectedPumpIdRef = useRef(null);
  const pumpDevicesRef = useRef([]);
  const apiRef = useRef(api);
  const elapsedRef = useRef(0);
  const cycleIdRef = useRef(0); // Unique ID for each pump cycle
  const cycleDurationRef = useRef(5); // Current cycle duration for timer callback
  const [globalPrompt, setGlobalPrompt] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const draftInitialized = useRef(false);


  // Remote Settings state
  const [remoteSettings, setRemoteSettings] = useState({ allowRemote: false, whitelistedIps: [], isLocalRequest: false });

  // Voice / TTS (F2): config mirrors settings.tts; voices scanned server-side from the models dir.
  const [ttsCfg, setTtsCfg] = useState({ enabled: false, piperPath: '', voicesDir: '', defaultVoice: '', autoSpeak: false });
  const [ttsVoices, setTtsVoices] = useState([]);
  const [ttsMsg, setTtsMsg] = useState('');
  useEffect(() => { if (settings?.tts) setTtsCfg(c => ({ ...c, ...settings.tts })); }, [settings?.tts]);
  const refreshTtsVoices = useCallback(() => {
    api.getTtsVoices?.().then(d => setTtsVoices(d?.voices || [])).catch(() => {});
  }, [api]);
  useEffect(() => { refreshTtsVoices(); }, [refreshTtsVoices]);
  const saveTts = async (cfg) => {
    setTtsCfg(cfg);
    try { await api.updateSettings({ tts: cfg }); setTtsMsg(''); refreshTtsVoices(); }
    catch (e) { setTtsMsg('Save failed: ' + (e.message || e)); }
  };
  const testTtsVoice = async () => {
    setTtsMsg('Synthesizing…');
    try {
      const r = await api.ttsSpeak('Voice check. This is your SwellDreams narrator.', ttsCfg.defaultVoice);
      new Audio(`${API_BASE}${r.url}`).play().catch(() => {});
      setTtsMsg('✓ Played');
    } catch (e) { setTtsMsg('✗ ' + (e.message || e)); }
  };
  const [newIp, setNewIp] = useState('');
  const [isLoadingRemote, setIsLoadingRemote] = useState(true);

  // Global Character Controls state
  const [characterControls, setCharacterControls] = useState({
    startNewSessionOnSelect: true,
    useAutoCapacity: false,
    hasCalibrated: false,
    autoLinkCapacityToPain: true,
    autoCapacityMultiplier: 1.0,
    allowLlmDeviceControl: false,
    allowProseReinforcement: false,
    llmDeviceControlMaxSeconds: 30,
    llmDeviceControlPulseDuration: 3,
    allowOverInflation: false,
    enableAutoPopRoleplay: false,
    autoPopMode: 'fixed',
    autoPopFixedPercent: 110,
    autoPopRandomMin: 100,
    autoPopRandomMax: 150
  });

  // Calibration modal state
  const [showCalibrationModal, setShowCalibrationModal] = useState(false);
  const [isClosingModal, setIsClosingModal] = useState(false);
  const [calibrationState, setCalibrationState] = useState({
    selectedPumpId: null,
    currentTime: 0,
    capacity: 0,
    painLevel: 0,
    phase: 'setup', // 'setup' | 'running' | 'paused' | 'stopped' | 'complete'
    isPumpRunning: false,
    cycleDuration: 5 // 5-30 in 5-second increments, or 'continuous'
  });

  // Manual calibration modal state
  const [showManualCalibrationModal, setShowManualCalibrationModal] = useState(false);
  const [manualCalibrationData, setManualCalibrationData] = useState({
    secondsTo100: '',
    painLevelAt100: 0
  });

  // Resume calibration popup state
  const [showResumePopup, setShowResumePopup] = useState(false);
  const [resumeData, setResumeData] = useState({
    pumpId: null,
    time: 0,
    capacity: 0,
    painLevel: 0,
    cycleDuration: 5
  });

  // Get Julie character for calibration modal
  const julieCharacter = characters.find(c => c.name === 'Julie');

  // Get pump devices
  const pumpDevices = devices.filter(d => d.deviceType === 'PUMP');
  const primaryPump = pumpDevices.find(d => d.isPrimary);

  // Helper to get device identifier - Tuya/Govee use deviceId, TPLink uses ip
  const getDeviceIdentifier = (device) => {
    if (!device) return null;
    if (device.brand === 'tuya' || device.brand === 'govee') {
      return device.deviceId;
    }
    return device.ip;
  };

  // Keep refs in sync for use in interval callbacks (avoids stale closures)
  useEffect(() => {
    selectedPumpIdRef.current = calibrationState.selectedPumpId;
  }, [calibrationState.selectedPumpId]);

  useEffect(() => {
    cycleDurationRef.current = calibrationState.cycleDuration;
  }, [calibrationState.cycleDuration]);

  useEffect(() => {
    pumpDevicesRef.current = pumpDevices;
  }, [pumpDevices]);

  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  // Fire-and-forget safety off for the currently selected calibration pump.
  // Uses refs so it is safe to call from unmount cleanup without stale closures.
  const safetyOffSelectedPump = useCallback(() => {
    const currentPumpId = selectedPumpIdRef.current;
    if (!currentPumpId) return; // guard for a missing id
    const pump = pumpDevicesRef.current.find(p => p.id === currentPumpId);
    if (!pump) return;
    try {
      Promise.resolve(
        apiRef.current.deviceOff(getDeviceIdentifier(pump), {
          childId: pump.childId,
          brand: pump.brand
        })
      ).catch(error => {
        console.error('[Calibration] Safety pump-off failed:', error);
      });
    } catch (error) {
      console.error('[Calibration] Safety pump-off threw:', error);
    }
  }, []);

  // Handle pump selection
  const handlePumpSelect = (pumpId) => {
    const pump = pumpDevices.find(p => p.id === pumpId);
    selectedPumpIdRef.current = pumpId; // Update ref immediately
    setCalibrationState(prev => ({
      ...prev,
      selectedPumpId: pumpId,
      currentTime: pump?.calibrationTime || 0,
      capacity: 0,
      painLevel: 0
    }));
  };

  // Handle Configure Devices button
  const handleConfigureDevices = () => {
    // Safety: ensure the calibration pump is commanded OFF before navigating away.
    safetyOffSelectedPump();
    setShowCalibrationModal(false);
    navigate('/settings', { state: { activeTab: 'device' } });
  };

  // Get Julie's dynamic message based on calibration phase and capacity
  const getJulieMessage = useCallback(() => {
    const { capacity, phase } = calibrationState;

    if (phase === 'setup') {
      return `"Hello! My name is Julie, and I'm going to help you find your limits. We'll be inflating you in 5-second increments. After each burst, tell me how full you feel and how much it hurts. If you need to resume a calibration that was previously interrupted, press Resume Calibration. Ready?"`;
    }

    if (phase === 'running') {
      return `"Here we go... breathe deeply and let it fill you up..."`;
    }

    if (phase === 'stopped') {
      return `"Taking a break? That's okay! When you're ready to continue, just press Continue. We'll get you to your limit together!"`;
    }

    if (phase === 'complete') {
      return `"Oh my! Look at that belly - you look like you're about to pop! You've done wonderfully. Press Finish to save your calibration data."`;
    }

    // Paused phase - messages by capacity level with belly pressing instructions
    if (capacity < 5) return `"Alright, we're just getting started. Move the sliders to show how you feel, then press Continue for another burst!"`;
    if (capacity < 15) return `"Just a little air so far. How does that feel? Give your belly a gentle poke - feel how soft it still is? Adjust your sliders and let's keep going!"`;
    if (capacity < 25) return `"You're warming up nicely! That belly is starting to show. Try pressing gently on the sides - feel it starting to firm up? Ready for more?"`;
    if (capacity < 35) return `"Mmm, looking fuller already! Press your palm flat against your belly and push in slowly. Feel that pressure? Now imagine how much tighter it's going to get!"`;
    if (capacity < 45) return `"Almost halfway there! Squeeze your belly from both sides with your hands - feel how round it's becoming? Press in firmly once or twice. Keep those sliders updated!"`;
    if (capacity < 55) return `"Halfway! You're doing great. Press down on top of your belly with both hands - that's a nice tight drum forming! Give it three good presses and feel how full you are."`;
    if (capacity < 65) return `"Past the halfway mark! The real challenge begins now. Squeeze from the sides firmly, then press directly in with your fist - hold it for a moment. Your belly looks wonderfully distended! Don't stop now!"`;
    if (capacity < 75) return `"Seventy percent! You're getting so big! I know it feels like you might pop, but you can take more. Press hard into your belly from multiple angles - sides, top, directly in. Do it five times. Feel how incredibly tight you are!"`;
    if (capacity < 85) return `"Eighty percent! Oh, that belly is stretched so tight! Squeeze from the sides as hard as you can, then press your fist deep into the center - hold for three seconds. Do this three times. You're almost there - don't give up now!"`;
    if (capacity < 95) return `"Ninety percent! You're incredible! Press and squeeze everywhere - sides, top, bottom, deep into the center. Ten firm presses all around. I know you feel like you're about to burst, but your body can handle more than you think. Just a little more!"`;
    if (capacity < 100) return `"So close to bursting! Your belly is enormous! Give it everything - squeeze from both sides as hard as you can while pressing in with your thumbs. Knead it like dough, press deep, feel every bit of that pressure. One more push to reach 100%! You've got this!"`;

    return `"Calibration in progress..."`;
  }, [calibrationState]);

  // Stop pump helper function - uses ref to avoid stale closure issues
  const stopPump = useCallback(async (autoStopped = false) => {
    // Use ref to get current pump ID (avoids stale closure from interval callback)
    const currentPumpId = selectedPumpIdRef.current;
    const pump = pumpDevices.find(p => p.id === currentPumpId);

    // Clear timer first
    if (pumpTimerRef.current) {
      clearInterval(pumpTimerRef.current);
      pumpTimerRef.current = null;
    }

    if (pump) {
      try {
        console.log('[Calibration] Stopping pump:', pump.label || pump.name);
        await api.deviceOff(getDeviceIdentifier(pump), {
          childId: pump.childId,
          brand: pump.brand
        });
        console.log('[Calibration] Pump stopped successfully');
      } catch (error) {
        console.error('[Calibration] Failed to stop pump:', error);
      }
    } else {
      console.warn('[Calibration] stopPump called but no pump found for ID:', currentPumpId);
    }

    setCalibrationState(prev => ({
      ...prev,
      isPumpRunning: false,
      phase: autoStopped ? 'paused' : 'stopped'
    }));
  }, [pumpDevices, api]);

  // Recursive timeout tick function - defined outside useCallback to avoid closure issues
  const runTimerTick = useCallback(async (tickCount, cycleId) => {
    // Check if this cycle is still valid
    if (cycleIdRef.current !== cycleId) {
      console.log('[Calibration] Cycle cancelled:', cycleId, 'current:', cycleIdRef.current);
      return;
    }

    const duration = cycleDurationRef.current;
    const isContinuous = duration === 'continuous';
    console.log('[Calibration] Tick', tickCount, isContinuous ? '(continuous)' : `of ${duration}`, 'cycle:', cycleId);
    setCalibrationState(prev => ({ ...prev, currentTime: prev.currentTime + 1 }));

    // For continuous mode, never auto-stop - user must press Pause
    // For fixed duration, stop when tickCount reaches the duration
    if (!isContinuous && tickCount >= duration) {
      // Done - stop the pump
      console.log(`[Calibration] ${duration} seconds reached, stopping pump`);
      pumpTimerRef.current = null;

      const pumpId = selectedPumpIdRef.current;
      const pumpToStop = pumpDevicesRef.current.find(p => p.id === pumpId);
      const currentApi = apiRef.current;

      if (pumpToStop && currentApi) {
        console.log('[Calibration] Sending OFF to:', pumpToStop.label || pumpToStop.name);
        // Get correct identifier - Tuya/Govee use deviceId, TPLink uses ip
        const deviceIdentifier = (pumpToStop.brand === 'tuya' || pumpToStop.brand === 'govee')
          ? pumpToStop.deviceId
          : pumpToStop.ip;
        try {
          // Send OFF command twice for reliability (some smart plugs need this)
          await currentApi.deviceOff(deviceIdentifier, {
            childId: pumpToStop.childId,
            brand: pumpToStop.brand
          });
          console.log('[Calibration] First OFF command completed');

          // Small delay then send again
          await new Promise(resolve => setTimeout(resolve, 300));

          await currentApi.deviceOff(deviceIdentifier, {
            childId: pumpToStop.childId,
            brand: pumpToStop.brand
          });
          console.log('[Calibration] Second OFF command completed');

          // Give the device time to actually turn off
          await new Promise(resolve => setTimeout(resolve, 500));
          console.log('[Calibration] Device settle delay complete');
        } catch (err) {
          console.error('[Calibration] OFF command failed:', err);
        }
      }

      setCalibrationState(prev => ({
        ...prev,
        isPumpRunning: false,
        phase: 'paused'
      }));
    } else {
      // Schedule next tick (continues for both fixed duration and continuous)
      pumpTimerRef.current = setTimeout(() => {
        runTimerTick(tickCount + 1, cycleId);
      }, 1000);
    }
  }, []);

  // Start pump function
  const startPump = useCallback(async () => {
    // Clear any existing timer
    if (pumpTimerRef.current) {
      clearTimeout(pumpTimerRef.current);
      pumpTimerRef.current = null;
    }

    // Increment cycle ID to invalidate any stale callbacks
    cycleIdRef.current += 1;
    const thisCycleId = cycleIdRef.current;

    const currentPumpId = selectedPumpIdRef.current;
    const pump = pumpDevicesRef.current.find(p => p.id === currentPumpId);
    if (!pump) {
      console.error('[Calibration] No pump found for ID:', currentPumpId);
      return;
    }

    try {
      console.log('[Calibration] Starting pump:', pump.label || pump.name, 'cycle:', thisCycleId);
      // Get correct identifier - Tuya/Govee use deviceId, TPLink uses ip
      const deviceIdentifier = (pump.brand === 'tuya' || pump.brand === 'govee')
        ? pump.deviceId
        : pump.ip;
      await apiRef.current.deviceOn(deviceIdentifier, {
        childId: pump.childId,
        brand: pump.brand
      });

      setCalibrationState(prev => ({ ...prev, isPumpRunning: true, phase: 'running' }));

      // Start the timer chain with setTimeout
      pumpTimerRef.current = setTimeout(() => {
        runTimerTick(1, thisCycleId);
      }, 1000);

    } catch (error) {
      console.error('[Calibration] Failed to start pump:', error);
      showError('Failed to start pump');
    }
  }, [runTimerTick, showError]);

  // Handle Begin/Continue button
  const handleCalibrationAction = useCallback(() => {
    const { phase, capacity } = calibrationState;

    if (phase === 'setup' || phase === 'paused' || phase === 'stopped') {
      // Check if capacity is 100% - transition to complete
      if (capacity >= 100) {
        setCalibrationState(prev => ({ ...prev, phase: 'complete' }));
      } else {
        startPump();
      }
    }
  }, [calibrationState, startPump]);

  // Handle Stop button
  const handleStopCalibration = useCallback(() => {
    stopPump(false);
  }, [stopPump]);

  // Handle Reset button
  const handleResetCalibration = useCallback(async () => {
    if (calibrationState.isPumpRunning) {
      await stopPump(false);
    }
    clearInterval(pumpTimerRef.current);
    pumpTimerRef.current = null;

    setCalibrationState(prev => ({
      ...prev,
      currentTime: 0,
      capacity: 0,
      painLevel: 0,
      phase: 'setup',
      isPumpRunning: false,
      cycleDuration: 5
    }));
  }, [calibrationState.isPumpRunning, stopPump]);

  // Handle Finish button - save calibration
  const handleFinishCalibration = useCallback(async () => {
    const pump = pumpDevices.find(p => p.id === calibrationState.selectedPumpId);
    if (!pump) return;

    try {
      // Save calibration data to device
      await api.updateDevice(pump.id, {
        calibrationTime: calibrationState.currentTime,
        calibrationCapacity: 100,
        calibrationPainAtMax: calibrationState.painLevel,
        calibratedAt: new Date().toISOString()
      });

      // Update hasCalibrated flag in settings
      const updatedControls = { ...characterControls, hasCalibrated: true };
      await api.updateSettings({ globalCharacterControls: updatedControls });
      setCharacterControls(updatedControls);

      // Close modal with animation
      setIsClosingModal(true);
      setTimeout(() => {
        setShowCalibrationModal(false);
        setIsClosingModal(false);
        // Reset calibration state for next time
        setCalibrationState({
          selectedPumpId: null,
          currentTime: 0,
          capacity: 0,
          painLevel: 0,
          phase: 'setup',
          isPumpRunning: false,
          cycleDuration: 5
        });
      }, 300);
    } catch (error) {
      console.error('Failed to save calibration:', error);
      showError('Failed to save calibration data');
    }
  }, [calibrationState, pumpDevices, api, characterControls, showError]);

  // Handle Save Manual Calibration
  const handleSaveManualCalibration = useCallback(async () => {
    const pump = pumpDevices.find(p => p.id === calibrationState.selectedPumpId);
    if (!pump) {
      showError('Please select a pump first');
      return;
    }

    const seconds = parseFloat(manualCalibrationData.secondsTo100);
    if (!seconds || seconds <= 0) {
      showError('Please enter a valid number of seconds');
      return;
    }

    try {
      await api.updateDevice(pump.id, {
        calibrationTime: seconds,
        calibrationCapacity: 100,
        calibrationPainAtMax: manualCalibrationData.painLevelAt100,
        calibratedAt: new Date().toISOString()
      });

      const updatedControls = { ...characterControls, hasCalibrated: true };
      await api.updateSettings({ globalCharacterControls: updatedControls });
      setCharacterControls(updatedControls);

      setShowManualCalibrationModal(false);
      setManualCalibrationData({ secondsTo100: '', painLevelAt100: 0 });

      // Reset calibration state
      setCalibrationState({
        selectedPumpId: null,
        currentTime: 0,
        capacity: 0,
        painLevel: 0,
        phase: 'setup',
        isPumpRunning: false,
        cycleDuration: 5
      });

      // Close calibration modal with animation
      setIsClosingModal(true);
      setTimeout(() => {
        setShowCalibrationModal(false);
        setIsClosingModal(false);
      }, 300);
    } catch (error) {
      console.error('Failed to save manual calibration:', error);
      showError('Failed to save manual calibration data');
    }
  }, [calibrationState.selectedPumpId, manualCalibrationData, pumpDevices, api, characterControls, showError]);

  // Handle Recalibrate - clears calibration data for selected pump
  const handleRecalibrate = useCallback(async () => {
    const pump = pumpDevices.find(p => p.id === calibrationState.selectedPumpId);
    if (!pump) return;

    try {
      await api.updateDevice(pump.id, {
        calibrationTime: 0,
        calibrationCapacity: 0,
        calibrationPainAtMax: 0,
        calibratedAt: null
      });

      setCalibrationState(prev => ({
        ...prev,
        currentTime: 0,
        capacity: 0,
        painLevel: 0,
        phase: 'setup'
      }));
    } catch (error) {
      console.error('Failed to recalibrate:', error);
      showError('Failed to clear calibration data');
    }
  }, [calibrationState.selectedPumpId, pumpDevices, api, showError]);

  // Close modal handler with animation
  const handleCloseCalibrationModal = useCallback(async () => {
    // Invalidate any running timer cycles
    cycleIdRef.current += 1;
    if (pumpTimerRef.current) {
      clearTimeout(pumpTimerRef.current);
      pumpTimerRef.current = null;
    }

    // Stop pump if running
    if (calibrationState.isPumpRunning) {
      await stopPump(false);
    }

    setIsClosingModal(true);
    setTimeout(() => {
      setShowCalibrationModal(false);
      setIsClosingModal(false);
    }, 300);
  }, [calibrationState.isPumpRunning, stopPump]);

  // Force pump off - emergency stop that directly sends off command
  const handleForcePumpOff = useCallback(async () => {
    console.log('[Calibration] FORCE PUMP OFF triggered');

    // Clear any running timer first
    if (pumpTimerRef.current) {
      clearInterval(pumpTimerRef.current);
      pumpTimerRef.current = null;
    }

    // Try to stop the selected pump
    const currentPumpId = selectedPumpIdRef.current;
    const pump = pumpDevices.find(p => p.id === currentPumpId);

    if (pump) {
      try {
        console.log('[Calibration] Force stopping pump:', pump.label || pump.name);
        await api.deviceOff(getDeviceIdentifier(pump), {
          childId: pump.childId,
          brand: pump.brand
        });
        console.log('[Calibration] Force stop successful');
      } catch (error) {
        console.error('[Calibration] Force stop failed:', error);
        showError('Failed to force stop pump - check device manually!');
      }
    } else {
      // No selected pump, try to stop ALL pump devices as safety measure
      console.log('[Calibration] No pump selected, stopping all pumps');
      for (const p of pumpDevices) {
        try {
          await api.deviceOff(getDeviceIdentifier(p), {
            childId: p.childId,
            brand: p.brand
          });
          console.log('[Calibration] Stopped pump:', p.label || p.name);
        } catch (error) {
          console.error('[Calibration] Failed to stop pump:', p.label || p.name, error);
        }
      }
    }

    // Update state
    setCalibrationState(prev => ({
      ...prev,
      isPumpRunning: false,
      phase: prev.phase === 'running' ? 'stopped' : prev.phase
    }));
  }, [pumpDevices, api, showError]);

  // Resume calibration popup handlers
  const handleOpenResumePopup = useCallback(() => {
    // Reset resume data when opening, pre-select current pump if any
    setResumeData({
      pumpId: calibrationState.selectedPumpId || (pumpDevices[0]?.id || null),
      time: 0,
      capacity: 0,
      painLevel: 0,
      cycleDuration: 5
    });
    setShowResumePopup(true);
  }, [calibrationState.selectedPumpId, pumpDevices]);

  const handleCloseResumePopup = useCallback(() => {
    setShowResumePopup(false);
  }, []);

  const handleApplyResumeData = useCallback(() => {
    if (!resumeData.pumpId) return;

    // Update refs for selected pump and cycle duration
    selectedPumpIdRef.current = resumeData.pumpId;
    cycleDurationRef.current = resumeData.cycleDuration;

    // Apply the resume data to calibration state and switch to 'paused' phase
    // This makes the button show "Continue" instead of "Begin"
    setCalibrationState(prev => ({
      ...prev,
      selectedPumpId: resumeData.pumpId,
      currentTime: resumeData.time,
      capacity: resumeData.capacity,
      painLevel: resumeData.painLevel,
      cycleDuration: resumeData.cycleDuration,
      phase: 'paused' // This makes the button say "Continue"
    }));
    setShowResumePopup(false);
  }, [resumeData]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (pumpTimerRef.current) {
        clearTimeout(pumpTimerRef.current);
      }
      // Invalidate any running cycles
      cycleIdRef.current += 1;
      // Safety: ensure the calibration pump is commanded OFF on unmount.
      safetyOffSelectedPump();
    };
  }, [safetyOffSelectedPump]);

  // Handle calibrate request from DeviceTab navigation (via sessionStorage)
  useEffect(() => {
    const calibrateDeviceId = sessionStorage.getItem('calibrate-device-id');
    if (calibrateDeviceId) {
      // Clear immediately to prevent re-triggering
      sessionStorage.removeItem('calibrate-device-id');
      // Find the device and load its existing calibration data
      const device = pumpDevices.find(d => d.id === calibrateDeviceId) || pumpDevices[0];
      if (device) {
        const hasCalibration = device.calibrationTime > 0;
        setCalibrationState(prev => ({
          ...prev,
          selectedPumpId: device.id,
          currentTime: device.calibrationTime || 0,
          capacity: hasCalibration ? 100 : 0, // If calibrated, start at 100% (full)
          painLevel: device.calibrationPainAtMax || 0,
          phase: hasCalibration ? 'paused' : 'setup' // Allow continuing if already calibrated
        }));
      }
      setShowCalibrationModal(true);
    }
  }, [pumpDevices]);

  // Check for capacity reaching 100%
  useEffect(() => {
    if (calibrationState.capacity >= 100 && calibrationState.phase === 'paused') {
      setCalibrationState(prev => ({ ...prev, phase: 'complete' }));
    }
  }, [calibrationState.capacity, calibrationState.phase]);

  // Collapsible section states
  // Chat Memory state
  const [chatMemory, setChatMemory] = useState({
    chatHistoryDepth: 20,
    impersonateHistoryDepth: 15,
    reminderScanDepth: 20,
    summarizationEnabled: true
  });
  const [chatMemorySummary, setChatMemorySummary] = useState('');
  const [isSavingMemory, setIsSavingMemory] = useState(false);

  // Token Switching state
  const [tokenRules, setTokenRules] = useState([]);
  const [showTokenModal, setShowTokenModal] = useState(false);
  const [editingTokenRule, setEditingTokenRule] = useState(null);
  const [tokenForm, setTokenForm] = useState({ trigger: '', replacements: '' });
  const [tokenTest, setTokenTest] = useState('');
  const [tokenTestOut, setTokenTestOut] = useState('');
  const [isSavingTokens, setIsSavingTokens] = useState(false);

  // Token Removal state
  const [tokenRemovals, setTokenRemovals] = useState([]);
  const [showRemovalModal, setShowRemovalModal] = useState(false);
  const [editingRemovalRule, setEditingRemovalRule] = useState(null);
  const [removalForm, setRemovalForm] = useState({ triggers: '', mode: 'sentence', scope: 'all', forms: false });
  const [isSavingRemovals, setIsSavingRemovals] = useState(false);

  const [expandedSections, setExpandedSections] = useState({
    controlMode: true,
    characterControls: false,
    characterGender: false,
    chatMemory: false,
    authorNote: false,
    tokenSwitching: false,
    dictionary: false,
    reminders: false,
    voice: false,
    remote: false
  });

  const toggleSection = (section) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  // Load global prompt from settings or restore draft
  useEffect(() => {
    const savedDraft = sessionStorage.getItem('global-prompt-draft');
    if (savedDraft && !draftInitialized.current) {
      setGlobalPrompt(savedDraft);
      setHasDraft(true);
      draftInitialized.current = true;
    } else if (settings?.globalPrompt !== undefined && !draftInitialized.current) {
      setGlobalPrompt(settings.globalPrompt);
      draftInitialized.current = true;
    }
  }, [settings?.globalPrompt]);

  // Auto-save global prompt draft
  useEffect(() => {
    if (!draftInitialized.current) return;
    const timeoutId = setTimeout(() => {
      sessionStorage.setItem('global-prompt-draft', globalPrompt);
    }, 300);
    return () => clearTimeout(timeoutId);
  }, [globalPrompt]);

  // Load token switching rules from settings
  useEffect(() => {
    if (settings?.tokenSwitching) {
      setTokenRules(settings.tokenSwitching);
    }
  }, [settings?.tokenSwitching]);

  // Load token removal rules from settings
  useEffect(() => {
    if (settings?.tokenRemovals) {
      setTokenRemovals(settings.tokenRemovals);
    }
  }, [settings?.tokenRemovals]);


  // Load character controls from settings
  useEffect(() => {
    if (settings?.globalCharacterControls) {
      setCharacterControls(settings.globalCharacterControls);
    }
  }, [settings?.globalCharacterControls]);

  // Load chat memory settings
  useEffect(() => {
    if (settings?.chatMemory) {
      setChatMemory(prev => ({ ...prev, ...settings.chatMemory }));
    }
  }, [settings?.chatMemory]);

  // Sync chat memory summary from session state
  useEffect(() => {
    setChatMemorySummary(sessionState.chatMemorySummary || '');
  }, [sessionState.chatMemorySummary]);

  // Listen for summary updates from backend
  useEffect(() => {
    const handleSummaryUpdate = (event) => {
      setChatMemorySummary(event.detail?.summary || '');
    };
    window.addEventListener('chat_memory_summary_updated', handleSummaryUpdate);
    return () => window.removeEventListener('chat_memory_summary_updated', handleSummaryUpdate);
  }, []);

  // Load remote settings
  useEffect(() => {
    const loadRemoteSettings = async () => {
      try {
        const data = await api.getRemoteSettings();
        setRemoteSettings(data);
      } catch (error) {
        console.error('Failed to load remote settings:', error);
      }
      setIsLoadingRemote(false);
    };
    loadRemoteSettings();
  }, [api]);

  // Remote settings handlers
  const handleToggleAllowRemote = async (enabled) => {
    try {
      const data = await api.updateRemoteSettings({ allowRemote: enabled });
      setRemoteSettings(data);
    } catch (error) {
      showError(error.message || 'Failed to update remote settings');
    }
  };

  const handleAddIp = async () => {
    const ip = newIp.trim();
    if (!ip) return;

    // IPv4 validation: 4 dot-separated octets, each 0-255
    const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
    const octets = ip.split('.');
    const validOctets = ipv4Regex.test(ip) &&
      octets.length === 4 &&
      octets.every(o => /^\d{1,3}$/.test(o) && Number(o) >= 0 && Number(o) <= 255);
    if (!validOctets) {
      showError('Invalid IPv4 address format');
      return;
    }

    try {
      const data = await api.addWhitelistedIp(ip);
      setRemoteSettings(data);
      setNewIp('');
    } catch (error) {
      showError(error.message || 'Failed to add IP');
    }
  };

  const handleRemoveIp = async (ip) => {
    try {
      const data = await api.removeWhitelistedIp(ip);
      setRemoteSettings(data);
    } catch (error) {
      showError(error.message || 'Failed to remove IP');
    }
  };

  const handleSaveGlobalPrompt = async () => {
    setIsSaving(true);
    try {
      await api.updateSettings({ globalPrompt });
      // Clear draft on successful save
      sessionStorage.removeItem('global-prompt-draft');
      setHasDraft(false);
    } catch (error) {
      console.error('Failed to save global prompt:', error);
    }
    setIsSaving(false);
  };

  // Token Switching handlers
  const saveTokenRules = async (rules) => {
    setIsSavingTokens(true);
    try {
      await api.updateSettings({ tokenSwitching: rules });
      setTokenRules(rules);
    } catch (error) {
      console.error('Failed to save token switching rules:', error);
    }
    setIsSavingTokens(false);
  };

  const handleAddTokenRule = () => {
    setEditingTokenRule(null);
    setTokenForm({ trigger: '', replacements: '', chance: 100, scope: 'all', forms: false, keepFirst: false });
    setShowTokenModal(true);
  };

  const handleEditTokenRule = (rule) => {
    setEditingTokenRule(rule.id);
    setTokenForm({ trigger: rule.trigger, replacements: rule.replacements, chance: rule.chance ?? 100, scope: rule.scope || 'all', forms: !!rule.forms, keepFirst: !!rule.keepFirst });
    setShowTokenModal(true);
  };

  const handleSaveTokenRule = () => {
    if (!tokenForm.trigger.trim() || !tokenForm.replacements.trim()) return;
    let updated;
    if (editingTokenRule) {
      updated = tokenRules.map(r => r.id === editingTokenRule
        ? { ...r, trigger: tokenForm.trigger.trim(), replacements: tokenForm.replacements.trim(), chance: tokenForm.chance ?? 100, scope: tokenForm.scope || 'all', forms: !!tokenForm.forms, keepFirst: !!tokenForm.keepFirst }
        : r
      );
    } else {
      updated = [...tokenRules, {
        id: `ts-${Date.now()}`,
        trigger: tokenForm.trigger.trim(),
        replacements: tokenForm.replacements.trim(),
        chance: tokenForm.chance ?? 100, scope: tokenForm.scope || 'all', forms: !!tokenForm.forms, keepFirst: !!tokenForm.keepFirst,
        enabled: true
      }];
    }
    saveTokenRules(updated);
    setShowTokenModal(false);
  };

  const handleDeleteTokenRule = (id) => {
    if (!window.confirm('Delete this token switching rule?')) return;
    saveTokenRules(tokenRules.filter(r => r.id !== id));
  };

  const handleToggleTokenRule = (id, enabled) => {
    saveTokenRules(tokenRules.map(r => r.id === id ? { ...r, enabled } : r));
  };

  // Token Removal handlers
  const saveRemovalRules = async (rules) => {
    setIsSavingRemovals(true);
    try {
      await api.updateSettings({ tokenRemovals: rules });
      setTokenRemovals(rules);
    } catch (error) {
      console.error('Failed to save token removal rules:', error);
    }
    setIsSavingRemovals(false);
  };

  const handleAddRemovalRule = () => {
    setEditingRemovalRule(null);
    setRemovalForm({ triggers: '', mode: 'sentence', scope: 'all', forms: false });
    setShowRemovalModal(true);
  };

  const handleEditRemovalRule = (rule) => {
    setEditingRemovalRule(rule.id);
    setRemovalForm({ triggers: rule.triggers, mode: rule.mode || 'sentence', scope: rule.scope || 'all', forms: !!rule.forms });
    setShowRemovalModal(true);
  };

  const handleSaveRemovalRule = () => {
    if (!removalForm.triggers.trim()) return;
    let updated;
    if (editingRemovalRule) {
      updated = tokenRemovals.map(r => r.id === editingRemovalRule
        ? { ...r, triggers: removalForm.triggers.trim(), mode: removalForm.mode || 'sentence', scope: removalForm.scope || 'all', forms: !!removalForm.forms }
        : r
      );
    } else {
      updated = [...tokenRemovals, {
        id: `tr-${Date.now()}`,
        triggers: removalForm.triggers.trim(), mode: removalForm.mode || 'sentence', scope: removalForm.scope || 'all', forms: !!removalForm.forms,
        enabled: true
      }];
    }
    saveRemovalRules(updated);
    setShowRemovalModal(false);
  };

  const handleDeleteRemovalRule = (id) => {
    if (!window.confirm('Delete this removal rule?')) return;
    saveRemovalRules(tokenRemovals.filter(r => r.id !== id));
  };

  const handleToggleRemovalRule = (id, enabled) => {
    saveRemovalRules(tokenRemovals.map(r => r.id === id ? { ...r, enabled } : r));
  };

  // Chat Memory handlers
  const handleChatMemoryChange = async (key, value) => {
    const updated = { ...chatMemory, [key]: value };
    setChatMemory(updated);
    try {
      await api.updateSettings({ chatMemory: updated });
    } catch (error) {
      console.error('Failed to save chat memory settings:', error);
    }
  };

  const handleSaveSummary = async () => {
    setIsSavingMemory(true);
    try {
      sendWsMessage('update_chat_memory_summary', { summary: chatMemorySummary.trim() || null });
    } catch (error) {
      console.error('Failed to save summary:', error);
    }
    setIsSavingMemory(false);
  };

  const handleClearSummary = () => {
    setChatMemorySummary('');
    sendWsMessage('update_chat_memory_summary', { summary: null });
  };

  // Character Controls handlers
  const handleCharacterControlChange = async (key, value) => {
    const updated = { ...characterControls, [key]: value };
    setCharacterControls(updated);
    try {
      await api.updateSettings({ globalCharacterControls: updated });
    } catch (error) {
      console.error('Failed to save character controls:', error);
    }
  };

  return (
    <div className="settings-tab">
      <h2 className="settings-title">Cross Character Persistence</h2>

      {/* Control Mode Section */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('controlMode')}>
          <span>Control Mode</span>
          <span className="collapse-icon">{expandedSections.controlMode ? '▼' : '▶'}</span>
        </div>
        {expandedSections.controlMode && (
        <div className="settings-section-content">
          <p className="section-description">
            Choose how device commands are executed. Interactive mode sends real commands to devices.
            Simulated mode logs actions without executing them (for testing).
          </p>
          <div className="form-group">
            <label>
              Mode
              {simulationRequired && (
                <span className="mode-locked-indicator" title={simulationReason}> (Locked)</span>
              )}
            </label>
            <select
              value={controlMode}
              onChange={(e) => setControlMode(e.target.value)}
              disabled={simulationRequired}
              title={simulationRequired ? `Locked: ${simulationReason}` : ''}
              className={simulationRequired ? 'locked' : ''}
            >
              <option value="interactive">Interactive</option>
              <option value="simulated">Simulated</option>
            </select>
          </div>
        </div>
        )}
      </div>

      {/* Global Character Controls Section */}
      {/* Global Character Controls removed: pump/device controls moved to Settings -> Pump Data -> Automatic Pumps -> Settings; "Use" Begins New Chat Session moved to the Characters page. */}

      {/* Character Gender Section */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('characterGender')}>
          <span>Character Gender</span>
          <span className="collapse-icon">{expandedSections.characterGender ? '▼' : '▶'}</span>
        </div>
        {expandedSections.characterGender && (
        <div className="settings-section-content">
          <p className="section-description">
            Play every character as one gender, whatever their card says. Applies to all cards, group members and
            zone characters from the next message on. Your cards aren't changed, and neither is your persona.
            Names, portraits and messages already in the chat stay as they are.
          </p>
          <div className="form-group">
            <label>Play characters as</label>
            <select
              value={characterControls.forceCharacterGender || ''}
              onChange={(e) => handleCharacterControlChange('forceCharacterGender', e.target.value)}
            >
              <option value="">As written on the card</option>
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="nonbinary">Non-binary</option>
            </select>
          </div>
        </div>
        )}
      </div>

      {/* Chat Memory Section */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('chatMemory')}>
          <span>Chat Memory</span>
          <span className="collapse-icon">{expandedSections.chatMemory ? '▼' : '▶'}</span>
        </div>
        {expandedSections.chatMemory && (
        <div className="settings-section-content">
          <p className="section-description">
            Controls how many recent messages are included in the LLM context window.
            Older messages are automatically summarized so the AI retains long-term memory of the conversation.
          </p>

          <div className="character-controls-grid">
            <div className="character-control-row">
              <label className="control-inline-label">History window:</label>
              <select value={chatMemory.historyMode || 'budget'} onChange={(e) => handleChatMemoryChange('historyMode', e.target.value)}>
                <option value="budget">Fill the model's window (recommended)</option>
                <option value="count">Fixed message count</option>
              </select>
              <span className="control-inline-hint">Fill: recent messages up to the Window fill; then the oldest chunk moves to memory automatically (summarized + recallable).</span>
            </div>
            {(chatMemory.historyMode || 'budget') === 'budget' && (
              <div className="character-control-row">
                <label className="control-inline-label">Window fill:</label>
                <select value={String(chatMemory.windowFill || 0.55)} onChange={(e) => handleChatMemoryChange('windowFill', Number(e.target.value))}>
                  <option value="0.4">40% — lean, fastest</option>
                  <option value="0.55">55% — recommended</option>
                  <option value="0.7">70%</option>
                  <option value="0.9">90% — as much history as fits</option>
                </select>
                <span className="control-inline-hint">How much of the model's window the prompt may use before older messages move to memory. More isn't better: the summary, Story Facts and recall carry the long-term story.</span>
              </div>
            )}
            <div className="character-control-row">
              <label className="checkbox-inline">
                <input type="checkbox" checked={chatMemory.storyFacts !== false} onChange={(e) => handleChatMemoryChange('storyFacts', e.target.checked)} />
                Keep a Story Facts list
              </label>
              <span className="control-inline-hint">Names, relationships, promises and key events, kept current in the background and sent every reply (one small extra call every 2 replies).</span>
            </div>
            <div className="character-control-row" style={(chatMemory.historyMode || 'budget') === 'budget' ? { opacity: 0.5 } : undefined}>
              <label className="control-inline-label">Chat History Depth:</label>
              <input
                type="number"
                disabled={(chatMemory.historyMode || 'budget') === 'budget'}
                value={chatMemory.chatHistoryDepth}
                onChange={(e) => handleChatMemoryChange('chatHistoryDepth', Math.max(4, parseInt(e.target.value) || 20))}
                min={4}
                max={100}
                style={{ width: '80px' }}
              />
              <span className="control-inline-hint">messages in main chat context</span>
            </div>
            <div className="character-control-row">
              <label className="control-inline-label">Impersonate History Depth:</label>
              <input
                type="number"
                value={chatMemory.impersonateHistoryDepth}
                onChange={(e) => handleChatMemoryChange('impersonateHistoryDepth', Math.max(4, parseInt(e.target.value) || 15))}
                min={4}
                max={100}
                style={{ width: '80px' }}
              />
              <span className="control-inline-hint">messages for impersonate/guided context</span>
            </div>
            <div className="character-control-row">
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={chatMemory.summarizationEnabled}
                  onChange={(e) => handleChatMemoryChange('summarizationEnabled', e.target.checked)}
                />
                <span>Auto-Summarize</span>
              </label>
              <span className="control-inline-hint">summarize overflow messages so the AI remembers earlier events</span>
            </div>
          </div>

          {/* Editable Summary */}
          <div className="form-group" style={{ marginTop: 'var(--spacing-md)' }}>
            <label style={{ fontWeight: 'bold', marginBottom: 'var(--spacing-xs)', display: 'block' }}>
              Rolling Summary
              {chatMemorySummary ? '' : ' (none yet)'}
            </label>
            <textarea
              className="global-prompt-textarea"
              value={chatMemorySummary}
              onChange={(e) => setChatMemorySummary(e.target.value)}
              placeholder="Auto-generated summary of earlier conversation will appear here. You can also edit it manually."
              rows={4}
            />
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginTop: 'var(--spacing-sm)' }}>
              <button
                className="btn btn-primary"
                onClick={handleSaveSummary}
                disabled={isSavingMemory}
              >
                {isSavingMemory ? 'Saving...' : 'Save Summary'}
              </button>
              <button
                className="btn btn-secondary"
                onClick={handleClearSummary}
                disabled={!chatMemorySummary}
              >
                Clear
              </button>
            </div>
          </div>
        </div>
        )}
      </div>

      {/* Global Prompt / Author Note Section */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('authorNote')}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)' }}>
            <span>Default Author's Note (seeds new cards)</span>
            {hasDraft && (
              <span className="draft-indicator" title="Unsaved changes restored from previous session">
                Draft
              </span>
            )}
          </div>
          <span className="collapse-icon">{expandedSections.authorNote ? '▼' : '▶'}</span>
        </div>
        {expandedSections.authorNote && (
        <div className="settings-section-content">
          <p className="section-description">
            This is the default Author's Note used to seed each new character card. Per-card Author's Notes now live on
            the card itself and override this default. This text is still used as a fallback for cards without their own
            note, and is injected into the AI prompt at a high priority position for persistent instructions, writing
            style guidance, or scenario rules.
          </p>

          <div className="form-group">
            <textarea
              className="global-prompt-textarea"
              value={globalPrompt}
              onChange={(e) => setGlobalPrompt(e.target.value)}
              placeholder="Enter global system instructions here...&#10;&#10;Example:&#10;- Always write in third person&#10;- Include sensory descriptions&#10;- Keep responses under 500 words"
              rows={8}
            />
          </div>

          <button
            className="btn btn-primary"
            onClick={handleSaveGlobalPrompt}
            disabled={isSaving}
          >
            {isSaving ? 'Saving...' : 'Save Global Prompt'}
          </button>
        </div>
        )}
      </div>

      {/* Token Switching Section */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('tokenSwitching')}>
          <span>Token Switching</span>
          <span className="collapse-icon">{expandedSections.tokenSwitching ? '▼' : '▶'}</span>
        </div>
        {expandedSections.tokenSwitching && (
        <div className="settings-section-content">

          {/* Replace subsection */}
          <h4 style={{ margin: '0 0 0.25rem 0' }}>Replace</h4>
          <p className="section-description">
            Swap overused words/phrases with random alternatives. Triggers and replacements are both comma-separated.
          </p>

          <div className="reminders-list">
            {tokenRules.length === 0 ? (
              <p className="empty-message">No replacement rules yet.</p>
            ) : (
              tokenRules.map(rule => (
                <div key={rule.id} className={`reminder-item ${rule.enabled === false ? 'disabled' : ''}`}>
                  <label className="toggle-switch">
                    <input
                      type="checkbox"
                      checked={rule.enabled !== false}
                      onChange={(e) => handleToggleTokenRule(rule.id, e.target.checked)}
                    />
                    <span className="toggle-slider"></span>
                  </label>
                  <span className="reminder-name" style={{ flex: 1 }}>
                    <strong>{rule.trigger}</strong> → {rule.replacements}
                    <span className="section-hint" style={{ marginLeft: 6 }}>{[rule.chance != null && Number(rule.chance) < 100 ? `${rule.chance}%` : '', rule.scope && rule.scope !== 'all' ? rule.scope : '', rule.forms ? '+forms' : '', rule.keepFirst ? 'keep 1st' : ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  <div className="reminder-actions">
                    <button className="btn btn-sm btn-secondary" onClick={() => handleEditTokenRule(rule)}>Edit</button>
                    <button className="btn btn-sm btn-danger" onClick={() => handleDeleteTokenRule(rule.id)}>Del</button>
                  </div>
                </div>
              ))
            )}
          </div>
          <button
            className="btn btn-primary"
            onClick={handleAddTokenRule}
            disabled={isSavingTokens}
            style={{ marginTop: '0.5rem' }}
          >
            + Add New
          </button>

          {/* Remove subsection */}
          <h4 style={{ margin: '1.25rem 0 0.25rem 0' }}>Remove</h4>
          <p className="section-description">
            Strip entire sentences containing these words or phrases. The sentence from punctuation to punctuation
            is removed. Colons are treated as sentence boundaries.
          </p>

          <div className="reminders-list">
            {tokenRemovals.length === 0 ? (
              <p className="empty-message">No removal rules yet.</p>
            ) : (
              tokenRemovals.map(rule => (
                <div key={rule.id} className={`reminder-item ${rule.enabled === false ? 'disabled' : ''}`}>
                  <label className="toggle-switch">
                    <input
                      type="checkbox"
                      checked={rule.enabled !== false}
                      onChange={(e) => handleToggleRemovalRule(rule.id, e.target.checked)}
                    />
                    <span className="toggle-slider"></span>
                  </label>
                  <span className="reminder-name" style={{ flex: 1 }}>
                    {rule.triggers}
                    <span className="section-hint" style={{ marginLeft: 6 }}>{[rule.mode === 'phrase' ? 'phrase only' : 'whole sentence', rule.scope && rule.scope !== 'all' ? rule.scope : '', rule.forms ? '+forms' : ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  <div className="reminder-actions">
                    <button className="btn btn-sm btn-secondary" onClick={() => handleEditRemovalRule(rule)}>Edit</button>
                    <button className="btn btn-sm btn-danger" onClick={() => handleDeleteRemovalRule(rule.id)}>Del</button>
                  </div>
                </div>
              ))
            )}
          </div>
          <button
            className="btn btn-primary"
            onClick={handleAddRemovalRule}
            disabled={isSavingRemovals}
            style={{ marginTop: '0.5rem' }}
          >
            + Add New
          </button>

          <h4 style={{ margin: '1.25rem 0 0.25rem 0' }}>Test</h4>
          <p className="section-description">Paste a reply to see what your rules (global + the active card's) do to it.</p>
          <textarea rows={3} value={tokenTest} onChange={(e) => setTokenTest(e.target.value)} style={{ width: '100%' }} placeholder='*Her belly swells.* "You look so full," she says. A shiver runs down her spine. [pump on]' />
          <button className="btn btn-secondary btn-sm" style={{ marginTop: 4 }} onClick={() => apiFetch(`${API_BASE}/api/token-rules/test`, { method: 'POST', body: JSON.stringify({ text: tokenTest }) }).then(d => setTokenTestOut(d?.text ?? '')).catch(() => setTokenTestOut('(test failed)'))}>Run</button>
          {tokenTestOut && <div className="token-test-out">{tokenTestOut}</div>}
          <p className="section-hint">Cards can add their own rules in the character editor → Directions tab.</p>

        </div>
        )}
      </div>

      {/* Token Replace Modal */}
      {showTokenModal && (
        <div className="modal-overlay" onClick={() => setShowTokenModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-header settings-modal-header">
              <h3>{editingTokenRule ? 'Edit Replace Rule' : 'New Replace Rule'}</h3>
            </div>
            <div className="modal-body" style={{ display: 'flex', gap: '12px', padding: '20px' }}>
              <div style={{ flex: '0 0 35%' }}>
                <label style={{ display: 'block', marginBottom: '4px', fontWeight: 'bold', fontSize: '0.85rem' }}>Trigger(s)</label>
                <input
                  type="text"
                  value={tokenForm.trigger}
                  onChange={(e) => setTokenForm(prev => ({ ...prev, trigger: e.target.value }))}
                  placeholder="e.g. delve, delved, delving"
                  style={{ width: '100%' }}
                  autoFocus
                />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', marginBottom: '4px', fontWeight: 'bold', fontSize: '0.85rem' }}>Replacements (comma-separated)</label>
                <input
                  type="text"
                  value={tokenForm.replacements}
                  onChange={(e) => setTokenForm(prev => ({ ...prev, replacements: e.target.value }))}
                  placeholder="e.g. explore, dig into, examine"
                  style={{ width: '100%' }}
                />
              </div>
            </div>
            <div className="token-opts">
              <label>Chance <input type="number" min="0" max="100" value={tokenForm.chance ?? 100} onChange={(e) => setTokenForm(prev => ({ ...prev, chance: e.target.value === '' ? 100 : Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0)) }))} style={{ width: 60 }} />%</label>
              <label>In <select value={tokenForm.scope || 'all'} onChange={(e) => setTokenForm(prev => ({ ...prev, scope: e.target.value }))}>
                <option value="all">everything</option><option value="narration">narration only</option><option value="dialogue">dialogue only</option>
              </select></label>
              <label className="inline-check" title="Also match plurals / past / -ing (belly → bellies, gasp → gasped)"><input type="checkbox" checked={!!tokenForm.forms} onChange={(e) => setTokenForm(prev => ({ ...prev, forms: e.target.checked }))} /> word forms</label>
              <label className="inline-check" title="Leave the first use in each reply alone — only repeats get swapped"><input type="checkbox" checked={!!tokenForm.keepFirst} onChange={(e) => setTokenForm(prev => ({ ...prev, keepFirst: e.target.checked }))} /> keep first use</label>
            </div>
            <p className="section-hint" style={{ padding: '0 20px' }}>Replacements rotate so the same one isn't used twice in a row. [Tags] like [pump on] are never changed.</p>
            <div className="modal-footer" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => setShowTokenModal(false)}>Cancel</button>
              <button
                className="btn btn-primary"
                onClick={handleSaveTokenRule}
                disabled={!tokenForm.trigger.trim() || !tokenForm.replacements.trim()}
              >
                {editingTokenRule ? 'Update' : 'Add'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Token Removal Modal */}
      {showRemovalModal && (
        <div className="modal-overlay" onClick={() => setShowRemovalModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '450px' }}>
            <div className="modal-header settings-modal-header">
              <h3>{editingRemovalRule ? 'Edit Removal Rule' : 'New Removal Rule'}</h3>
            </div>
            <div className="modal-body" style={{ padding: '20px' }}>
              <label style={{ display: 'block', marginBottom: '4px', fontWeight: 'bold', fontSize: '0.85rem' }}>Words/Phrases to Remove (comma-separated)</label>
              <input
                type="text"
                value={removalForm.triggers}
                onChange={(e) => setRemovalForm(prev => ({ ...prev, triggers: e.target.value }))}
                placeholder="e.g. sent shivers down, couldn't help but"
                style={{ width: '100%' }}
                autoFocus
              />
              <div className="token-opts" style={{ padding: '10px 0 0' }}>
                <label>Remove <select value={removalForm.mode || 'sentence'} onChange={(e) => setRemovalForm(prev => ({ ...prev, mode: e.target.value }))}>
                  <option value="sentence">the whole sentence</option><option value="phrase">just the word / phrase</option>
                </select></label>
                {removalForm.mode === 'phrase' && (
                  <label>In <select value={removalForm.scope || 'all'} onChange={(e) => setRemovalForm(prev => ({ ...prev, scope: e.target.value }))}>
                    <option value="all">everything</option><option value="narration">narration only</option><option value="dialogue">dialogue only</option>
                  </select></label>
                )}
                <label className="inline-check"><input type="checkbox" checked={!!removalForm.forms} onChange={(e) => setRemovalForm(prev => ({ ...prev, forms: e.target.checked }))} /> word forms</label>
              </div>
              <p className="section-hint" style={{ marginTop: '8px' }}>
                {removalForm.mode === 'phrase' ? 'Just the word/phrase is deleted from the AI\'s response.' : 'Any sentence containing these words/phrases is stripped from the AI\'s response.'} [Tags] like [pump on] are always kept.
              </p>
            </div>
            <div className="modal-footer" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => setShowRemovalModal(false)}>Cancel</button>
              <button
                className="btn btn-primary"
                onClick={handleSaveRemovalRule}
                disabled={!removalForm.triggers.trim()}
              >
                {editingRemovalRule ? 'Update' : 'Add'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Voice / TTS (F2): local Piper synthesis */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('voice')}>
          <span>Voice (TTS)</span>
          <span className="collapse-icon">{expandedSections.voice ? '▼' : '▶'}</span>
        </div>
        {expandedSections.voice && (
          <div className="settings-section-content">
            <p className="section-description">
              Local text-to-speech via <strong>Piper</strong>. Install Piper, download voice models (.onnx),
              point the fields at them, and character replies get a 🔊 button in chat (plus optional auto-speak).
            </p>
            <div className="remote-toggle-row">
              <label className="toggle-switch">
                <input type="checkbox" checked={ttsCfg.enabled === true}
                  onChange={(e) => saveTts({ ...ttsCfg, enabled: e.target.checked })} />
                <span className="toggle-slider"></span>
              </label>
              <span className="toggle-label">Enable voice</span>
            </div>
            <div className="form-group" style={{ marginTop: 8 }}>
              <label>Piper binary path</label>
              <input type="text" value={ttsCfg.piperPath || ''} placeholder="/usr/local/bin/piper or C:\piper\piper.exe"
                onChange={(e) => setTtsCfg(c => ({ ...c, piperPath: e.target.value }))}
                onBlur={() => saveTts(ttsCfg)} />
            </div>
            <div className="form-group">
              <label>Voices folder (contains .onnx models)</label>
              <input type="text" value={ttsCfg.voicesDir || ''} placeholder="/home/you/piper-voices"
                onChange={(e) => setTtsCfg(c => ({ ...c, voicesDir: e.target.value }))}
                onBlur={() => saveTts(ttsCfg)} />
            </div>
            <div className="form-group">
              <label>Default voice</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <select value={ttsCfg.defaultVoice || ''} onChange={(e) => saveTts({ ...ttsCfg, defaultVoice: e.target.value })} style={{ flex: 1 }}>
                  <option value="">— pick a voice —</option>
                  {ttsVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
                <button className="btn btn-sm btn-secondary" onClick={refreshTtsVoices}>Rescan</button>
                <button className="btn btn-sm btn-secondary" onClick={testTtsVoice} disabled={!ttsCfg.defaultVoice}>Test</button>
              </div>
              {ttsMsg && <p className="section-hint">{ttsMsg}</p>}
            </div>
            <div className="remote-toggle-row">
              <label className="toggle-switch">
                <input type="checkbox" checked={ttsCfg.autoSpeak === true}
                  onChange={(e) => saveTts({ ...ttsCfg, autoSpeak: e.target.checked })} />
                <span className="toggle-slider"></span>
              </label>
              <span className="toggle-label">Auto-speak new character replies</span>
            </div>
          </div>
        )}
      </div>

      {/* Remote Connections Section — restore of the IP whitelist UI dropped in the Settings reorg */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('remote')}>
          <span>Remote Connections</span>
          <span className="collapse-icon">{expandedSections.remote ? '▼' : '▶'}</span>
        </div>
        {expandedSections.remote && (
        <div className="settings-section-content">
          <p className="section-description">
            Control access to this SwellDreams instance from other devices on your network or via Tailscale.
            {!remoteSettings.isLocalRequest && (
              <strong className="remote-warning"> You are viewing from a remote device - settings cannot be modified.</strong>
            )}
          </p>

          {isLoadingRemote ? (
            <p>Loading remote settings...</p>
          ) : (
            <>
              <div className="remote-toggle-row">
                <label className={`toggle-switch ${!remoteSettings.isLocalRequest ? 'disabled' : ''}`}>
                  <input
                    type="checkbox"
                    checked={remoteSettings.allowRemote}
                    onChange={(e) => handleToggleAllowRemote(e.target.checked)}
                    disabled={!remoteSettings.isLocalRequest}
                  />
                  <span className="toggle-slider"></span>
                </label>
                <span className="toggle-label">Allow Remote Connections</span>
              </div>

              {remoteSettings.allowRemote && remoteSettings.isLocalRequest && (
                <div className="remote-toggle-row" style={{ marginTop: 8 }}>
                  <label className="toggle-switch">
                    <input
                      type="checkbox"
                      checked={remoteSettings.requireToken === true}
                      onChange={async (e) => {
                        try {
                          const data = await api.updateRemoteSettings({ requireToken: e.target.checked });
                          setRemoteSettings(prev => ({ ...prev, ...data }));
                        } catch (err) { console.error('Failed to toggle token requirement:', err); }
                      }}
                    />
                    <span className="toggle-slider"></span>
                  </label>
                  <span className="toggle-label">Require access token (extra — whitelisted IPs alone are enough by default)</span>
                </div>
              )}

              {remoteSettings.allowRemote && remoteSettings.requireToken === true && remoteSettings.isLocalRequest && remoteSettings.authToken && (
                <div className="form-group" style={{ marginTop: 8 }}>
                  <label>Remote access token</label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input type="text" readOnly value={remoteSettings.authToken} style={{ flex: 1, fontFamily: 'monospace' }}
                      onFocus={(e) => e.target.select()} />
                    <button className="btn btn-sm btn-secondary"
                      onClick={() => navigator.clipboard?.writeText(remoteSettings.authToken).catch(() => {})}>Copy</button>
                  </div>
                  <p className="section-hint">
                    Remote devices are prompted for this token on first connect. Only visible from the host machine.
                  </p>
                </div>
              )}

              {remoteSettings.allowRemote && (
                <div className="ip-whitelist-section">
                  <h4>IP Whitelist</h4>
                  <p className="section-hint">
                    Only whitelisted IPs can access this instance remotely. Add your Tailscale or local network IPs.
                  </p>

                  {remoteSettings.isLocalRequest && (
                    <div className="add-ip-form">
                      <input
                        type="text"
                        value={newIp}
                        onChange={(e) => setNewIp(e.target.value)}
                        placeholder="e.g., 100.64.0.1"
                        onKeyDown={(e) => e.key === 'Enter' && handleAddIp()}
                      />
                      <button className="btn btn-primary" onClick={handleAddIp}>
                        Add IP
                      </button>
                    </div>
                  )}

                  <div className="ip-whitelist">
                    {remoteSettings.whitelistedIps.length === 0 ? (
                      <p className="empty-message">No IPs whitelisted. Remote access is effectively disabled.</p>
                    ) : (
                      remoteSettings.whitelistedIps.map((ip) => (
                        <div key={ip} className="ip-item">
                          <span className="ip-address">{ip}</span>
                          {remoteSettings.isLocalRequest && (
                            <button
                              className="btn btn-sm btn-danger"
                              onClick={() => handleRemoveIp(ip)}
                              title="Remove IP"
                            >
                              Del
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        )}
      </div>

      {/* Data — moved here from the former Data tab */}
      <div className="settings-section-collapsible">
        <div className="settings-section-header" onClick={() => toggleSection('data')}>
          <span>Data</span>
          <span className="collapse-icon">{expandedSections.data ? '▼' : '▶'}</span>
        </div>
        {expandedSections.data && (
        <div className="settings-section-content">
          <DataTab />
        </div>
        )}
      </div>

      {/* Calibration Modal - slides from top */}
      {showCalibrationModal && (
        <div className="calibration-modal-overlay" onClick={handleCloseCalibrationModal}>
          <div className={`calibration-modal ${isClosingModal ? 'slide-up' : 'slide-down'}`} onClick={e => e.stopPropagation()}>
            <div className="calibration-modal-header">
              <h2>Pressure Limits - Calibrate Capacity for Automatic Inflation Staging</h2>
              <button className="modal-close" onClick={handleCloseCalibrationModal}>&times;</button>
            </div>
            <div className="calibration-modal-body">
              {/* Julie Portrait and Dynamic Message */}
              <div className="calibration-intro">
                <div className="calibration-portrait-frame">
                  <span className="calibration-portrait-name">Julie</span>
                  {julieCharacter?.avatar ? (
                    <img
                      src={julieCharacter.avatar}
                      alt="Julie"
                      className="calibration-portrait"
                    />
                  ) : (
                    <div className="calibration-portrait calibration-portrait-placeholder">
                      <span>?</span>
                    </div>
                  )}
                </div>
                <div className="calibration-intro-text">
                  <p>
                    <strong>{getJulieMessage()}</strong>
                  </p>
                  {calibrationState.phase === 'setup' && pumpDevices.length > 0 && (
                    <button
                      className="btn btn-secondary btn-resume-calibration"
                      onClick={handleOpenResumePopup}
                    >
                      Resume Calibration
                    </button>
                  )}
                </div>
              </div>

              <hr className="calibration-divider" />

              {calibrationState.phase === 'setup' && (
                <p className="calibration-note">
                  Calibration is done on a per-pump basis. Each pump may have different pressure
                  characteristics that affect how quickly you reach capacity.
                </p>
              )}

              {/* No Pumps Warning */}
              {pumpDevices.length === 0 ? (
                <div className="calibration-no-pumps">
                  <p className="no-pumps-warning">
                    No pump devices configured. You need at least one pump to calibrate capacity limits.
                  </p>
                  <button
                    className="btn btn-primary"
                    onClick={handleConfigureDevices}
                  >
                    Configure Devices
                  </button>
                </div>
              ) : (
                <>
                  {/* Pump Selection Row with Status and Time */}
                  <div className="calibration-pump-row">
                    <label>Select Pump:</label>
                    <select
                      value={calibrationState.selectedPumpId || ''}
                      onChange={(e) => handlePumpSelect(e.target.value)}
                      className="calibration-pump-dropdown"
                      disabled={calibrationState.phase !== 'setup'}
                    >
                      <option value="">-- Choose a pump --</option>
                      {pumpDevices.map(pump => (
                        <option key={pump.id} value={pump.id}>
                          {pump.label || pump.name}{pump.name && pump.label && pump.name !== pump.label ? ` (${pump.name})` : ''} {pump.isPrimaryPump ? '★' : ''}
                        </option>
                      ))}
                    </select>
                    {calibrationState.selectedPumpId && (
                      <>
                        <span className={`calibration-pump-status ${
                          pumpDevices.find(p => p.id === calibrationState.selectedPumpId)?.calibrationTime
                            ? 'calibrated' : 'uncalibrated'
                        }`}>
                          Status: {
                            pumpDevices.find(p => p.id === calibrationState.selectedPumpId)?.calibrationTime
                              ? 'Calibrated'
                              : 'Uncalibrated'
                          }
                        </span>
                        <span className="calibration-time">
                          Time: {calibrationState.currentTime} secs
                        </span>
                      </>
                    )}
                  </div>

                  {/* Cycle Duration Row */}
                  <div className="calibration-pump-row">
                    <label>Cycle Duration:</label>
                    <select
                      value={calibrationState.cycleDuration}
                      onChange={(e) => {
                        const val = e.target.value === 'continuous' ? 'continuous' : parseInt(e.target.value);
                        setCalibrationState(prev => ({ ...prev, cycleDuration: val }));
                      }}
                      className="calibration-cycle-dropdown"
                      disabled={calibrationState.phase !== 'setup'}
                    >
                      <option value={5}>5 seconds</option>
                      <option value={10}>10 seconds</option>
                      <option value={15}>15 seconds</option>
                      <option value={20}>20 seconds</option>
                      <option value={25}>25 seconds</option>
                      <option value={30}>30 seconds</option>
                      <option value="continuous">Continuous</option>
                    </select>
                    {calibrationState.cycleDuration === 'continuous' && calibrationState.phase !== 'setup' && (
                      <span className="calibration-continuous-hint">
                        Press Pause to stop the pump
                      </span>
                    )}
                  </div>

                  {/* Calibration Sliders */}
                  <div className="calibration-sliders">
                    <div className="calibration-slider-group">
                      <div className="calibration-slider-label">
                        <span>Capacity:</span>
                        <span className="calibration-slider-value">{calibrationState.capacity}%</span>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="5"
                        value={calibrationState.capacity}
                        onChange={(e) => setCalibrationState(prev => ({
                          ...prev,
                          capacity: parseInt(e.target.value)
                        }))}
                        className="calibration-slider"
                        disabled={!calibrationState.selectedPumpId || calibrationState.phase === 'running'}
                      />
                    </div>

                    {/* Pain Level calibration slider removed — player pain UI retired (#32). */}
                  </div>

                  {/* Action Buttons */}
                  <div className="calibration-actions">
                    {calibrationState.phase === 'complete' ? (
                      <button
                        className="btn btn-success btn-calibration-finish"
                        onClick={handleFinishCalibration}
                      >
                        Finish!
                      </button>
                    ) : calibrationState.phase === 'running' ? (
                      <button
                        className={`btn ${calibrationState.cycleDuration === 'continuous' ? 'btn-warning' : 'btn-danger'} btn-calibration-stop`}
                        onClick={handleStopCalibration}
                      >
                        {calibrationState.cycleDuration === 'continuous' ? 'Pause' : 'Stop'}
                      </button>
                    ) : (
                      <button
                        className="btn btn-primary btn-calibration-action"
                        onClick={handleCalibrationAction}
                        disabled={!calibrationState.selectedPumpId}
                      >
                        {calibrationState.phase === 'setup' ? 'Begin' : (calibrationState.cycleDuration === 'continuous' ? 'Resume' : 'Continue')}
                      </button>
                    )}
                    {calibrationState.selectedPumpId && (calibrationState.phase === 'setup' || calibrationState.phase === 'paused') && (
                      <button
                        className="btn btn-secondary btn-calibration-manual"
                        onClick={() => {
                          const pump = pumpDevices.find(p => p.id === calibrationState.selectedPumpId);
                          setManualCalibrationData({
                            secondsTo100: pump?.calibrationTime || '',
                            painLevelAt100: pump?.calibrationPainAtMax || 0
                          });
                          setShowManualCalibrationModal(true);
                        }}
                      >
                        Manual
                      </button>
                    )}
                    {calibrationState.selectedPumpId && (() => {
                      const pump = pumpDevices.find(p => p.id === calibrationState.selectedPumpId);
                      return pump && pump.calibrationTime > 0;
                    })() && (
                      <button
                        className="btn btn-warning btn-calibration-recalibrate"
                        onClick={handleRecalibrate}
                        disabled={calibrationState.phase === 'running'}
                      >
                        Recalibrate
                      </button>
                    )}
                    <button
                      className="btn btn-secondary btn-calibration-reset"
                      onClick={handleResetCalibration}
                      disabled={calibrationState.phase === 'running'}
                    >
                      Reset
                    </button>
                    <button
                      className="btn btn-warning btn-force-pump-off"
                      onClick={handleForcePumpOff}
                      title="Emergency stop - sends OFF command directly to pump"
                    >
                      Force Pump Off
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Manual Calibration Modal */}
      {showManualCalibrationModal && (
        <div className="resume-popup-overlay" onClick={() => setShowManualCalibrationModal(false)}>
          <div className="resume-popup" onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
            <h3>Manual Calibration</h3>

            <div className="resume-field">
              <label>Seconds to 100%:</label>
              <input
                type="number"
                min="1"
                max="9999"
                value={manualCalibrationData.secondsTo100}
                onChange={(e) => setManualCalibrationData(prev => ({ ...prev, secondsTo100: e.target.value }))}
                className="resume-pump-dropdown"
                placeholder="e.g. 120"
              />
            </div>

            {/* Manual "Pain Level at 100%" input removed — player pain UI retired (#32). */}

            <div className="resume-popup-actions">
              <button className="btn btn-secondary" onClick={() => {
                setShowManualCalibrationModal(false);
                setManualCalibrationData({ secondsTo100: '', painLevelAt100: 0 });
              }}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={handleSaveManualCalibration}
                disabled={!manualCalibrationData.secondsTo100 || parseFloat(manualCalibrationData.secondsTo100) <= 0}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Resume Calibration Popup */}
      {showResumePopup && (
        <div className="resume-popup-overlay" onClick={handleCloseResumePopup}>
          <div className="resume-popup" onClick={e => e.stopPropagation()}>
            <h3>Enter Previous Session Data</h3>

            <div className="resume-field">
              <label>Select Pump:</label>
              <select
                value={resumeData.pumpId || ''}
                onChange={(e) => setResumeData(prev => ({ ...prev, pumpId: e.target.value }))}
                className="resume-pump-dropdown"
              >
                <option value="">-- Choose a pump --</option>
                {pumpDevices.map(pump => (
                  <option key={pump.id} value={pump.id}>
                    {pump.label || pump.name}{pump.name && pump.label && pump.name !== pump.label ? ` (${pump.name})` : ''} {pump.isPrimaryPump ? '★' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="resume-field">
              <label>Cycle Duration:</label>
              <select
                value={resumeData.cycleDuration}
                onChange={(e) => {
                  const val = e.target.value === 'continuous' ? 'continuous' : parseInt(e.target.value);
                  setResumeData(prev => ({ ...prev, cycleDuration: val }));
                }}
                className="resume-pump-dropdown"
              >
                <option value={5}>5 seconds</option>
                <option value={10}>10 seconds</option>
                <option value={15}>15 seconds</option>
                <option value={20}>20 seconds</option>
                <option value={25}>25 seconds</option>
                <option value={30}>30 seconds</option>
                <option value="continuous">Continuous</option>
              </select>
            </div>

            <div className="resume-field">
              <label>Time (seconds):</label>
              <div className="resume-time-control">
                <button
                  className="btn btn-secondary btn-time-adjust"
                  onClick={() => setResumeData(prev => ({ ...prev, time: Math.max(0, prev.time - 5) }))}
                  disabled={resumeData.time <= 0}
                >
                  -5
                </button>
                <span className="resume-time-value">{resumeData.time}</span>
                <button
                  className="btn btn-secondary btn-time-adjust"
                  onClick={() => setResumeData(prev => ({ ...prev, time: prev.time + 5 }))}
                >
                  +5
                </button>
              </div>
            </div>

            <div className="resume-field">
              <div className="resume-slider-label">
                <span>Capacity:</span>
                <span>{resumeData.capacity}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                value={resumeData.capacity}
                onChange={(e) => setResumeData(prev => ({ ...prev, capacity: parseInt(e.target.value) }))}
                className="calibration-slider"
              />
            </div>

            {/* Resume Pain Level slider removed — player pain UI retired (#32). */}

            <div className="resume-popup-actions">
              <button className="btn btn-secondary" onClick={handleCloseResumePopup}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={handleApplyResumeData}
                disabled={!resumeData.pumpId}
              >
                Okay
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default GlobalTab;
