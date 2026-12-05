import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { useError } from '../context/ErrorContext';
import { toastPresetByKey } from '../toastPresets';
import { API_BASE, CONFIG, isInstructor } from '../config';
import ConstantReminderModal from '../components/modals/ConstantReminderModal';
import ChoiceBar from '../components/chat/ChoiceBar';
import PumpSetupPanel from '../components/chat/PumpSetupPanel';
import MemoryPanel from '../components/chat/MemoryPanel';
import PromptInspector from '../components/chat/PromptInspector';
import ChatMiniGame from '../components/minigames/ChatMiniGame';
import { substituteVariables } from '../utils/variableSubstitution';
import { formatMessageContent } from '../utils/messageFormatter';
import { parseMediaVariables } from '../utils/mediaVariables';
import { getPortraitForCapacity, getPortraitTransition } from '../utils/stagedPortraits';
import PortraitDisplay from '../components/chat/PortraitDisplay';
import StatusBadges from '../components/StatusBadges';
import { AutoPumpRows } from '../components/AutoPumpHeader';
import MemberCapacityGauge from '../components/chat/MemberCapacityGauge';
import { maxVolumeFor, ccText } from '../utils/volume';
import { EMOTIONS } from '../constants/stateValues';
import MediaBubble from '../components/chat/MediaBubble';
import SilentAudioPlayer from '../components/chat/SilentAudioPlayer';
import './Chat.css';

// Pump Status Item Component - separated to use hooks properly
function PumpStatusItem({ deviceIp, status }) {
  const [timeRemaining, setTimeRemaining] = useState(0);

  // Keep the latest status in a ref so the interval reads fresh values each
  // tick without being torn down/recreated whenever the status object changes.
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    if (status.type !== 'cycle' && status.type !== 'duration') {
      return;
    }
    const interval = setInterval(() => {
      const s = statusRef.current;
      if (s.type === 'cycle') {
        if (s.endTime) {
          const remaining = Math.max(0, (s.endTime - Date.now()) / 1000);
          setTimeRemaining(remaining);
        } else {
          setTimeRemaining(0); // Between cycles, show 0
        }
      } else if (s.type === 'duration') {
        if (s.endTime) {
          // Timer-based: count down
          const remaining = Math.max(0, (s.endTime - Date.now()) / 1000);
          setTimeRemaining(remaining);
        } else if (s.startTime) {
          // Forever: count up
          const elapsed = (Date.now() - s.startTime) / 1000;
          setTimeRemaining(elapsed);
        }
      }
    }, 100);
    return () => clearInterval(interval);
    // Only re-create when the status TYPE changes (cycle <-> duration <-> other),
    // not on every status object identity change.
  }, [status.type]);

  return (
    <div className="pump-status-item">
      {status.type === 'pulse' ? (
        <span className="pump-status-label">
          PULSE {status.currentPulse}/{status.totalPulses}
        </span>
      ) : status.type === 'cycle' ? (
        <>
          <span className="pump-status-label">
            Cycle {status.currentCycle}{status.totalCycles > 0 ? `/${status.totalCycles}` : ''}
          </span>
          <span className="pump-status-time">{timeRemaining.toFixed(1)}s</span>
        </>
      ) : (
        <>
          <span className="pump-status-label">Pumping</span>
          <span className="pump-status-time">{timeRemaining.toFixed(1)}s</span>
        </>
      )}
    </div>
  );
}

function Chat() {
  const { messages, sendChatMessage, sendWsMessage, characters, setCharacters, personas, settings, setSettings, sessionState, setSessionState, api, treeChooseMultiData, confirmTreeChooseMulti, selectMemberData, respondSelectMember, treePlayerInputData, respondTreePlayerInput, treeMiniGameData, respondTreeMiniGame, reportTreeMiniGameMiss, checkpointChoiceData, respondCheckpointChoice, toggleMemberMute, setPumpReady, advanceNext, devices, infiniteCycles, controlMode, setOnChatPage, sessionLoading, connectionProfiles, pumpStatus } = useApp();
  const { showError, showInfo, showWarning, showSuccess, showToast } = useError();
  const [inputValue, setInputValue] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [showPumpSetup, setShowPumpSetup] = useState(false);
  const [showMemory, setShowMemory] = useState(false);
  useEffect(() => {
    api.getReleaseButton?.().then(d => setSessionState(prev => ({ ...prev, releaseButton: d?.button || null }))).catch(() => {});
  }, []); // eslint-disable-line
  const [inspectMsg, setInspectMsg] = useState(null); // 🔍 Prompt Inspector target
  // Current pick in the tree Select Member popup (defaults to the first eligible member).
  // Tree Player Input popup row values (seeded from each row's default when the form arrives).
  const [treeInputVals, setTreeInputVals] = useState([]);
  useEffect(() => { setTreeInputVals((treePlayerInputData?.rows || []).map(r => r.def ?? '')); }, [treePlayerInputData]);
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [showReminderModal, setShowReminderModal] = useState(false);
  const [editingReminder, setEditingReminder] = useState(null);
  const [messageHistory, setMessageHistory] = useState([]);
  // Member picker for Guided Response / Send as Character in group Individual-Responses mode.
  // null when closed; { action: 'guided' | 'sendAs' } when open (pick a member to act as).
  const [memberPicker, setMemberPicker] = useState(null);
  // @-mention autocomplete: { query, matches:[members], tokenStart, hi } while typing '@name'.
  const [mentionMenu, setMentionMenu] = useState(null);
  // One-off: forces the NEXT auto-reply to come from this member id (set via @-mention), then reverts.
  const [forcedMember, setForcedMember] = useState(null);
  // Tracks the last server-provided history we loaded, so the save effect
  // doesn't echo unchanged server history back to the backend.
  const lastLoadedHistoryRef = useRef(null);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [currentDraft, setCurrentDraft] = useState('');
  const [rightColumnTab, setRightColumnTab] = useState('events');
  const [stopping, setStopping] = useState(false);
  // Actions panel starts open — the buttons are the point of the column; Devices stays
  // collapsed (the two panels are mutually exclusive, toggling one closes the other).
  const [actionsExpanded, setActionsExpanded] = useState(true);
  const [devicesExpanded, setDevicesExpanded] = useState(false);
  const [actionPage, setActionPage] = useState(0);
  const ACTIONS_PER_PAGE = 8;

  // Chat font size (persisted to localStorage)
  const [chatFontSize, setChatFontSize] = useState(() => {
    const saved = localStorage.getItem('swelldreams_chat_font_size');
    return saved ? parseInt(saved, 10) : 16; // Default 16px
  });

  // Clear menu state
  const [showClearMenu, setShowClearMenu] = useState(false);

  // Story Progression suggestions
  const [storyProgressionSuggestions, setStoryProgressionSuggestions] = useState([]);
  const [storyProgressionVisible, setStoryProgressionVisible] = useState(false);
  const [storyProgressionGenerating, setStoryProgressionGenerating] = useState(false);

  // Clear story progression on session reset (messages cleared or loading new session)
  useEffect(() => {
    if (sessionLoading || messages.length === 0) {
      setStoryProgressionSuggestions([]);
      setStoryProgressionVisible(false);
      setStoryProgressionGenerating(false);
    }
  }, [sessionLoading, messages.length]);

  // Persona button menu pagination
  const [personaActionPage, setPersonaActionPage] = useState(0);
  const PERSONA_ACTIONS_PER_PAGE = 6; // 2 columns x 3 rows

  // Chat input textarea height (persisted to localStorage)
  // Minimum textarea height = the action-stack's natural height (robothead row + send-as row) so the
  // drag-to-resize can't shrink the textbox shorter than the button column beside it.
  const MIN_INPUT_HEIGHT = 96;
  const [inputHeight, setInputHeight] = useState(() => {
    const saved = localStorage.getItem('swelldreams_input_height');
    return Math.max(MIN_INPUT_HEIGHT, saved ? parseInt(saved, 10) : 96);
  });
  const dragRef = useRef(null);

  // Mobile drawer state
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [showMobileSessionModal, setShowMobileSessionModal] = useState(false);

  // Portrait visibility state (persisted to localStorage)
  const [personaHidden, setPersonaHidden] = useState(() => {
    return localStorage.getItem('swelldreams_persona_hidden') === 'true';
  });
  const [characterHidden, setCharacterHidden] = useState(() => {
    return localStorage.getItem('swelldreams_character_hidden') === 'true';
  });
  const closeDrawers = () => { setLeftDrawerOpen(false); setRightDrawerOpen(false); };
  const mobileMenuRef = useRef(null);
  const navigate = useNavigate();

  // Character capacity slider

  // Challenge result display (for inline challenges)

  // Quick text state
  const [quickTexts, setQuickTexts] = useState([]);
  const [showQuickMenu, setShowQuickMenu] = useState(false);
  const [showQuickAddModal, setShowQuickAddModal] = useState(false);
  const [showQuickManageModal, setShowQuickManageModal] = useState(false);
  const [newQuickText, setNewQuickText] = useState('');
  const [editingQuickText, setEditingQuickText] = useState(null);
  const quickMenuRef = useRef(null);

  // Control panel state
  const [polledDeviceStates, setPolledDeviceStates] = useState({}); // { deviceKey: { state, relayState, lastUpdate } }
  const recentActionsRef = useRef({}); // { deviceKey: timestamp } - skip polling for recently actioned devices
  const pollingInProgressRef = useRef(false); // Guard against concurrent polling
  const devicesRef = useRef([]); // Stable reference to devices for polling

  // Helper to get unique device key (ip for TPLink singles, ip:childId for outlets, deviceId for Govee/Tuya)
  const getDeviceKey = (device) => {
    if (device.childId) {
      return `${device.ip}:${device.childId}`;
    }
    // Use deviceId for Govee/Tuya, ip for TPLink
    return device.deviceId || device.ip;
  };

  // Mark device as recently actioned (skip polling for 10 seconds)
  const markRecentAction = (deviceKey) => {
    recentActionsRef.current[deviceKey] = Date.now();
  };

  // Emergency stop alert state
  const [emergencyStopAlert, setEmergencyStopAlert] = useState(null);


  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const chatInputRef = useRef(null); // Reference to chat input textarea
  const randomPopThresholdRef = useRef(null); // Stores random pop threshold for session
  const historicalMessageIds = useRef(null); // Track messages that existed on mount (don't autoplay their media)

  // On first render, capture existing message IDs as "historical" - their media won't autoplay
  useEffect(() => {
    if (historicalMessageIds.current === null && messages.length > 0) {
      historicalMessageIds.current = new Set(messages.map(m => m.id));
    } else if (historicalMessageIds.current === null) {
      historicalMessageIds.current = new Set();
    }
  }, [messages]);

  // Check if LLM is configured
  const isLlmConfigured = () => {
    const llm = settings?.llm;
    if (!llm) return false;
    // Configured = a URL backend, OpenRouter with a key, or AI Horde (which works
    // anonymously, so no key is required).
    return llm.llmUrl
      || (llm.endpointStandard === 'openrouter' && llm.openRouterApiKey)
      || llm.endpointStandard === 'aihorde';
  };

  const activeCharacter = characters.find(c => c.id === settings?.activeCharacterId);
  const activePersona = personas.find(p => p.id === settings?.activePersonaId);
  // Player cc: a session override (Scene & pump setup / Scene State trigger) wins over the persona's.
  // The player's 100% is one fixed volume (Settings → Global, default 8000cc) so cc matches the pump calibration.
  const playerMaxCc = parseInt(settings?.globalCharacterControls?.playerVolumeAt100, 10) || 8000;

  // Calculate effective pop threshold based on auto-pop settings
  const effectivePopThreshold = useMemo(() => {
    const globalControls = settings?.globalCharacterControls || {};

    // If over-inflation is disabled, POP at 100%
    if (!globalControls.allowOverInflation) {
      return 100;
    }

    // If auto-pop roleplay is disabled, use default (101 = never pop unless > 100)
    if (!globalControls.enableAutoPopRoleplay) {
      return 101;
    }

    // Fixed mode - use configured percentage
    if (globalControls.autoPopMode === 'fixed') {
      return globalControls.autoPopFixedPercent || 110;
    }

    // Random mode - generate once per session
    if (globalControls.autoPopMode === 'random') {
      if (randomPopThresholdRef.current === null) {
        const min = globalControls.autoPopRandomMin || 100;
        const max = globalControls.autoPopRandomMax || 150;
        randomPopThresholdRef.current = Math.floor(Math.random() * (max - min + 1)) + min;
      }
      return randomPopThresholdRef.current;
    }

    return 101; // Default fallback
  }, [settings?.globalCharacterControls]);

  // Track previous capacity values for transition detection
  const prevPersonaCapRef = useRef(0);
  const prevCharCapRef = useRef(0);

  // Memoized persona portrait based on capacity - changes automatically with staged portraits
  const personaPortrait = useMemo(() => {
    return getPortraitForCapacity(activePersona, sessionState.capacity || 0, effectivePopThreshold);
  }, [activePersona, sessionState.capacity, effectivePopThreshold]);

  // Rich persona portrait data (for PortraitDisplay with video/transition support)
  const personaPortraitData = useMemo(() => {
    const data = getPortraitTransition(activePersona, prevPersonaCapRef.current, sessionState.capacity || 0, effectivePopThreshold);
    prevPersonaCapRef.current = sessionState.capacity || 0;
    return data;
  }, [activePersona, sessionState.capacity, effectivePopThreshold]);

  // Memoized character portrait based on character capacity - changes with staged portraits
  const characterPortrait = useMemo(() => {
    if (!activeCharacter?.isPumpable && !activeCharacter?.charStagedPortraits && !activeCharacter?.charPortraitMedia) {
      return activeCharacter?.avatar || null;
    }
    const charAsPortraitSource = {
      avatar: activeCharacter?.avatar,
      stagedPortraits: activeCharacter?.charStagedPortraits,
      charPortraitMedia: activeCharacter?.charPortraitMedia,
      charPortraitCrop: activeCharacter?.charPortraitCrop
    };
    return getPortraitForCapacity(charAsPortraitSource, sessionState.characterCapacity || 0, activeCharacter?.charBurstPercent || 100);
  }, [activeCharacter, sessionState.characterCapacity]);

  // Rich character portrait data (for PortraitDisplay with video/transition support)
  const characterPortraitData = useMemo(() => {
    const charAsPortraitSource = {
      avatar: activeCharacter?.avatar,
      stagedPortraits: activeCharacter?.charStagedPortraits,
      charPortraitMedia: activeCharacter?.charPortraitMedia,
      charPortraitCrop: activeCharacter?.charPortraitCrop
    };
    const data = getPortraitTransition(charAsPortraitSource, prevCharCapRef.current, sessionState.characterCapacity || 0, activeCharacter?.charBurstPercent || 100);
    prevCharCapRef.current = sessionState.characterCapacity || 0;
    return data;
  }, [activeCharacter, sessionState.characterCapacity]);

  // Group portrait member-cycling: which member's picture/name is shown on the character card.
  const groupMembers = useMemo(
    () => (activeCharacter?.multiChar?.enabled ? (activeCharacter.multiChar.characters || []).filter(m => m && m.name) : []),
    [activeCharacter]
  );
  const isGroupCard = groupMembers.length > 1;
  const [displayMemberIndex, setDisplayMemberIndex] = useState(0);
  useEffect(() => { setDisplayMemberIndex(0); }, [activeCharacter?.id]);
  useEffect(() => { if (displayMemberIndex >= groupMembers.length) setDisplayMemberIndex(0); }, [groupMembers.length, displayMemberIndex]);
  const cycleDisplayMember = useCallback((dir) => {
    if (groupMembers.length < 2) return;
    setDisplayMemberIndex(i => (i + dir + groupMembers.length) % groupMembers.length);
  }, [groupMembers.length]);
  const selectedMember = isGroupCard ? groupMembers[displayMemberIndex] : null;

  // Primary-pump running state for the balloon toggle — keyed to the PRIMARY pump specifically, not
  // "any device in pumpStatus" (a second device like a light would otherwise confuse it). pumpStatus
  // is keyed the same way deviceService reports device_on: cloud brands by deviceId, local by ip.
  // Prefer the device explicitly flagged isPrimaryPump===true. With multiple deviceType==='PUMP'
  // devices, a bare find(d => deviceType==='PUMP' || isPrimaryPump) returns the FIRST pump — which
  // may be a secondary/offline one (e.g. .169) instead of the real primary (.174). Fall back to the
  // first pump only if none is flagged.
  const primaryPumpDev = (devices || []).find(d => d.isPrimaryPump === true)
    || (devices || []).find(d => d.deviceType === 'PUMP');
  const primaryPumpKey = primaryPumpDev
    ? (['govee', 'tuya', 'wyze'].includes(String(primaryPumpDev.brand || '').toLowerCase())
        ? primaryPumpDev.deviceId
        : primaryPumpDev.ip)
    : null;
  const primaryPumpStatus = primaryPumpKey ? (pumpStatus || {})[primaryPumpKey] : null;
  const primaryPumpRunning = !!primaryPumpStatus;

  // Reset action page when character changes
  useEffect(() => {
    setActionPage(0);
  }, [activeCharacter?.id]);

  // Reset persona action page when persona changes
  useEffect(() => {
    setPersonaActionPage(0);
  }, [activePersona?.id]);

  // Panel blocking - all interactive elements are now inline, no blocking needed
  const isPanelBlocking = false;

  // Flow in progress - disable action buttons and guided buttons while flow is executing

  // Portrait visibility toggles (persist to localStorage)
  const togglePersonaHidden = () => {
    setPersonaHidden(prev => {
      const newValue = !prev;
      localStorage.setItem('swelldreams_persona_hidden', String(newValue));
      return newValue;
    });
  };

  const toggleCharacterHidden = () => {
    setCharacterHidden(prev => {
      const newValue = !prev;
      localStorage.setItem('swelldreams_character_hidden', String(newValue));
      return newValue;
    });
  };

  // Chat font size handlers
  const increaseFontSize = () => {
    setChatFontSize(prev => {
      const newSize = Math.min(prev + 2, 32); // Max 32px
      localStorage.setItem('swelldreams_chat_font_size', String(newSize));
      return newSize;
    });
  };

  const decreaseFontSize = () => {
    setChatFontSize(prev => {
      const newSize = Math.max(prev - 2, 10); // Min 10px
      localStorage.setItem('swelldreams_chat_font_size', String(newSize));
      return newSize;
    });
  };

  // Variable substitution context
  const subContext = useMemo(() => ({
    playerName: activePersona?.displayName,
    characterName: activeCharacter?.name,
    sessionState
  }), [activePersona?.displayName, activeCharacter?.name, sessionState]);

  // Wrapper for challenge result to show inline result before clearing

  // Helper to get active welcome message
  // Notify context that we're on the Chat page (for flow pause/resume)
  useEffect(() => {
    setOnChatPage(true);
    return () => {
      setOnChatPage(false);
    };
  }, [setOnChatPage]);

  // Load message input history from session state
  useEffect(() => {
    if (sessionState.messageInputHistory) {
      // Record what the server gave us so the save effect can detect
      // that this value originated from the server (and skip re-saving it).
      lastLoadedHistoryRef.current = sessionState.messageInputHistory;
      setMessageHistory(sessionState.messageInputHistory);
    }
  }, [sessionState.messageInputHistory]);

  // Load quick texts from localStorage
  useEffect(() => {
    const saved = localStorage.getItem('quickTexts');
    if (saved) {
      try {
        setQuickTexts(JSON.parse(saved));
      } catch (e) {
        console.error('Failed to load quick texts:', e);
      }
    }
  }, []);

  // Save quick texts to localStorage
  useEffect(() => {
    localStorage.setItem('quickTexts', JSON.stringify(quickTexts));
  }, [quickTexts]);

  // Listen for automatic emergency stop alerts
  useEffect(() => {
    const handleEmergencyStopAlert = (event) => {
      const { reason, timestamp } = event.detail;
      setEmergencyStopAlert({ reason, timestamp });
      // Auto-dismiss after 30 seconds
      setTimeout(() => setEmergencyStopAlert(null), 30000);
    };

    window.addEventListener('emergency_stop_alert', handleEmergencyStopAlert);
    return () => window.removeEventListener('emergency_stop_alert', handleEmergencyStopAlert);
  }, []);

  // Listen for LLM errors and display as toast
  useEffect(() => {
    const handleLlmError = (event) => {
      const { message, error } = event.detail;
      const errorMsg = error ? `${message}: ${error}` : message;
      showError(errorMsg, 8000);
    };

    window.addEventListener('llm_error', handleLlmError);
    return () => window.removeEventListener('llm_error', handleLlmError);
  }, [showError]);

  // Listen for chat validation errors
  useEffect(() => {
    const handleChatValidationError = (event) => {
      const { message, reason } = event.detail;
      showError(message || 'Message validation failed', 6000);
      if (reason) {
        console.log('[Chat] Validation error reason:', reason);
      }
    };

    window.addEventListener('chat_validation_error', handleChatValidationError);
    return () => window.removeEventListener('chat_validation_error', handleChatValidationError);
  }, [showError]);

  // Listen for AI device control events. Pump on/off is deliberately SILENT — the old debug
  // toasts spammed every inflation beat; authors who want an on-screen note use the Toast action.
  // (Char mock-pump state changes are silent for the same reason — no listener at all.)
  useEffect(() => {
    const handleAiDeviceControl = (event) => {
      const { deviceName, label, device, action } = event.detail;
      if (device === 'pump') return;
      const name = deviceName || label || device || 'device';
      const actionText = action === 'on' ? 'turned ON' : 'turned OFF';
      showSuccess(`AI ${actionText} ${name}`, 3000);
    };

    window.addEventListener('ai_device_control', handleAiDeviceControl);
    return () => window.removeEventListener('ai_device_control', handleAiDeviceControl);
  }, [showSuccess]);

  // 📈 Session timeline (F4): capacity sparkline + engine-event feed, polled while open.
  const [showTimeline, setShowTimeline] = useState(false);
  const [tlEvents, setTlEvents] = useState([]);
  useEffect(() => {
    if (!showTimeline) return;
    let alive = true;
    const load = () => fetch(`${API_BASE}/api/timeline`).then(r => r.json()).then(d => { if (alive) setTlEvents(d?.events || []); }).catch(() => {});
    load();
    const iv = setInterval(load, 5000);
    return () => { alive = false; clearInterval(iv); };
  }, [showTimeline]);

  // 🔊 Voice (F2): local Piper TTS — per-bubble speak buttons + optional auto-speak of new
  // character replies. Fully inert unless enabled in Settings → Global → Voice.
  const [ttsInfo, setTtsInfo] = useState(null);
  useEffect(() => { api.getTtsVoices?.().then(setTtsInfo).catch(() => {}); }, [api]);
  const ttsAudioRef = useRef(null);
  const ttsQueueRef = useRef([]);
  const playNextTts = useCallback(() => {
    const next = ttsQueueRef.current.shift();
    if (!next) { ttsAudioRef.current = null; return; }
    const a = new Audio(next);
    ttsAudioRef.current = a;
    a.onended = () => playNextTts();
    a.onerror = () => playNextTts();
    a.play().catch(() => playNextTts());
  }, []);
  const speakMessage = useCallback(async (msg) => {
    try {
      const r = await api.ttsSpeak(msg.content, null, { memberId: msg.memberId, characterId: msg.characterId });
      ttsQueueRef.current.push(`${API_BASE}${r.url}`);
      if (!ttsAudioRef.current) playNextTts();
    } catch (e) { showError?.(e.message || 'TTS failed'); }
  }, [api, playNextTts, showError]);
  const lastSpokenRef = useRef(null);
  useEffect(() => {
    if (!ttsInfo?.enabled || !ttsInfo?.autoSpeak) return;
    const tail = [...messages].reverse().find(m => m.sender === 'character' && !m.streaming && m.content);
    if (!tail) return;
    if (lastSpokenRef.current === null) { lastSpokenRef.current = tail.id; return; } // never speak loaded history
    if (tail.id !== lastSpokenRef.current) { lastSpokenRef.current = tail.id; speakMessage(tail); }
  }, [messages, ttsInfo, speakMessage]);

  // 🔧 Engine debug panel (audit D3): live view of armed suspensions, running trees, session
  // overrides, gates, and CharVars — the "why did my tree stop" panel. Subscribes only while open.
  const [showEngineDbg, setShowEngineDbg] = useState(false);
  const [engineDbg, setEngineDbg] = useState(null);
  useEffect(() => {
    if (!showEngineDbg) return;
    const h = (e) => setEngineDbg(e.detail);
    window.addEventListener('engine_debug', h);
    sendWsMessage('engine_debug_subscribe', { on: true });
    return () => {
      window.removeEventListener('engine_debug', h);
      sendWsMessage('engine_debug_subscribe', { on: false });
    };
  }, [showEngineDbg, sendWsMessage]);

  // Author-fired Toast action (trigger trees/sequences): text + color preset from the backend.
  useEffect(() => {
    const handleTriggerToast = (event) => {
      const { text, preset } = event.detail || {};
      if (!text) return;
      const colors = toastPresetByKey(preset);
      // Longer notes stay up longer: ~3.5s base + reading time, capped at 12s.
      const duration = Math.min(12000, 3500 + text.length * 30);
      showToast(text, 'info', duration, { colors, noIcon: true });
    };
    window.addEventListener('trigger_toast', handleTriggerToast);
    return () => window.removeEventListener('trigger_toast', handleTriggerToast);
  }, [showToast]);



  // Check device reachability on startup
  useEffect(() => {
    const checkDevices = async () => {
      try {
        const result = await api.checkDeviceReachability();

        if (result.unreachableDevices && result.unreachableDevices.length > 0) {
          // Only warn if simulation mode was forced (primary pump unreachable)
          if (result.simulationRequired) {
            showWarning('No pump devices responding - restricted to simulation mode', 8000);
          }
          // Non-primary unreachable devices fail silently (logged to console only)
          console.log('[Chat] Unreachable devices:', result.unreachableDevices.map(d => d.name).join(', '));
        }
      } catch (error) {
        console.error('[Chat] Device reachability check failed:', error);
      }
    };

    // Run check after a delay to allow devices time to come online
    const timer = setTimeout(checkDevices, 15000);
    return () => clearTimeout(timer);
  }, [api, showWarning, showInfo]);

  // Close quick menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (quickMenuRef.current && !quickMenuRef.current.contains(e.target)) {
        setShowQuickMenu(false);
      }
    };
    if (showQuickMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showQuickMenu]);

  // Close mobile menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target)) {
        setShowMobileMenu(false);
      }
    };
    if (showMobileMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showMobileMenu]);

  // Send message history updates to backend
  useEffect(() => {
    if (messageHistory.length > 0) {
      // Don't echo back history we just loaded from the server unchanged.
      if (messageHistory === lastLoadedHistoryRef.current) {
        return;
      }
      sendWsMessage('update_message_history', { history: messageHistory.slice(-100) }); // cap — the buffer is autosaved and rides in every init frame
    }
  }, [messageHistory, sendWsMessage]);

  // Track if user is near bottom of chat (for smart auto-scroll)
  const isNearBottomRef = useRef(true);
  const lastMessageCountRef = useRef(0);

  // Check if scrolled near bottom (within 150px)
  const checkIfNearBottom = () => {
    const container = messagesContainerRef.current;
    if (!container) return true;
    const threshold = 150;
    return container.scrollHeight - container.scrollTop - container.clientHeight < threshold;
  };

  // Scroll to bottom helper
  const scrollToBottom = (smooth = true) => {
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTo({
        top: container.scrollHeight,
        behavior: smooth ? 'smooth' : 'auto'
      });
    }
  };

  // Track scroll position to know if user scrolled away
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      isNearBottomRef.current = checkIfNearBottom();
    };

    container.addEventListener('scroll', handleScroll);
    return () => container.removeEventListener('scroll', handleScroll);
  }, []);

  // Auto-scroll on new messages (only if near bottom or new message arrived)
  useEffect(() => {
    if (messages.length > 0 && !sessionLoading && !isPanelBlocking) {
      const isNewMessage = messages.length > lastMessageCountRef.current;
      lastMessageCountRef.current = messages.length;

      // Always scroll for new messages, but during streaming only if near bottom
      if (isNewMessage || (sessionState.isGenerating && isNearBottomRef.current)) {
        requestAnimationFrame(() => {
          scrollToBottom();
        });
      }
    }
  }, [messages, sessionState.isGenerating, sessionLoading, isPanelBlocking]);

  // Initial load scroll - multiple attempts to handle media loading
  const initialScrollDone = useRef(false);
  useEffect(() => {
    if (!sessionLoading && messages.length > 0 && !initialScrollDone.current) {
      initialScrollDone.current = true;
      // Immediate scroll
      scrollToBottom(false);
      // Delayed scrolls to catch media that loads after render
      setTimeout(() => scrollToBottom(false), 100);
      setTimeout(() => scrollToBottom(false), 300);
      setTimeout(() => scrollToBottom(false), 600);
    }
  }, [sessionLoading, messages.length]);

  // Scroll to bottom when modals appear (input, choice, challenge, etc.)
  useEffect(() => {
    if (treeChooseMultiData || selectMemberData || treePlayerInputData || treeMiniGameData || checkpointChoiceData) {
      scrollToBottom();
      // Delayed scroll to ensure modal is rendered
      setTimeout(() => scrollToBottom(), 100);
    }
  }, [treeChooseMultiData, selectMemberData, treePlayerInputData, treeMiniGameData, checkpointChoiceData]);

  // Handler for when media loads - scroll if near bottom
  const handleMediaLoad = () => {
    if (isNearBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom());
    }
  };

  // Keyboard shortcuts for capacity control
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Don't trigger if user is typing in an input/textarea
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      // Disable capacity shortcuts when auto-capacity is enabled
      if (settings?.globalCharacterControls?.useAutoCapacity) return;

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        const increment = e.shiftKey ? 5 : 1;
        const newCapacity = Math.min(100, (sessionState.capacity || 0) + increment);
        sendWsMessage('update_capacity', { capacity: newCapacity });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const decrement = e.shiftKey ? 5 : 1;
        const newCapacity = Math.max(0, (sessionState.capacity || 0) - decrement);
        sendWsMessage('update_capacity', { capacity: newCapacity });
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [sessionState.capacity, sendWsMessage, settings?.globalCharacterControls?.useAutoCapacity]);

  // Keep devices ref updated (separate from polling interval)
  useEffect(() => {
    devicesRef.current = devices || [];
  }, [devices]);

  // Periodic device state polling - uses ref to avoid re-triggering on devices changes
  useEffect(() => {
    const pollDeviceStates = async () => {
      const currentDevices = devicesRef.current;
      if (!currentDevices || currentDevices.length === 0) return;

      // Prevent concurrent polling
      if (pollingInProgressRef.current) {
        return;
      }
      pollingInProgressRef.current = true;

      try {
        const now = Date.now();
        const RECENT_ACTION_COOLDOWN = 10000; // 10 seconds

        const statePromises = currentDevices.map(async (device) => {
          const deviceKey = device.childId
            ? `${device.ip}:${device.childId}`
            : (device.deviceId || device.ip);

          // Skip polling for devices with recent manual actions
          const lastAction = recentActionsRef.current[deviceKey];
          if (lastAction && (now - lastAction) < RECENT_ACTION_COOLDOWN) {
            // Return existing state instead of polling
            return null;
          }

          // Per-fetch timeout so a single hung request can't stall the whole poll
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 5000);
          try {
            // Use deviceId for Govee/Tuya, ip for TPLink
            const deviceIdentifier = device.deviceId || device.ip;
            // Build URL with optional childId for power strip outlets and brand for Govee/Tuya
            let url = `${API_BASE}/api/devices/${encodeURIComponent(deviceIdentifier)}/state`;
            const params = new URLSearchParams();
            if (device.childId) {
              params.append('childId', device.childId);
            }
            if (device.brand && device.brand !== 'tplink') {
              params.append('brand', device.brand);
              if (device.sku) params.append('sku', device.sku);
            }
            if (params.toString()) {
              url += `?${params.toString()}`;
            }
            const response = await fetch(url, { signal: controller.signal });
            const result = await response.json();
            return {
              key: deviceKey,
              state: result.error ? 'unknown' : result.state,
              relayState: result.relay_state,
              lastUpdate: Date.now()
            };
          } catch (error) {
            console.error(`[Polling] Failed to get state for ${device.deviceId || device.ip}:`, error);
            return {
              key: deviceKey,
              state: 'unknown',
              lastUpdate: Date.now()
            };
          } finally {
            clearTimeout(timeoutId);
          }
        });

        // Use allSettled so one rejected fetch can never stall the rest
        const settled = await Promise.allSettled(statePromises);
        const states = settled.map(r => (r.status === 'fulfilled' ? r.value : null));
        const resultsTime = Date.now();
        setPolledDeviceStates(prev => {
          const newStates = { ...prev };
          states.forEach(s => {
            // Skip null entries (devices with recent actions keep their current state)
            if (s) {
              // Double-check: also skip if a manual action happened WHILE this poll was in flight
              const lastAction = recentActionsRef.current[s.key];
              if (lastAction && (resultsTime - lastAction) < RECENT_ACTION_COOLDOWN) {
                // A manual action happened after this poll started - keep optimistic state
                return;
              }
              newStates[s.key] = s;
            }
          });
          return newStates;
        });
      } finally {
        pollingInProgressRef.current = false;
      }
    };

    // Initial poll after a short delay to let devices load
    const initialTimeout = setTimeout(pollDeviceStates, 500);

    // Set up interval using config constant
    const pollInterval = setInterval(pollDeviceStates, CONFIG.POLL_INTERVAL_MS);

    return () => {
      clearTimeout(initialTimeout);
      clearInterval(pollInterval);
    };
  }, []); // Empty dependency - polling runs once and uses refs

  // Sync local isGenerating with sessionState.isGenerating
  useEffect(() => {
    if (!sessionState.isGenerating && isGenerating) {
      setIsGenerating(false);
    }
  }, [sessionState.isGenerating, isGenerating]);

  // Listen for impersonate results
  useEffect(() => {
    const handleImpersonateResult = (event) => {
      const { text } = event.detail;
      if (text) {
        // Clear first, then set new value
        setInputValue('');
        setTimeout(() => {
          setInputValue(text);
          setIsGenerating(false);
          // Focus textarea and set cursor to end
          if (chatInputRef.current) {
            chatInputRef.current.focus();
            chatInputRef.current.setSelectionRange(text.length, text.length);
          }
        }, 0);
      }
    };

    window.addEventListener('impersonate_result', handleImpersonateResult);
    return () => window.removeEventListener('impersonate_result', handleImpersonateResult);
  }, []);

  // Listen for story progression events
  useEffect(() => {
    const handleGenerating = () => {
      setStoryProgressionGenerating(true);
      setStoryProgressionVisible(true);
    };

    const handleGeneratingDone = () => {
      setStoryProgressionGenerating(false);
    };

    const handleSuggestions = (event) => {
      const { suggestions } = event.detail;
      setStoryProgressionGenerating(false);
      if (suggestions && suggestions.length > 0) {
        setStoryProgressionSuggestions(suggestions);
        setStoryProgressionVisible(true);
      }
    };

    window.addEventListener('story_progression_generating', handleGenerating);
    window.addEventListener('story_progression_generating_done', handleGeneratingDone);
    window.addEventListener('story_progression_suggestions', handleSuggestions);
    return () => {
      window.removeEventListener('story_progression_generating', handleGenerating);
      window.removeEventListener('story_progression_generating_done', handleGeneratingDone);
      window.removeEventListener('story_progression_suggestions', handleSuggestions);
    };
  }, []);

  // Select a story progression suggestion
  const selectSuggestion = useCallback((suggestion) => {
    setInputValue('');
    setTimeout(() => {
      setInputValue(suggestion.text);
      setStoryProgressionVisible(false);
      setStoryProgressionSuggestions([]);
      if (chatInputRef.current) {
        chatInputRef.current.focus();
        chatInputRef.current.setSelectionRange(suggestion.text.length, suggestion.text.length);
      }
    }, 0);
  }, []);

  // Drag-to-resize input textarea
  const handleInputDragStart = useCallback((e) => {
    e.preventDefault();
    const startY = e.clientY || e.touches?.[0]?.clientY;
    const startHeight = inputHeight;
    dragRef.current = true;

    const onMove = (moveEvent) => {
      if (!dragRef.current) return;
      const currentY = moveEvent.clientY || moveEvent.touches?.[0]?.clientY;
      const delta = startY - currentY; // dragging up = bigger
      // Floor = the action-stack's natural height (robothead row + send-as row, ~44px buttons + gap);
      // dragging shorter than that just leaves the textarea stranded above a taller button column.
      const newHeight = Math.min(400, Math.max(MIN_INPUT_HEIGHT, startHeight + delta));
      setInputHeight(newHeight);
    };

    const onEnd = () => {
      dragRef.current = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onEnd);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      setInputHeight(h => {
        localStorage.setItem('swelldreams_input_height', h);
        return h;
      });
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onEnd);
    document.addEventListener('touchmove', onMove);
    document.addEventListener('touchend', onEnd);
  }, [inputHeight]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!inputValue.trim() || isGenerating) return;

    // Check if LLM is configured when auto-reply is on (live session state, not the card flag)
    if (sessionState.autoReply && !isLlmConfigured()) {
      showError('LLM not configured. Go to Settings → Model to set up your connection.', 8000);
      return;
    }

    const messageText = inputValue.trim();

    // Typing your own reply while a Player Choice is waiting = a custom answer: the scripted choice
    // is dismissed (backend aborts that choice's script, like ✕) and the message goes out normally.
    // Instructor pre-req choices are required and stay up (the backend ignores this for them).
    if (checkpointChoiceData) sendWsMessage('choice_custom_answer', {});

    // Dismiss story progression panel on send
    setStoryProgressionVisible(false);
    setStoryProgressionSuggestions([]);

    setIsGenerating(true);
    sendChatMessage(messageText, undefined, forcedMember); // @-mention forces the next reply to one member
    setForcedMember(null); // one-off — revert to normal group/round-robin after this turn
    setMentionMenu(null);

    // Add to history
    setMessageHistory(prev => [...prev, messageText]);
    setHistoryIndex(-1);
    setCurrentDraft('');
    setInputValue('');

    setTimeout(() => setIsGenerating(false), 100);
  };

  const handleSendAsCharacter = async (memberId = null) => {
    if (!inputValue.trim() || isGenerating) return;

    const messageText = inputValue.trim();

    setIsGenerating(true);
    // memberId (string) targets a specific group member's named bubble; otherwise the card/group speaks.
    sendWsMessage('ai_message', { content: messageText, suppressLlm: true, memberId: typeof memberId === 'string' ? memberId : null });

    // Add to history
    setMessageHistory(prev => [...prev, messageText]);
    setHistoryIndex(-1);
    setCurrentDraft('');
    setInputValue('');

    setTimeout(() => setIsGenerating(false), 100);
  };

  // Group Individual-Responses mode: Guided Response / Send as Character open a member picker.
  const isIndividualGroup = !!activeCharacter?.multiChar?.enabled
    && activeCharacter.multiChar.responseMode === 'individual'
    && (activeCharacter.multiChar.characters || []).length > 0;
  // Guided Response opens the member picker on EVERY group card (Group, Individual or Alternate) —
  // isGroupCard is declared above (portrait member-cycling).
  const runMemberPick = (memberId) => {
    const action = memberPicker?.action;
    setMemberPicker(null);
    if (action === 'guided') handleGuidedGenerate('guided', memberId);
    else if (action === 'sendAs') handleSendAsCharacter(memberId);
  };

  // @-mention: members available to mention (group cards only).
  const mentionMembers = activeCharacter?.multiChar?.enabled ? (activeCharacter.multiChar.characters || []).filter(m => m && m.name) : [];
  // Detect a trailing '@token' before the caret and open/refresh the autocomplete menu.
  const detectMention = (value, caret) => {
    if (!mentionMembers.length) { setMentionMenu(null); return; }
    const before = value.slice(0, caret ?? value.length);
    const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!m) { setMentionMenu(null); return; }
    const query = (m[1] || '').toLowerCase();
    const tokenStart = before.length - m[1].length - 1; // index of the '@'
    const matches = mentionMembers.filter(mm => mm.name.toLowerCase().includes(query));
    if (!matches.length) { setMentionMenu(null); return; }
    setMentionMenu({ query, matches, tokenStart, hi: 0 });
  };
  // Insert the picked member: strip the '@token' from the textbox and arm the one-off forced member.
  const pickMention = (member) => {
    if (!mentionMenu || !member) { setMentionMenu(null); return; }
    const caret = chatInputRef.current?.selectionStart ?? inputValue.length;
    const next = (inputValue.slice(0, mentionMenu.tokenStart) + inputValue.slice(caret)).replace(/[ \t]{2,}/g, ' ');
    setInputValue(next);
    setForcedMember(member.id);
    setMentionMenu(null);
    setTimeout(() => { const el = chatInputRef.current; if (el) { el.focus(); const p = Math.min(mentionMenu.tokenStart, next.length); el.setSelectionRange(p, p); } }, 0);
  };

  const handleInputKeyDown = (e) => {
    // @-mention menu keyboard nav takes priority (before Enter/history).
    if (mentionMenu) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionMenu(mm => mm && ({ ...mm, hi: (mm.hi + 1) % mm.matches.length })); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMentionMenu(mm => mm && ({ ...mm, hi: (mm.hi - 1 + mm.matches.length) % mm.matches.length })); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(mentionMenu.matches[mentionMenu.hi]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setMentionMenu(null); return; }
    }
    // Enter inserts a NEWLINE (native textarea behavior) — sending is done ONLY via the Send-As (↖)
    // buttons. (@-mention Enter is handled above while that menu is open.)

    // ArrowUp/Down step through input history ONLY at the text boundaries, so the caret can still move
    // between lines in the multi-line box; the ▲▼ buttons also do history.
    if (e.key === 'ArrowUp') {
      const el = e.target;
      if (el.selectionStart !== 0 || el.selectionEnd !== 0) return; // not at the top — let the caret move up
      if (messageHistory.length === 0) return;
      e.preventDefault();
      if (historyIndex === -1) {
        // Save current draft before entering history
        setCurrentDraft(inputValue);
        setHistoryIndex(messageHistory.length - 1);
        setInputValue(messageHistory[messageHistory.length - 1]);
      } else if (historyIndex > 0) {
        setHistoryIndex(historyIndex - 1);
        setInputValue(messageHistory[historyIndex - 1]);
      }
    } else if (e.key === 'ArrowDown') {
      const el = e.target;
      const end = el.value.length;
      if (el.selectionStart !== end || el.selectionEnd !== end) return; // not at the bottom — caret moves down
      if (historyIndex === -1) return;
      e.preventDefault();
      if (historyIndex < messageHistory.length - 1) {
        setHistoryIndex(historyIndex + 1);
        setInputValue(messageHistory[historyIndex + 1]);
      } else {
        // Return to draft
        setHistoryIndex(-1);
        setInputValue(currentDraft);
      }
    }
  };

  // Long-press on the ">>" Next button (mobile) — or the flashing ✕ beside it (desktop) —
  // cancels every pending action: aborts running trees/sequences, closes their popups/gates.
  const nextLongPress = useRef({ timer: null, fired: false });
  const cancelAllPending = () => {
    if (window.confirm('Cancel all pending actions?')) sendWsMessage('cancel_all_pending', {});
  };
  // Long-press works ANY time (not only while » is lit) — queued/generating sequences often have no
  // gate showing, and that's exactly when you want to cancel them. The confirm guards mis-presses.
  const startNextLongPress = () => {
    nextLongPress.current.fired = false;
    nextLongPress.current.timer = setTimeout(() => {
      nextLongPress.current.fired = true;
      cancelAllPending();
    }, 600);
  };
  const endNextLongPress = () => clearTimeout(nextLongPress.current.timer);
  const nextGateClick = () => {
    if (nextLongPress.current.fired) { nextLongPress.current.fired = false; return; } // the long-press already acted
    if (sessionState.nextGateActive) advanceNext();
  };

  const handleGuidedGenerate = async (mode, memberId = null) => {
    if (isGenerating) return;

    // Check if LLM is configured
    if (!isLlmConfigured()) {
      showError('LLM not configured. Go to Settings → Model to set up your connection.', 8000);
      return;
    }

    setIsGenerating(true);

    // For impersonate mode, we want the text back to edit before sending
    if (mode === 'guided_impersonate') {
      // Save input text to history so up-arrow can recall it for retry
      const guidanceText = inputValue.trim();
      if (guidanceText) {
        setMessageHistory(prev => [...prev, guidanceText]);
        setHistoryIndex(-1);
        setCurrentDraft('');
      }
      sendWsMessage('impersonate_request', {
        guidedText: guidanceText || null
      });
      // Don't clear input yet - we'll populate it with the result
    } else {
      sendWsMessage('special_generate', {
        mode,
        guidedText: inputValue.trim() || null,
        memberId: typeof memberId === 'string' ? memberId : null
      });
      // Keep the guidance text in the input for reuse
    }
    // Local isGenerating will be reset by useEffect when sessionState.isGenerating becomes false
  };

  const handleEditMessage = (msg) => {
    setEditingId(msg.id);
    setEditText(msg.content);
    // Scroll to the message being edited after a brief delay
    setTimeout(() => {
      const messageElement = document.getElementById(`msg-${msg.id}`);
      messageElement?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 100);
  };

  const handleSaveEdit = (msgId) => {
    sendWsMessage('edit_message', { id: msgId, content: editText });
    setEditingId(null);
    setEditText('');
    setTimeout(() => scrollToBottom(), 100);
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditText('');
    setTimeout(() => scrollToBottom(), 100);
  };

  const handleCancelGeneration = () => {
    sendWsMessage('cancel_generation', {});
    setIsGenerating(false);
  };

  const handleSwipeMessage = (msg) => {
    // Check if LLM is configured
    if (!isLlmConfigured()) {
      showError('LLM not configured. Go to Settings → Model to set up your connection.', 8000);
      return;
    }

    sendWsMessage('swipe_message', {
      id: msg.id,
      guidanceText: inputValue.trim() || null
    });
    // Keep the guidance text in the input for reuse
  };

  const handleDeleteMessage = (msgId) => {
    sendWsMessage('delete_message', { id: msgId });
  };

  // Constant reminder handlers
  const handleAddReminder = () => {
    setEditingReminder(null);
    setShowReminderModal(true);
  };

  const handleEditReminder = (reminder) => {
    setEditingReminder(reminder);
    setShowReminderModal(true);
  };

  const handleSaveReminder = async (reminderData) => {
    if (!activeCharacter) return;

    try {
      const reminders = activeCharacter.constantReminders || [];
      let updatedReminders;

      if (editingReminder) {
        // Edit existing
        updatedReminders = reminders.map(r =>
          r.id === editingReminder.id ? { ...reminderData, id: r.id } : r
        );
      } else {
        // Add new
        const newReminder = {
          id: `reminder-${Date.now()}`,
          ...reminderData
        };
        updatedReminders = [...reminders, newReminder];
      }

      await api.updateCharacter(activeCharacter.id, {
        constantReminders: updatedReminders
      });

      setShowReminderModal(false);
      setEditingReminder(null);
    } catch (error) {
      console.error('Failed to save reminder:', error);
      showError('Failed to save reminder. Please try again.');
    }
  };

  const handleDeleteReminder = async (reminderId) => {
    if (!activeCharacter) return;
    if (!window.confirm('Delete this reminder?')) return;

    try {
      const reminders = activeCharacter.constantReminders || [];
      const updatedReminders = reminders.filter(r => r.id !== reminderId);

      await api.updateCharacter(activeCharacter.id, {
        constantReminders: updatedReminders
      });
    } catch (error) {
      console.error('Failed to delete reminder:', error);
      showError('Failed to delete reminder. Please try again.');
    }
  };

  const handleToggleReminder = async (reminderId, enabled) => {
    if (!activeCharacter) return;

    try {
      const reminders = activeCharacter.constantReminders || [];
      const updatedReminders = reminders.map(r =>
        r.id === reminderId ? { ...r, enabled } : r
      );

      // Optimistically update local state
      setCharacters(prev => prev.map(c =>
        c.id === activeCharacter.id
          ? { ...c, constantReminders: updatedReminders }
          : c
      ));

      await api.updateCharacter(activeCharacter.id, {
        constantReminders: updatedReminders
      });
    } catch (error) {
      console.error('Failed to toggle reminder:', error);
      // Revert on error
      setCharacters(prev => prev.map(c =>
        c.id === activeCharacter.id
          ? { ...c, constantReminders: activeCharacter.constantReminders }
          : c
      ));
    }
  };

  const handleToggleGlobalReminder = async (reminderId, enabled) => {
    try {
      const reminders = settings.globalReminders || [];
      const updatedReminders = reminders.map(r =>
        r.id === reminderId ? { ...r, enabled } : r
      );

      // Optimistically update local state
      setSettings(prev => ({
        ...prev,
        globalReminders: updatedReminders
      }));

      await api.updateSettings({
        globalReminders: updatedReminders
      });
    } catch (error) {
      console.error('Failed to toggle global reminder:', error);
      // Revert on error
      setSettings(prev => ({
        ...prev,
        globalReminders: settings.globalReminders
      }));
    }
  };

  // Emergency stop handler
  const handleEmergencyStop = async () => {
    setStopping(true);
    sendWsMessage('emergency_stop', {});
    try {
      await api.emergencyStop();
    } catch (error) {
      console.warn('HTTP E-STOP fallback failed:', error.message);
    }
    setTimeout(() => setStopping(false), 1000);
  };

  // Event execution handler
  const handleExecuteButton = (button) => {
    if (!button || !button.actions) return;
    sendWsMessage('execute_button', {
      buttonId: button.buttonId || button.id,
      characterId: activeCharacter.id,
      actions: button.actions
    });
  };

  // Persona button execution handler
  const handleExecutePersonaButton = (button) => {
    if (!button || !button.actions) return;
    sendWsMessage('execute_button', {
      buttonId: button.buttonId || button.id,
      personaId: activePersona?.id,
      actions: button.actions
    });
  };

  // Quick text handlers
  const handleAddQuickText = () => {
    if (!newQuickText.trim()) return;
    const newItem = {
      id: `qt-${Date.now()}`,
      text: newQuickText.trim()
    };
    setQuickTexts(prev => [...prev, newItem]);
    setNewQuickText('');
    setShowQuickAddModal(false);
  };

  const handleQuickTextClick = (text) => {
    setInputValue(prev => prev + text);
    setShowQuickMenu(false);
  };

  const handleDeleteQuickText = (id) => {
    setQuickTexts(prev => prev.filter(qt => qt.id !== id));
  };

  const handleEditQuickText = (qt) => {
    setEditingQuickText(qt);
    setNewQuickText(qt.text);
  };

  const handleSaveEditQuickText = () => {
    if (!newQuickText.trim() || !editingQuickText) return;
    setQuickTexts(prev => prev.map(qt =>
      qt.id === editingQuickText.id ? { ...qt, text: newQuickText.trim() } : qt
    ));
    setEditingQuickText(null);
    setNewQuickText('');
  };

  const handleCancelEditQuickText = () => {
    setEditingQuickText(null);
    setNewQuickText('');
  };

  // Device control handlers
  const handleManualDeviceOn = async (device) => {
    const deviceKey = getDeviceKey(device);
    // Optimistic UI update
    setPolledDeviceStates(prev => ({
      ...prev,
      [deviceKey]: { state: 'on', relayState: 1, lastUpdate: Date.now() }
    }));
    // Mark as recently actioned to skip polling
    markRecentAction(deviceKey);

    if (controlMode === 'simulated') {
      console.log('[ControlPanel] Simulated ON for:', device.name);
      return;
    }

    try {
      // Use deviceId for Govee/Tuya, ip for TPLink
      const deviceIdOrIp = device.deviceId || device.ip;
      await api.deviceOn(deviceIdOrIp, {
        childId: device.childId,
        brand: device.brand,
        sku: device.sku
      });
      console.log('[ControlPanel] Turned ON:', device.name);
    } catch (error) {
      console.error('[ControlPanel] Failed to turn on device:', error);
      // Revert on error
      setPolledDeviceStates(prev => ({
        ...prev,
        [deviceKey]: { state: 'off', relayState: 0, lastUpdate: Date.now() }
      }));
      showError(`Failed to turn on ${device.name}`);
    }
  };

  const handleManualDeviceOff = async (device) => {
    const deviceKey = getDeviceKey(device);
    // Optimistic UI update
    setPolledDeviceStates(prev => ({
      ...prev,
      [deviceKey]: { state: 'off', relayState: 0, lastUpdate: Date.now() }
    }));
    // Mark as recently actioned to skip polling
    markRecentAction(deviceKey);

    if (controlMode === 'simulated') {
      console.log('[ControlPanel] Simulated OFF for:', device.name);
      return;
    }

    try {
      // Use deviceId for Govee/Tuya, ip for TPLink
      const deviceIdOrIp = device.deviceId || device.ip;
      await api.deviceOff(deviceIdOrIp, {
        childId: device.childId,
        brand: device.brand,
        sku: device.sku
      });
      console.log('[ControlPanel] Turned OFF:', device.name);
    } catch (error) {
      console.error('[ControlPanel] Failed to turn off device:', error);
      // Revert on error
      setPolledDeviceStates(prev => ({
        ...prev,
        [deviceKey]: { state: 'on', relayState: 1, lastUpdate: Date.now() }
      }));
      showError(`Failed to turn off ${device.name}`);
    }
  };

  // Cycle device (turn on, wait 5s, turn off)
  const handleCycleDevice = async (device) => {
    await handleManualDeviceOn(device);
    setTimeout(() => handleManualDeviceOff(device), 5000);
  };

  return (
    <div className="chat-page">
      {/* 🔧 Engine debug (fixed overlay; position in the tree is irrelevant) */}
      <button type="button" className="engine-debug-ui" onClick={() => setShowEngineDbg(v => !v)}
        title="Engine debug — live trigger/suspension state"
        style={{ position: 'fixed', bottom: 8, left: 8, zIndex: 4000, opacity: showEngineDbg ? 1 : 0.35, background: 'rgba(30,42,74,0.9)', color: '#dbe7ff', border: '1px solid #3d5a9e', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: 13 }}>
        🔧
      </button>
      <button type="button" className="engine-debug-ui" onClick={() => setShowTimeline(v => !v)}
        title="Session timeline — capacity graph + engine events"
        style={{ position: 'fixed', bottom: 8, left: 44, zIndex: 4000, opacity: showTimeline ? 1 : 0.35, background: 'rgba(30,42,74,0.9)', color: '#dbe7ff', border: '1px solid #3d5a9e', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: 13 }}>
        📈
      </button>
      {showTimeline && (() => {
        const caps = tlEvents.filter(e => e.kind === 'capacity');
        const others = tlEvents.filter(e => e.kind !== 'capacity').slice(-60).reverse();
        const W = 300, H = 60;
        const t0 = caps.length ? caps[0].t : 0, t1 = caps.length ? caps[caps.length - 1].t : 1;
        const pts = caps.map(e => `${(W * ((e.t - t0) / Math.max(1, t1 - t0))).toFixed(1)},${(H - (H * e.v / 100)).toFixed(1)}`).join(' ');
        const fmt = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        return (
          <div style={{ position: 'fixed', bottom: 40, left: 44, zIndex: 4000, width: 340, maxHeight: '55vh', overflowY: 'auto', background: 'rgba(13,21,38,0.96)', color: '#dbe7ff', border: '1px solid #3d5a9e', borderRadius: 8, padding: 10, fontFamily: 'monospace', fontSize: 11.5, lineHeight: 1.5 }}>
            <strong>Session timeline</strong>
            <div style={{ marginTop: 6 }}>
              <u>Capacity</u>
              {caps.length < 2 ? <div>— not enough samples yet</div> : (
                <svg width={W} height={H} style={{ display: 'block', background: 'rgba(61,90,158,0.15)', borderRadius: 4, marginTop: 4 }}>
                  <polyline points={pts} fill="none" stroke="#7fb2ff" strokeWidth="1.5" />
                </svg>
              )}
              {caps.length >= 2 && <div style={{ opacity: 0.7 }}>{fmt(t0)} → {fmt(t1)} · now {caps[caps.length - 1].v}%</div>}
            </div>
            <div style={{ marginTop: 6 }}>
              <u>Events (newest first)</u>
              {others.length === 0 && <div>— nothing recorded yet</div>}
              {others.map((e, i) => (
                <div key={i}>
                  <span style={{ opacity: 0.6 }}>{fmt(e.t)}</span>{' '}
                  {e.kind === 'tree' && <>🌳 {e.tree} <span style={{ opacity: 0.6 }}>({e.scope})</span></>}
                  {e.kind === 'event' && <>⚡ {e.event} → {e.tree}</>}
                  {e.kind === 'range' && <>📍 range {e.key}</>}
                  {e.kind === 'game' && <>🎮 {e.name}</>}
                  {e.kind === 'device' && <>🔌 {e.device} {e.action}</>}
                  {e.kind === 'marker' && <>— {e.label} —</>}
                </div>
              ))}
            </div>
          </div>
        );
      })()}
      {showEngineDbg && (
        <div style={{ position: 'fixed', bottom: 40, left: 8, zIndex: 4000, width: 340, maxHeight: '55vh', overflowY: 'auto', background: 'rgba(13,21,38,0.96)', color: '#dbe7ff', border: '1px solid #3d5a9e', borderRadius: 8, padding: 10, fontFamily: 'monospace', fontSize: 11.5, lineHeight: 1.5 }}>
          <strong>Engine debug</strong>
          {!engineDbg ? <div>waiting for snapshot…</div> : (
            <>
              <div style={{ marginTop: 6 }}>
                <u>Suspensions</u>
                {Object.entries(engineDbg.pendings || {}).filter(([, v]) => v).length === 0 && <div>— none armed</div>}
                {engineDbg.pendings?.choice && <div>▸ {engineDbg.pendings.choice.kind} on screen (tree {engineDbg.pendings.choice.tree || '?'}, {engineDbg.pendings.choice.scope || '?'})</div>}
                {engineDbg.pendings?.wait && <div>▸ wait — {engineDbg.pendings.wait.remaining} reply turn(s) left (tree {engineDbg.pendings.wait.tree || '?'})</div>}
                {engineDbg.pendings?.game && <div>▸ minigame open — {engineDbg.pendings.game.gameId}</div>}
                {engineDbg.pendings?.nextGate && <div>▸ &gt;&gt; next gate held</div>}
                {engineDbg.pendings?.rangeAwait && <div>▸ await-{engineDbg.pendings.rangeAwait.kind} gate ({engineDbg.pendings.rangeAwait.source || '?'})</div>}
                {engineDbg.pendings?.capacityGate && <div>▸ Fire% queued at {engineDbg.pendings.capacityGate.target}% ({engineDbg.pendings.capacityGate.source || '?'})</div>}
              </div>
              <div style={{ marginTop: 6 }}>
                <u>Running trees</u>
                {(engineDbg.activeRuns || []).length === 0 && <div>— none in flight</div>}
                {(engineDbg.activeRuns || []).map((r, i) => <div key={i}>▸ {r.tree} ({r.scope}){r.cancelled ? ' — CANCELLED' : ''}</div>)}
              </div>
              <div style={{ marginTop: 6 }}>
                <u>State</u>
                <div>capacity: player {Math.round(engineDbg.capacity?.player || 0)}% · char {Math.round(engineDbg.capacity?.char || 0)}%</div>
                <div>gauge {engineDbg.gaugeFrozen ? '❄ FROZEN' : 'live'} · LLM {engineDbg.llmBusy ? 'generating' : 'idle'}{engineDbg.introActive ? ' · intro active' : ''}{engineDbg.triggerChainDepth ? ` · chain depth ${engineDbg.triggerChainDepth}` : ''}</div>
                {engineDbg.selectedChar && <div>[SelectedChar] = {engineDbg.selectedChar}</div>}
                {engineDbg.checkpointControl && <div>Checkpoint Control override: {JSON.stringify(engineDbg.checkpointControl)}</div>}
              </div>
              <div style={{ marginTop: 6 }}>
                <u>CharVars</u>
                {Object.keys(engineDbg.vars || {}).length === 0 && <div>— none set</div>}
                {Object.entries(engineDbg.vars || {}).slice(0, 25).map(([k, v]) => <div key={k}>{k} = {String(v)}</div>)}
              </div>
            </>
          )}
        </div>
      )}
      {/* Mobile drawer overlay */}
      <div
        className={`drawer-overlay ${leftDrawerOpen || rightDrawerOpen ? 'visible' : ''}`}
        onClick={closeDrawers}
      />

      {/* Blocking overlay - no longer needed, all interactive elements are inline */}

      {/* Mobile Header Badges - StatusBadges in header area on mobile */}
      {/* Mobile capacity gauge (StatusBadges) is rendered in-flow inside the bottom pump band now —
          see .mobile-pump-band below. Keeping a single instance means its click→slider (with the
          auto-capacity tracker toggle) works unchanged. */}

      {/* Left Sidebar - Persona */}
      <div className={`chat-sidebar ${leftDrawerOpen ? 'drawer-open' : ''} ${isPanelBlocking ? 'panel-active' : ''}`}>
        {/* Persona Portrait with Status Badges Overlay */}
        <div className={`entity-portrait-large ${personaHidden ? 'portrait-hidden' : ''}`}>
          <PortraitDisplay portrait={personaPortraitData} alt={activePersona?.displayName} />
          {/* Visibility toggle */}
          <button
            className={`portrait-visibility-toggle ${personaHidden ? 'hidden' : ''}`}
            onClick={togglePersonaHidden}
            title={personaHidden ? 'Show portrait' : 'Hide portrait'}
          >
            {personaHidden ? '👁' : '👁'}
          </button>
          {/* Pump-ready toggle (bottom-right) — persona defaults ON */}
          <button
            className={`portrait-pump-toggle ${(sessionState.pumpReady?.persona ?? true) ? 'pump-ready' : ''}`}
            onClick={() => setPumpReady('persona', activePersona?.id, !(sessionState.pumpReady?.persona ?? true))}
            title={(sessionState.pumpReady?.persona ?? true) ? 'Pump connected — click to disconnect (AI may inflate you)' : 'Not pump-connected — click to connect'}
          >🔃</button>
          {/* Status Badges overlaid on portrait */}
          <StatusBadges
            selectedEmotion={sessionState.emotion || 'neutral'}
            onEmotionChange={(emotion) => {
              setSessionState(prev => ({ ...prev, emotion }));
              sendWsMessage('update_emotion', { emotion });
            }}
            selectedPainLevel={typeof sessionState.pain === 'number' ? sessionState.pain : 0}
            onPainLevelChange={(level) => {
              setSessionState(prev => ({ ...prev, pain: level }));
              sendWsMessage('update_pain', { pain: level });
            }}
            capacity={sessionState.capacity || 0}
            volumeText={ccText(sessionState.capacity, playerMaxCc)}
            onCapacityChange={(cap) => {
              setSessionState(prev => ({ ...prev, capacity: cap }));
              sendWsMessage('update_capacity', { capacity: cap });
            }}
            capacityModifier={settings?.globalCharacterControls?.autoCapacityMultiplier || sessionState.capacityModifier || 1.0}
            onCapacityModifierChange={(mod) => {
              sendWsMessage('update_capacity_modifier', { capacityModifier: mod });
            }}
            personaName={activePersona?.displayName}
            useAutoCapacity={settings?.globalCharacterControls?.useAutoCapacity ?? true}
          onToggleAutoCapacity={(enabled) => sendWsMessage('update_auto_capacity', { enabled })}
            hidePainEmotion={true}
          />
          {/* Pump Status Overlay - on divider bar, right of status badges */}
          {Object.keys(pumpStatus).length > 0 && (
            <div className="pump-status-overlay">
              {Object.entries(pumpStatus).map(([deviceIp, status]) => (
                <PumpStatusItem key={deviceIp} deviceIp={deviceIp} status={status} />
              ))}
            </div>
          )}
        </div>

        {/* PUMP button (desktop) — the pump control, below the pump timer. Dual auto/manual per pump
            type like mobile: MANUAL (bulb/bike) pumps on each click; AUTOMATIC toggles the pump on/off.
            Always visible; greyed + unclickable while a gated intro holds inflation. */}
        <button
          type="button"
          className={`left-pump-btn desktop-only ${primaryPumpRunning ? 'running' : ''}`}
          onClick={() => {
            if (sessionState.introActive || sessionState.awaitingGoRelease) return;
            if (sessionState.pumpInit === 'manual') sendWsMessage('manual_pump', {});
            else sendWsMessage(primaryPumpRunning ? 'primary_pump_off' : 'primary_pump_on', {});
          }}
          disabled={sessionState.introActive || sessionState.awaitingGoRelease}
          title={sessionState.pumpInit === 'manual'
            ? `Pump (${sessionState.pumpType || 'manual'}) — click to pump`
            : (primaryPumpRunning ? 'Primary pump running — click to stop' : 'Click to start the primary pump')}
        >PUMP</button>

        {/* Persona Button Menu - Static section below portrait */}
        <div className="persona-button-menu">
          {(() => {
            // Filter buttons to only show those with actions linked to assigned flows
            const assignedFlows = sessionState?.flowAssignments?.personas?.[activePersona?.id] || activePersona?.assignedFlows || [];
            // Pump buttons from the pump ledger: every pump the PLAYER works (their own bulb/bike, or a
            // character's pump they're assigned to) gets a button — no persona setup needed.
            const ledgerButtons = (() => {
              const ss = sessionState.sceneState || {};
              const pName = String(activePersona?.displayName || '').toLowerCase();
              const isPlayerOp = (op) => !!op && (op === '[Player]' || (pName && String(op).toLowerCase() === pName));
              const mmL = activeCharacter?.multiChar?.enabled ? (activeCharacter.multiChar.characters || []) : [];
              const bodiesL = mmL.length > 1
                ? mmL.map((m, i) => ({ key: i === 0 ? 'base' : m.id, name: i === 0 ? (activeCharacter.name || m.name) : m.name, pumpable: i === 0 ? !!(activeCharacter.isPumpable || m.isPumpable) : !!m.isPumpable }))
                : (activeCharacter?.name ? [{ key: 'base', name: activeCharacter.name, pumpable: !!activeCharacter.isPumpable }] : []);
              const nid = (x) => `auto-${x}-${Math.random().toString(36).slice(2, 7)}`;
              const manualBtn = (who, device, label) => {
                const bike = device === 'bike';
                const into = who === 'player' ? '[Gender] own belly' : `${label}'s belly`;
                return { id: `ledger-${who}-${device}`, name: `${bike ? '🚲 Bike' : '🫧 Bulb'} → ${who === 'player' ? 'me' : label}`, actions: [{ type: 'run_tree', config: { treeRef: { inline: { id: nid('tree'), name: 'Manual pump', nodes: [{
                  id: nid('in'), kind: 'container', type: 'player_input', params: { rows: [{ id: nid('r'), label: bike ? 'Strokes (200cc each)' : 'Squeezes (50cc each)', type: 'num', min: 1, max: bike ? 40 : 160, def: bike ? 3 : 10 }] },
                  children: [
                    { id: nid('mp'), kind: 'action', type: 'manual_pump', params: { who, device, count: '[PlayerInput:1]', awaitCompletion: who === 'player' } },
                    { id: nid('msg'), kind: 'action', type: 'impersonate', params: { prependVerbatim: true,
                      prependText: bike ? `*[Player] drives the bike pump's handle down [PlayerInput:1] time(s), forcing air into ${into}.*` : `*[Player] squeezes the bulb [PlayerInput:1] time(s), pushing air into ${into}.*`,
                      context: `React to what you just did — the effect of those [PlayerInput:1] ${bike ? 'strokes' : 'squeezes'} on ${who === 'player' ? 'your own belly' : `${label}'s belly`}. Do NOT keep pumping or invent more pumps.` } },
                  ] }] } } } }] };
              };
              const electricBtn = (who, label) => ({ id: `ledger-${who}-electric`, name: `⚡ ${label}'s pump`, actions: [{ type: 'run_tree', config: { treeRef: { inline: { id: nid('tree'), name: 'Electric pump', nodes: [{
                id: nid('pc'), kind: 'container', type: 'player_choice', params: { prompt: `${label}'s pump` }, children: [
                  { id: nid('on'), kind: 'container', type: 'choice', params: { label: 'Switch it on' }, children: [{ id: nid('a'), kind: 'action', type: 'pump', params: { state: 'on', who, by: 'player' } }] },
                  { id: nid('off'), kind: 'container', type: 'choice', params: { label: 'Switch it off' }, children: [{ id: nid('b'), kind: 'action', type: 'pump', params: { state: 'off', who, by: 'player' } }] },
                ] }] } } } }] });
              const out = [];
              const pd = ss.player?.pumpDevice;
              const pop = ss.player?.pumpOperator;
              if ((pd === 'bulb' || pd === 'bike') && (!pop || pop === 'self' || pop === 'auto' || isPlayerOp(pop))) out.push(manualBtn('player', pd, 'me'));
              for (const b of bodiesL) {
                const c = ss[b.key] || {};
                if (!b.pumpable || !isPlayerOp(c.pumpOperator)) continue;
                out.push(c.pumpDevice === 'bulb' || c.pumpDevice === 'bike' ? manualBtn(b.key, c.pumpDevice, b.name) : electricBtn(b.key, b.name));
              }
              return out;
            })();
            const filteredButtons = [...ledgerButtons, ...(activePersona?.buttons || []).filter(button => {
              // Only show enabled buttons
              if (button.enabled === false) return false;
              // If button has no actions, show it
              if (!button.actions || button.actions.length === 0) return true;
              // Check if any action references a flow - if so, only show if that flow is assigned
              const flowActions = button.actions.filter(a =>
                (a.type === 'trigger_flow' || a.type === 'link_to_flow') && a.config?.flowId
              );
              if (flowActions.length === 0) return true;
              return flowActions.some(a => assignedFlows.includes(a.config.flowId));
            })];

            const isDisabled = sessionLoading || isGenerating || sessionState.isGenerating || sessionState.actionBusy
              || sessionState.nextGateActive || !!sessionState.awaitState || !!sessionState.capacityGate
              || !!treeMiniGameData || !!checkpointChoiceData || !!selectMemberData || !!treePlayerInputData;
            const totalPages = Math.ceil(filteredButtons.length / PERSONA_ACTIONS_PER_PAGE);
            const currentPageButtons = filteredButtons.slice(
              personaActionPage * PERSONA_ACTIONS_PER_PAGE,
              (personaActionPage + 1) * PERSONA_ACTIONS_PER_PAGE
            );

            return filteredButtons.length > 0 ? (
              <>
                <div className="persona-actions-grid">
                  {currentPageButtons.map((button, idx) => (
                    <button
                      key={idx}
                      className={`persona-action-btn ${isDisabled ? 'disabled' : ''}`}
                      onClick={() => !isDisabled && handleExecutePersonaButton(button)}
                      disabled={isDisabled}
                      title={sessionLoading ? 'Session starting...' : button.name}
                    >
                      {button.name}
                    </button>
                  ))}
                </div>
                {totalPages > 1 && (
                  <div className="persona-pagination">
                    <button
                      className="pagination-arrow"
                      onClick={() => setPersonaActionPage(p => Math.max(0, p - 1))}
                      disabled={personaActionPage === 0}
                    >
                      ◀
                    </button>
                    <span className="pagination-info">{personaActionPage + 1} / {totalPages}</span>
                    <button
                      className="pagination-arrow"
                      onClick={() => setPersonaActionPage(p => Math.min(totalPages - 1, p + 1))}
                      disabled={personaActionPage >= totalPages - 1}
                    >
                      ▶
                    </button>
                  </div>
                )}
              </>
            ) : null;
          })()}
        </div>

        {/* Simple A/B and other interactive elements now displayed inline in chat */}

        {/* Story Progression - Generating Overlay */}
        {storyProgressionGenerating && (
          <div className="sp-generating-overlay">
            <div className="sp-spinner-large"></div>
            <span>Generating responses...</span>
          </div>
        )}

        {/* Story Progression Suggestions */}
        {storyProgressionVisible && storyProgressionSuggestions.length > 0 && !storyProgressionGenerating && (
          <div className="story-progression-panel">
            <div className="story-progression-header">Choose your reply:</div>
            {storyProgressionSuggestions.map((s, i) => {
              const emotionData = EMOTIONS.find(e => e.key === s.emotion);
              return (
                <button key={i} className="story-progression-btn" onClick={() => selectSuggestion(s)}>
                  <span className="sp-emotion">{emotionData?.emoji || '💬'}</span>
                  <span className="sp-label">{s.label}</span>
                </button>
              );
            })}
          </div>
        )}

      </div>

      {/* Main Chat Area */}
      <div className="chat-main">
        {/* Emergency Stop Alert Banner */}
        {emergencyStopAlert && (
          <div className="emergency-stop-alert">
            <div className="emergency-stop-content">
              <span className="emergency-icon">!</span>
              <div className="emergency-text">
                <strong>EMERGENCY STOP TRIGGERED</strong>
                <p>{emergencyStopAlert.reason}</p>
              </div>
              <button
                className="emergency-dismiss"
                onClick={() => setEmergencyStopAlert(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* ===== MOBILE HEADER BAR (Phase 1) — action buttons moved off the reading area. Mobile only.
            Left→right: E-STOP(⚠️) · font − / + / ⚙ · NEXT(») · REPLY(💬) · … · hamburger(☰). ===== */}
        <div className="mobile-chat-header mobile-only">
          {/* E-STOP — far left. ALWAYS the emergency stop (⚠️). No GO!/READY!/PUMP swaps: gate-release is
              now the UNLOCK overlay, and manual pumping is the balloon button. */}
          <button type="button"
            className={`mch-btn mch-estop ${controlMode === 'simulated' ? 'simulated' : 'active'}`}
            onClick={() => { sendWsMessage('emergency_stop', {}); api.emergencyStop().catch(() => {}); }}
            disabled={controlMode === 'simulated'}
            title={controlMode === 'simulated' ? 'Simulation mode active' : 'Emergency stop'}>
            ⚠️
          </button>
          {/* ⚙ menu: text size − / + and the clear options (font buttons live in here to save header room) */}
          <div className="mch-gear-wrap">
            <button type="button" className="mch-btn" onClick={() => setShowClearMenu(prev => !prev)} title="Text size &amp; clear options">⚙</button>
            {showClearMenu && (
              <>
                <div className="clear-menu-overlay" onClick={() => setShowClearMenu(false)} />
                <div className="clear-menu">
                  <div className="clear-menu-header">Text size</div>
                  <div className="clear-menu-font-row">
                    <button type="button" className="clear-menu-font-btn" onClick={decreaseFontSize} disabled={chatFontSize <= 10} title="Decrease font size">−</button>
                    <span className="clear-menu-font-value">{chatFontSize}px</span>
                    <button type="button" className="clear-menu-font-btn" onClick={increaseFontSize} disabled={chatFontSize >= 32} title="Increase font size">+</button>
                  </div>
                  <button className="clear-menu-item" onClick={() => { setShowPumpSetup(true); setShowClearMenu(false); }}>🎭 Scene & pump setup…</button>
                  <button className="clear-menu-item" onClick={() => { setShowMemory(true); setShowClearMenu(false); }}>🧠 Memory…</button>
                  <div className="clear-menu-header">Clear</div>
                  <button className="clear-menu-item" onClick={() => { sendWsMessage('clear_chat', { mode: 'screen' }); setShowClearMenu(false); }}>Screen</button>
                  <button className="clear-menu-item" onClick={() => { sendWsMessage('clear_chat', { mode: 'context' }); setShowClearMenu(false); }}>Context</button>
                </div>
              </>
            )}
          </div>
          {/* NEXT (») — double width; long-press = cancel all pending actions */}
          {/* » only exists while something is queued/running (or a » gate is waiting): tap = next,
              hold = cancel everything pending. Hidden otherwise — nothing to advance or cancel. */}
          {(sessionState.nextGateActive || sessionState.pendingWork) && (
          <button type="button" className={`mch-btn mch-next ${sessionState.nextGateActive ? 'active' : 'inactive'}`}
            onClick={nextGateClick} aria-disabled={!sessionState.nextGateActive}
            onTouchStart={startNextLongPress} onTouchEnd={endNextLongPress} onTouchCancel={endNextLongPress}
            onContextMenu={(e) => e.preventDefault()}
            aria-label="Next message"
            title={sessionState.nextGateActive ? 'Next — tap when you’ve read this message (hold to cancel all pending actions)' : 'Something is queued — hold to cancel all pending actions'}>»</button>
          )}
          {/* REPLY — square speech-bubble toggle (auto-reply on/off) */}
          <button type="button" className={`mch-btn mch-reply ${sessionState.autoReply ? 'on' : 'off'}`}
            onClick={() => sendWsMessage('set_auto_reply', { enabled: !sessionState.autoReply })}
            aria-label="Toggle auto-reply"
            title={sessionState.autoReply ? 'Auto-Reply is ON — the AI replies to every message. Tap to turn off.' : 'Auto-Reply is OFF. Tap to turn on.'}>💬</button>
          {/* Hamburger — far right, opens the main menu (the floating HamburgerMenu overlay is hidden on mobile) */}
          <button type="button" className="mch-btn mch-menu"
            onClick={() => window.dispatchEvent(new CustomEvent('toggle-hamburger-menu'))}
            aria-label="Menu" title="Menu">☰</button>
        </div>

        {/* Auto-pump rows (mobile): the header extends down one compact row per pumpable char —
            name · live capacity · AUTO-PUMP toggle. Desktop shows the same rows in the fixed
            top-frame strip (AutoPumpHeader in App.js); state is shared via AppContext. */}
        <div className="mobile-auto-pump mobile-only">
          <AutoPumpRows />
        </div>

        {/* Interactive elements (choices, inputs, challenges) are now rendered inline in messages */}

        <div className="chat-messages" ref={messagesContainerRef}>
          {/* (Retired the floating GO!/READY! gate-release button — the UNLOCK button in the top input
              row now handles gate release on desktop.) */}
          {/* Font size controls in upper right */}
          <div className="chat-font-controls">
            <button
              className="font-size-btn"
              onClick={() => setShowClearMenu(prev => !prev)}
              title="Text size &amp; clear options"
              style={{ fontSize: '0.75rem' }}
            >
              ⚙
            </button>
            {showClearMenu && (
              <>
                <div className="clear-menu-overlay" onClick={() => setShowClearMenu(false)} />
                <div className="clear-menu">
                  <div className="clear-menu-header">Text size</div>
                  <div className="clear-menu-font-row">
                    <button type="button" className="clear-menu-font-btn" onClick={decreaseFontSize} disabled={chatFontSize <= 10} title="Decrease font size">−</button>
                    <span className="clear-menu-font-value">{chatFontSize}px</span>
                    <button type="button" className="clear-menu-font-btn" onClick={increaseFontSize} disabled={chatFontSize >= 32} title="Increase font size">+</button>
                  </div>
                  <button className="clear-menu-item" onClick={() => { setShowPumpSetup(true); setShowClearMenu(false); }}>🎭 Scene & pump setup…</button>
                  <button className="clear-menu-item" onClick={() => { setShowMemory(true); setShowClearMenu(false); }}>🧠 Memory…</button>
                  <div className="clear-menu-header">Clear</div>
                  <button className="clear-menu-item" onClick={() => { sendWsMessage('clear_chat', { mode: 'screen' }); setShowClearMenu(false); }}>
                    Screen
                  </button>
                  <button className="clear-menu-item" onClick={() => { sendWsMessage('clear_chat', { mode: 'context' }); setShowClearMenu(false); }}>
                    Context
                  </button>
                  <button className="clear-menu-item" onClick={() => { sendWsMessage('clear_chat', { mode: 'both' }); setShowClearMenu(false); }}>
                    Screen + Context
                  </button>
                  <button className="clear-menu-item clear-menu-summarize" onClick={() => { sendWsMessage('clear_chat', { mode: 'summarize' }); setShowClearMenu(false); }}>
                    Summarize &amp; Clear
                  </button>
                </div>
              </>
            )}
          </div>
          {sessionLoading ? (
            <div className="chat-loading">
              <div className="loading-spinner"></div>
              <p>Starting new session...</p>
            </div>
          ) : messages.length === 0 ? (
            <div className="chat-empty">
              {activeCharacter ? (
                <p>Start a conversation with {activeCharacter.name}!</p>
              ) : (
                <p>Select a character in Settings to start chatting.</p>
              )}
            </div>
          ) : (
            messages.filter(msg => msg.content !== '...').map((msg, index, filteredMsgs) => {
            // Highlight the last character message when a choice modal is active
            const isLastCharacterMsg = checkpointChoiceData &&
              msg.sender !== 'player' &&
              index === filteredMsgs.length - 1;

            // Most recent non-system message gets full opacity
            const isLatestNonSystem = msg.sender !== 'system' &&
              index === filteredMsgs.reduce((last, m, i) => m.sender !== 'system' ? i : last, -1);

            // Parse media variables from message content
            const { cleanContent, mediaItems } = parseMediaVariables(msg.content);
            const hasTextContent = cleanContent && cleanContent.trim().length > 0;

            return (
              <React.Fragment key={msg.id}>
                {/* System messages render as distinct info bubbles */}
                {msg.sender === 'system' && hasTextContent && (
                  <div
                    id={`msg-${msg.id}`}
                    className={`message message-system${msg.systemLabel === 'Summary' ? ' message-summary' : ''}`}
                    style={{ fontSize: `${chatFontSize}px` }}
                  >
                    {msg.systemLabel && (
                      <div className="message-system-label">{msg.systemLabel}</div>
                    )}
                    <div className="message-content">
                      <p>{cleanContent}</p>
                    </div>
                  </div>
                )}
                {/* Only show message bubble if there's text content OR we're editing */}
                {msg.sender !== 'system' && (hasTextContent || editingId === msg.id) && (
                  <div
                    id={`msg-${msg.id}`}
                    className={`message ${msg.sender === 'player' ? 'message-player' : 'message-character'}${isLastCharacterMsg ? ' message-highlighted' : ''}${isLatestNonSystem ? ' message-latest' : ''}`}
                    style={{ fontSize: `${chatFontSize}px` }}
                  >
                    <div className="message-header">
                      <span className="message-sender">
                        {msg.sender === 'player' ? `${activePersona?.displayName || 'Player'} (You)` : (msg.displayName || msg.characterName || 'Character')}
                      </span>
                      <div className="message-controls">
                        <button
                          className="msg-btn"
                          onClick={() => handleEditMessage(msg)}
                          title="Edit message"
                        >✏️</button>
                        {msg.sender === 'character' && (
                          <button className="msg-btn" onClick={() => setInspectMsg(msg)} title="See exactly what was sent to the AI for this reply">🔍</button>
                        )}
                        {msg.sender === 'character' && ttsInfo?.enabled && (
                          <button className="msg-btn" onClick={() => speakMessage(msg)} title="Speak this message">🔊</button>
                        )}
                        {msg.swipeHistory && msg.swipeHistory.length > 1 ? (
                          <>
                            <button className="msg-btn"
                              onClick={() => sendWsMessage('navigate_swipe', { messageId: msg.id, direction: 'back' })}
                              disabled={(msg.activeSwipeIndex ?? msg.swipeHistory.length - 1) === 0}
                              title="Previous swipe">⬅️</button>
                            <span className="swipe-counter">{(msg.activeSwipeIndex ?? msg.swipeHistory.length - 1) + 1}/{msg.swipeHistory.length}</span>
                            <button className="msg-btn"
                              onClick={() => {
                                const currentIdx = msg.activeSwipeIndex ?? msg.swipeHistory.length - 1;
                                if (currentIdx >= msg.swipeHistory.length - 1) {
                                  handleSwipeMessage(msg);
                                } else {
                                  sendWsMessage('navigate_swipe', { messageId: msg.id, direction: 'forward' });
                                }
                              }}
                              title={(msg.activeSwipeIndex ?? msg.swipeHistory.length - 1) >= msg.swipeHistory.length - 1 ? "New swipe (regenerate)" : "Next swipe"}>
                              {(msg.activeSwipeIndex ?? msg.swipeHistory.length - 1) >= msg.swipeHistory.length - 1 ? '🔄' : '➡️'}
                            </button>
                          </>
                        ) : (
                          <button className="msg-btn" onClick={() => handleSwipeMessage(msg)} title="Swipe (regenerate)">🔄</button>
                        )}
                        <button
                          className="msg-btn"
                          onClick={() => handleDeleteMessage(msg.id)}
                          title="Delete message"
                        >🗑️</button>
                      </div>
                      <span className="message-time">
                        {new Date(msg.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    {editingId === msg.id ? (
                      <div className="message-edit">
                        <textarea
                          value={editText}
                          onChange={(e) => setEditText(e.target.value)}
                          rows={Math.max(10, Math.ceil(editText.length / 80))}
                          autoFocus
                        />
                        <div className="edit-buttons">
                          <button className="btn btn-primary btn-sm" onClick={() => handleSaveEdit(msg.id)}>Save</button>
                          <button className="btn btn-secondary btn-sm" onClick={handleCancelEdit}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className={`message-content ${msg.streaming ? 'streaming' : ''}`}>
                        {msg.reasoning && (
                          <details className="msg-reasoning">
                            <summary>💭 Thoughts</summary>
                            <div className="msg-reasoning-body">{msg.reasoning}</div>
                          </details>
                        )}
                        {formatMessageContent(
                          substituteVariables(cleanContent, subContext),
                          activePersona?.displayName,
                          msg.characterName || activeCharacter?.name,
                          activeCharacter?.multiChar?.characters?.map(c => c.name)
                        )}
                        {msg.streaming && <span className="streaming-cursor">▌</span>}
                      </div>
                    )}
                    {/* Await Input options (#19): on-screen only, not in context. Clicking a word writes a
                        short in-character line for the player that includes it (the impersonate action
                        resolves the gate) — it used to post the bare word ("mercy") as the message. */}
                    {msg.sender === 'character' && sessionState.awaitState?.kind === 'input' && (sessionState.awaitState.words || []).length > 0
                      && !filteredMsgs.slice(index + 1).some(m => m.sender === 'character') && (
                      <div className="await-options">
                        <span className="await-options-label">Options:</span>
                        {sessionState.awaitState.words.map((w, wi) => (
                          <button key={wi} type="button" className="await-option-chip"
                            onClick={() => {
                              if (sessionState.actionBusy || !w.trim()) return;
                              setSessionState(prev => ({ ...prev, awaitState: null })); // gone at once
                              sendWsMessage('await_input_choose', { word: w });
                            }}>
                            {w}
                          </button>
                        ))}
                        {!sessionState.awaitState.mandatory && (
                          <button type="button" className="await-option-chip await-dismiss" title="Skip this — the story moves on without it"
                            onClick={() => { setSessionState(prev => ({ ...prev, awaitState: null })); sendWsMessage('await_input_dismiss', {}); }}>
                            Dismiss
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Render media bubbles for any media variables found (except nomsg audio) */}
                {mediaItems
                  .filter(item => !(item.type === 'audio' && item.nomsg))
                  .map((item, mediaIndex) => (
                    <MediaBubble
                      key={`${msg.id}-media-${mediaIndex}`}
                      type={item.type}
                      tag={item.tag}
                      loop={item.loop || false}
                      blocking={item.blocking || false}
                      autoplay={!historicalMessageIds.current?.has(msg.id)}
                      onLoad={handleMediaLoad}
                    />
                  ))}
                {/* Silent audio players for nomsg audio (only for new messages) */}
                {!historicalMessageIds.current?.has(msg.id) && mediaItems
                  .filter(item => item.type === 'audio' && item.nomsg)
                  .map((item, mediaIndex) => (
                    <SilentAudioPlayer
                      key={`${msg.id}-silent-audio-${mediaIndex}`}
                      tag={item.tag}
                    />
                  ))}
              </React.Fragment>
            );
          })
          )}
          {sessionState.isGenerating && (
            <div className={`message ${sessionState.isPlayerVoice ? 'message-player' : 'message-character'} typing-indicator`}>
              <div className="message-header">
                <span className="message-sender">{sessionState.generatingFor || 'AI'}</span>
              </div>
              <div className="typing-dots">
                <span></span>
                <span></span>
                <span></span>
              </div>
            </div>
          )}


          {/* Inline Trigger Tree Player Input form: label + numbox/text per row. OK stores each
              row as [PlayerInput:Row#] (and any configured CharVars) and resumes the tree;
              Cancel aborts the run. */}
          {/* Inline Trigger Tree Call MiniGame (Phase 5) */}
          {treeMiniGameData && (
            <div className="message message-choice">
              <div className="message-header">
                <span className="message-sender">MiniGame</span>
              </div>
              <div className="choice-inline-container">
                <ChatMiniGame data={treeMiniGameData} onResult={respondTreeMiniGame} onMiss={reportTreeMiniGameMiss} />
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {showPumpSetup && <PumpSetupPanel onClose={() => setShowPumpSetup(false)} />}
        {showMemory && <MemoryPanel onClose={() => setShowMemory(false)} />}
        {inspectMsg && <PromptInspector message={inspectMsg} onClose={() => setInspectMsg(null)} />}

        {/* Release Button — persistent until pressed (trigger action); pressing ends a locked pump + fires its event. */}
        {/* Context meter. The window manages itself: it fills to the Window-fill budget, then moves
            in a chunk — memory switches on, older messages are summarized + recallable, and a slim
            divider marks the cut. Nothing to click. */}
        {sessionState?.contextUsage && (() => {
          const cu = sessionState.contextUsage;
          return (
            <div className="context-bar">
              <span className="context-meter" title={`About ${cu.pct}% of the model's ${cu.ctx || '?'}-token window used on this reply. ${cu.inWindow ?? '?'} recent message(s) in view${cu.outOfWindow ? `; ${cu.outOfWindow} older one(s) are summarized and recallable from memory` : ''}.`}>
                Context {cu.pct}%{cu.outOfWindow ? ` · ${cu.outOfWindow} older in memory` : ''}
              </span>
            </div>
          );
        })()}

        {sessionState?.releaseButton && (
          <div className="release-bar">
            {sessionState.releaseButton.hint && <span className="release-hint">{sessionState.releaseButton.hint}</span>}
            <button type="button" className={`release-btn ${sessionState.releaseButton.lockPump ? 'locked' : ''}`}
              onClick={() => api.pressReleaseButton().catch(() => {})}>
              {sessionState.releaseButton.lockPump ? '🔒 ' : ''}{sessionState.releaseButton.label}
            </button>
          </div>
        )}

        {/* Choice Bar — whatever the story is asking right now, docked above the input (was inline chat bubbles). */}
        <ChoiceBar
          choiceData={checkpointChoiceData} onChoice={respondCheckpointChoice}
          multiData={treeChooseMultiData} onConfirmMulti={confirmTreeChooseMulti}
          selectData={selectMemberData} onSelectMember={respondSelectMember}
          subContext={subContext}
        />

        {/* Player Input popup — docked above the input like the Choice Bar (was an in-chat bubble). */}
        {treePlayerInputData && (
          <div className="choice-bar">
            {treePlayerInputData.prompt && <div className="cb-prompt open">{treePlayerInputData.prompt}</div>}
            <div className="cb-input-rows">
              {(treePlayerInputData.rows || []).map((r, i) => (
                <label key={r.n} className="cb-input-row">
                  <span>{r.label}</span>
                  {r.type === 'num' ? (
                    <input type="number" min={r.min} max={r.max} value={treeInputVals[i] ?? ''}
                      onChange={(e) => setTreeInputVals(v => v.map((x, xi) => (xi === i ? e.target.value : x)))}
                      style={{ width: 100 }} title={`${r.min}–${r.max}`} />
                  ) : (
                    <input type="text" value={treeInputVals[i] ?? ''}
                      onChange={(e) => setTreeInputVals(v => v.map((x, xi) => (xi === i ? e.target.value : x)))}
                      style={{ flex: 1, minWidth: 120 }} />
                  )}
                </label>
              ))}
              <button type="button" className="cb-chip cb-chip-confirm" onClick={() => respondTreePlayerInput(treeInputVals)}>OK</button>
              <button type="button" className="cb-chip cb-chip-aux cb-chip-cancel" title="Cancel — aborts this trigger sequence" onClick={() => respondTreePlayerInput(null)}>✕</button>
            </div>
          </div>
        )}

        <div
          className="chat-input-resize-handle"
          onMouseDown={handleInputDragStart}
          onTouchStart={handleInputDragStart}
          title="Drag to resize"
        />
        <form className="chat-input-form" onSubmit={handleSubmit}>
          {/* Gate-status chip: makes trigger-sequence holds visible without reading backend logs.
              Fire% hold > await-input keywords > await-pump count > ">>" gate. */}
          {(sessionState.capacityGate || sessionState.awaitState || sessionState.nextGateActive) && (
            <div className="gate-status-chip" title="A trigger sequence is holding">
              {sessionState.capacityGate
                ? `⏳ Scene holding until ${sessionState.capacityGate.target}% capacity`
                : sessionState.awaitState?.kind === 'input'
                  ? `🗝 Waiting for: ${(sessionState.awaitState.words || []).join(', ')}`
                  : sessionState.awaitState?.kind === 'pump'
                    ? `🎈 Waiting for pumps — ${sessionState.awaitState.count || 0}/${sessionState.awaitState.target || 1}`
                    : sessionState.nextGateActive
                      ? '» Press Next to continue the sequence'
                      : ''}
            </div>
          )}
          <div className="input-buttons-row">
            {/* Desktop input-action row: E-STOP (always) · font − / + / ⚙ · » · AUTO-REPLY, plus the
                UNLOCK notice during a gated intro. All styled like the textbox action buttons. */}
            <div className="pc-input-row desktop-only">
              {/* 1 · E-STOP — always emergency stop (no PUMP/READY swap). */}
              <button
                type="button"
                className={`pc-input-btn pc-estop ${controlMode === 'simulated' ? 'simulated' : 'active'}`}
                onClick={handleEmergencyStop}
                disabled={controlMode === 'simulated'}
                title={controlMode === 'simulated' ? 'Simulation mode active' : 'Emergency stop — stops all devices, flows, and LLM'}
              >{controlMode === 'simulated' ? 'SIM' : 'E-STOP'}</button>

              {/* 2 · UNLOCK slot — FIXED width, always reserved so nothing else ever shifts. Empty when
                  idle; during a gated intro UNLOCK fills it and its 2-row notice floats just above. */}
              <div className="pc-unlock-slot">
                {((sessionState.introActive && sessionState.introUnlockFlow) || sessionState.awaitingGoRelease) && (
                  <>
                    <button
                      type="button"
                      className={`pc-input-btn pc-unlock ${(sessionState.awaitingGoRelease && !sessionState.introActive) ? 'ready' : 'locked'}`}
                      onClick={() => { if (sessionState.awaitingGoRelease && !sessionState.introActive) sendWsMessage('gate_release', {}); }}
                      disabled={!(sessionState.awaitingGoRelease && !sessionState.introActive)}
                      title={(sessionState.awaitingGoRelease && !sessionState.introActive) ? 'Press to UNLOCK inflation' : 'Locked — the intro must finish first'}
                    >UNLOCK</button>
                    <div className="pc-unlock-text">
                      <span>Pump cannot be activated while an intro is playing.</span>
                      <span>Press UNLOCK when the intro completes to allow inflation.</span>
                    </div>
                  </>
                )}
              </div>

              {/* ⚙ menu: text size, scene & pump setup, clear (font − / + live in here now) */}
              <div className="pc-gear-wrap">
                <button type="button" className="pc-input-btn" onClick={() => setShowClearMenu(prev => !prev)} title="Text size, scene & pump setup, clear">⚙</button>
                {showClearMenu && (
                  <>
                    <div className="clear-menu-overlay" onClick={() => setShowClearMenu(false)} />
                    <div className="clear-menu">
                      <div className="clear-menu-header">Text size</div>
                      <div className="clear-menu-font-row">
                        <button type="button" className="clear-menu-font-btn" onClick={decreaseFontSize} disabled={chatFontSize <= 10} title="Decrease font size">−</button>
                        <span className="clear-menu-font-value">{chatFontSize}px</span>
                        <button type="button" className="clear-menu-font-btn" onClick={increaseFontSize} disabled={chatFontSize >= 32} title="Increase font size">+</button>
                      </div>
                      <button className="clear-menu-item" onClick={() => { setShowPumpSetup(true); setShowClearMenu(false); }}>🎭 Scene & pump setup…</button>
                  <button className="clear-menu-item" onClick={() => { setShowMemory(true); setShowClearMenu(false); }}>🧠 Memory…</button>
                      <div className="clear-menu-header">Clear</div>
                      <button className="clear-menu-item" onClick={() => { sendWsMessage('clear_chat', { mode: 'screen' }); setShowClearMenu(false); }}>Screen</button>
                      <button className="clear-menu-item" onClick={() => { sendWsMessage('clear_chat', { mode: 'context' }); setShowClearMenu(false); }}>Context</button>
                    </div>
                  </>
                )}
              </div>
              {/* 6 · NEXT » (+ flashing ✕ = cancel all pending, shown while a gate holds) */}
              {(sessionState.nextGateActive || sessionState.pendingWork) && (
              <button
                type="button"
                className={`pc-input-btn pc-next ${sessionState.nextGateActive ? 'active' : ''}`}
                onClick={() => { if (sessionState.nextGateActive) advanceNext(); }}
                disabled={!sessionState.nextGateActive}
                title={sessionState.nextGateActive ? 'Next — click when you’ve read this message' : 'Something is queued — use ✕ to cancel it'}
              >»</button>
              )}
              {(sessionState.nextGateActive || sessionState.pendingWork || sessionState.actionBusy || !!checkpointChoiceData || !!treeChooseMultiData || !!selectMemberData || !!treePlayerInputData || !!treeMiniGameData) && (
                <button
                  type="button"
                  className="pc-input-btn pc-cancel-pending"
                  onClick={cancelAllPending}
                  title="Cancel all pending actions — aborts every queued tree/sequence and closes their gates and popups"
                >✕</button>
              )}
              {/* 7 · 💬 AUTO */}
              <button
                type="button"
                className={`pc-input-btn pc-reply ${sessionState.autoReply ? 'on' : 'off'}`}
                onClick={() => sendWsMessage('set_auto_reply', { enabled: !sessionState.autoReply })}
                title={sessionState.autoReply ? 'Auto-Reply is ON — the AI replies to every message. Click to turn off.' : 'Auto-Reply is OFF — click to turn on.'}
              >💬 AUTO</button>
            </div>
          </div>
          <div className="chat-input-row" style={{ position: 'relative' }}>
            <div className="input-arrow-buttons">
              <button
                type="button"
                className="arrow-btn"
                onClick={() => {
                  if (messageHistory.length === 0) return;
                  if (historyIndex === -1) {
                    setCurrentDraft(inputValue);
                    setHistoryIndex(messageHistory.length - 1);
                    setInputValue(messageHistory[messageHistory.length - 1]);
                  } else if (historyIndex > 0) {
                    setHistoryIndex(historyIndex - 1);
                    setInputValue(messageHistory[historyIndex - 1]);
                  }
                }}
                disabled={!activeCharacter || messageHistory.length === 0}
                title="Previous message"
              >&#9650;</button>
              <button
                type="button"
                className="arrow-btn"
                onClick={() => {
                  if (historyIndex === -1) {
                    setInputValue('');
                    setCurrentDraft('');
                  } else if (historyIndex < messageHistory.length - 1) {
                    setHistoryIndex(historyIndex + 1);
                    setInputValue(messageHistory[historyIndex + 1]);
                  } else {
                    setHistoryIndex(-1);
                    setInputValue(currentDraft);
                  }
                }}
                disabled={!activeCharacter}
                title="Next message / Clear"
              >&#9660;</button>
            </div>
            <textarea
              ref={chatInputRef}
              className="chat-input-textarea"
              style={{ height: `${inputHeight}px` }}
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                detectMention(e.target.value, e.target.selectionStart);
                if (e.target.value && storyProgressionVisible) {
                  setStoryProgressionVisible(false);
                  setStoryProgressionSuggestions([]);
                }
              }}
              onKeyDown={handleInputKeyDown}
              onPaste={(e) => {
                // Strip newlines from pasted content
                e.preventDefault();
                const pastedText = e.clipboardData.getData('text').replace(/[\r\n]+/g, ' ');
                const cursorPos = e.target.selectionStart;
                const textBefore = inputValue.substring(0, cursorPos);
                const textAfter = inputValue.substring(e.target.selectionEnd);
                setInputValue(textBefore + pastedText + textAfter);
                // Set cursor position after paste
                setTimeout(() => {
                  if (chatInputRef.current) {
                    const newPos = cursorPos + pastedText.length;
                    chatInputRef.current.setSelectionRange(newPos, newPos);
                  }
                }, 0);
              }}
              placeholder={activeCharacter ? `Message ${(activeCharacter.multiChar?.enabled && activeCharacter.multiChar.groupName) || activeCharacter.name}...` : 'Select a character to chat...'}
              disabled={!activeCharacter || isGenerating || isPanelBlocking || sessionLoading}
              rows={3}
            />
            {/* @-mention autocomplete — type '@' to pick a member; forces the next auto-reply to be them. */}
            {mentionMenu && mentionMenu.matches.length > 0 && (
              <div className="mention-menu" style={{ position: 'absolute', bottom: '100%', left: 8, marginBottom: 4, zIndex: 999,
                background: 'var(--surface-color, #2a2a33)', border: '1px solid var(--border-color, #444)', borderRadius: 8, padding: 4, minWidth: 180, maxHeight: 220, overflowY: 'auto', boxShadow: '0 6px 20px rgba(0,0,0,0.4)' }}>
                <div className="section-hint" style={{ padding: '2px 8px 4px' }}>Reply as…</div>
                {mentionMenu.matches.map((m, i) => (
                  <button key={m.id} type="button" onMouseDown={(e) => { e.preventDefault(); pickMention(m); }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 10px', border: 'none', borderRadius: 6,
                      cursor: 'pointer', color: 'inherit', background: i === mentionMenu.hi ? 'var(--accent-color, #6a4caf)' : 'transparent' }}>
                    @{m.name}
                  </button>
                ))}
              </div>
            )}
            {/* Action Buttons Stack */}
            <div className="input-action-stack" style={{ position: 'relative' }}>
              <div className="action-stack-top">
                <button
                  type="button"
                  className={`action-btn impersonate-action-btn ${isGenerating ? 'generating' : ''}`}
                  disabled={!activeCharacter || isPanelBlocking || sessionLoading}
                  onClick={isGenerating ? handleCancelGeneration : () => handleGuidedGenerate('guided_impersonate')}
                  title={isGenerating ? "Cancel generation" : sessionLoading ? "Session starting..." : "Guided Impersonate (continue as you)"}
                >🤖</button>
                <button
                  type="button"
                  className={`action-btn response-action-btn ${isGenerating ? 'generating' : ''}`}
                  disabled={!activeCharacter || isPanelBlocking || sessionLoading}
                  onClick={isGenerating ? handleCancelGeneration : (isGroupCard ? () => setMemberPicker({ action: 'guided' }) : () => handleGuidedGenerate('guided'))}
                  title={isGenerating ? "Cancel generation" : sessionLoading ? "Session starting..." : (isGroupCard ? "Guided Response — pick a member" : "Guided Response (AI continues)")}
                >🤖</button>
              </div>
              <div className="action-stack-bottom">
                <button
                  type="submit"
                  className="action-btn send-persona-btn"
                  disabled={!activeCharacter || !inputValue.trim() || isGenerating || isPanelBlocking || sessionLoading}
                  title="Send as Persona"
                >↖</button>
                {/* "Send as Character" is meaningless for Instructors (simple speak/instruct) */}
                {!isInstructor(activeCharacter) && (
                <button
                  type="button"
                  className="action-btn send-character-btn"
                  disabled={!activeCharacter || !inputValue.trim() || isGenerating || isPanelBlocking || sessionLoading}
                  onClick={isIndividualGroup ? () => setMemberPicker({ action: 'sendAs' }) : () => handleSendAsCharacter()}
                  title={isIndividualGroup ? "Send as Character — pick a member" : "Send as Character"}
                >↖</button>
                )}
              </div>
              {/* Member picker (group Individual-Responses mode) — pick who generates / sends. */}
              {memberPicker && (memberPicker.action === 'guided' ? isGroupCard : isIndividualGroup) && (
                <>
                  <div className="member-picker-overlay" onClick={() => setMemberPicker(null)}
                    style={{ position: 'fixed', inset: 0, zIndex: 998 }} />
                  <div className="member-picker-panel" style={{ position: 'absolute', bottom: '100%', right: 0, marginBottom: 6, zIndex: 999,
                    background: 'var(--surface-color, #2a2a33)', border: '1px solid var(--border-color, #444)', borderRadius: 8, padding: 6, minWidth: 160, boxShadow: '0 6px 20px rgba(0,0,0,0.4)' }}>
                    <div className="section-hint" style={{ padding: '2px 6px 6px' }}>
                      {memberPicker.action === 'guided' ? 'Generate a reply as…' : 'Send as…'}
                    </div>
                    {/* Force a COMBINED (whole-group) response even in Individual Responses mode. */}
                    <button type="button" onClick={() => runMemberPick(null)}
                      style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 10px', border: 'none',
                        borderRadius: 6, cursor: 'pointer', background: 'transparent', color: 'inherit', fontWeight: 600, borderBottom: '1px solid var(--border-color, #444)' }}
                      title="All members reply together in one combined group message">
                      👥 Combined (whole group)
                    </button>
                    {(activeCharacter.multiChar.characters || []).map(m => {
                      const muted = (sessionState.mutedMembers || []).includes(m.id);
                      return (
                        <button key={m.id} type="button" disabled={!m.name}
                          onClick={() => runMemberPick(m.id)}
                          style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 10px', border: 'none',
                            borderRadius: 6, cursor: m.name ? 'pointer' : 'default', background: 'transparent', color: 'inherit',
                            opacity: muted ? 0.6 : 1 }}
                          title={muted ? `${m.name} is muted (won't auto-reply) — you can still act as them manually` : ''}>
                          {m.name || '(unnamed)'}{muted ? ' 🔇' : ''}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
          {/* Bottom band mirroring the E-STOP band above the textbox — overlays the running pump
              timer text (visible on desktop AND mobile). Empty (just padding) when no pump runs. */}
          <div className="input-pump-timer-row">
            {/* Phase 2 (mobile): capacity readout + balloon toggle + pump timer live here in the bottom
                padding. The timer slot always reserves width for the longest string ("Intro - Pump
                Locked Off") so nothing shifts. */}
            <div className="mobile-pump-band mobile-only">
              {/* Capacity gauge — the SAME StatusBadges instance as before, now in-flow. Its gauge is
                  restyled (mobile CSS) to a rectangle % chip (green→red), and clicking it still opens
                  the capacity slider + auto-capacity tracker toggle. */}
              <div className="mobile-header-badges">
                <StatusBadges
                  selectedEmotion={sessionState.emotion || 'neutral'}
                  onEmotionChange={(emotion) => {
                    setSessionState(prev => ({ ...prev, emotion }));
                    sendWsMessage('update_emotion', { emotion });
                  }}
                  selectedPainLevel={typeof sessionState.pain === 'number' ? sessionState.pain : 0}
                  onPainLevelChange={(level) => {
                    setSessionState(prev => ({ ...prev, pain: level }));
                    sendWsMessage('update_pain', { pain: level });
                  }}
                  capacity={sessionState.capacity || 0}
                  volumeText={ccText(sessionState.capacity, playerMaxCc)}
                  onCapacityChange={(cap) => {
                    setSessionState(prev => ({ ...prev, capacity: cap }));
                    sendWsMessage('update_capacity', { capacity: cap });
                  }}
                  capacityModifier={settings?.globalCharacterControls?.autoCapacityMultiplier || sessionState.capacityModifier || 1.0}
                  onCapacityModifierChange={(mod) => {
                    sendWsMessage('update_capacity_modifier', { capacityModifier: mod });
                  }}
                  personaName={activePersona?.displayName}
                  useAutoCapacity={settings?.globalCharacterControls?.useAutoCapacity ?? true}
                  onToggleAutoCapacity={(enabled) => sendWsMessage('update_auto_capacity', { enabled })}
                  hidePainEmotion={true}
                  showPainMini
                  multichar={!!activeCharacter?.multiChar?.enabled}
                />
              </div>
              {/* Balloon = the pump button. MANUAL mode (bulb/bike): each tap pumps. AUTOMATIC mode:
                  toggles the primary pump on/off. */}
              <button
                type="button"
                className={`mobile-pump-toggle ${primaryPumpRunning ? 'running' : ''}`}
                onClick={() => {
                  if (sessionState.pumpInit === 'manual') sendWsMessage('manual_pump', {});
                  else sendWsMessage(primaryPumpRunning ? 'primary_pump_off' : 'primary_pump_on', {});
                }}
                title={sessionState.pumpInit === 'manual'
                  ? `Pump (${sessionState.pumpType || 'manual'}) — tap to pump`
                  : (primaryPumpRunning ? 'Primary pump running — tap to stop' : 'Tap to start the primary pump')}
                aria-label="Pump"
              >🎈</button>
              {/* UNLOCK overlay — covers the chip + balloon while inflation is gated by the intro. Disabled
                  (dim) until the intro's actions finish, then lights up green; tapping it releases the gate
                  and the overlay vanishes, revealing the chip + pump button. */}
              {((sessionState.introActive && sessionState.introUnlockFlow) || sessionState.awaitingGoRelease) && (
                <button
                  type="button"
                  className={`mobile-unlock-overlay ${(sessionState.awaitingGoRelease && !sessionState.introActive) ? 'ready' : 'locked'}`}
                  onClick={() => { if (sessionState.awaitingGoRelease && !sessionState.introActive) sendWsMessage('gate_release', {}); }}
                  disabled={!(sessionState.awaitingGoRelease && !sessionState.introActive)}
                  title={(sessionState.awaitingGoRelease && !sessionState.introActive) ? 'Tap to UNLOCK inflation' : 'Locked — the intro must finish first'}
                >UNLOCK</button>
              )}
            </div>
            {/* Pump timer / intro-lock — a FLEXIBLE middle slot (shrinks; never pushes P/C off-row). */}
            <span className="mobile-pump-timer-slot mobile-only">
              {sessionState.introActive ? (
                <span className="pump-intro-lock">{sessionState.introUnlockFlow ? 'Press Unlock to Allow Pump Activation' : 'Intro playing…'}</span>
              ) : primaryPumpStatus ? (
                <PumpStatusItem key={primaryPumpKey} deviceIp={primaryPumpKey} status={primaryPumpStatus} />
              ) : null}
            </span>
            {/* Desktop: the duplicate pump timer (now shown in the left column) and the >> / Auto-Reply
                buttons (now in the top input row) were removed; the bottom band is squashed on desktop. */}
            {/* Phase 2 (mobile): P/C drawer toggles sit here in the bottom padding, right-aligned under
                the Send-As arrow column — same action-btn style/size, P green / C red. */}
            <div className="mobile-pc-row mobile-only">
              <button
                type="button"
                className="action-btn pc-persona-btn"
                onClick={() => setLeftDrawerOpen(!leftDrawerOpen)}
                aria-label="Toggle persona panel"
                title="Persona"
              >P</button>
              <button
                type="button"
                className="action-btn pc-character-btn"
                onClick={() => setRightDrawerOpen(!rightDrawerOpen)}
                aria-label="Toggle character panel"
                title="Character"
              >C</button>
            </div>
          </div>
        </form>
      </div>

      {/* Right Sidebar - Character */}
      <div className={`chat-sidebar chat-sidebar-right ${rightDrawerOpen ? 'drawer-open' : ''}`}>
        {/* Character Portrait */}
        <div className={`entity-portrait-large ${characterHidden ? 'portrait-hidden' : ''}`}>
          <PortraitDisplay
            portrait={(selectedMember && selectedMember.portrait) ? { idle: selectedMember.portrait, idleType: 'image' } : characterPortraitData}
            alt={selectedMember ? selectedMember.name : activeCharacter?.name}
          />
          {/* Group member-cycling arrows (upper-left) — pick whose portrait/name shows */}
          {isGroupCard && (
            <div className={`multichar-cycle-overlay ${activeCharacter?.isPumpable ? 'has-gauge' : ''}`}>
              <button type="button" className="multichar-cycle-arrow"
                onClick={(e) => { e.stopPropagation(); cycleDisplayMember(-1); }} title="Previous member">‹</button>
              <span className="multichar-cycle-name">{selectedMember?.name || 'Character'}</span>
              <button type="button" className="multichar-cycle-arrow"
                onClick={(e) => { e.stopPropagation(); cycleDisplayMember(1); }} title="Next member">›</button>
            </div>
          )}
          {/* Multichar speak/mute overlay — stacked member names; click the bubble to mute */}
          {activeCharacter?.multiChar?.enabled && (activeCharacter.multiChar.characters || []).length > 0 && (
            <div className="multichar-mute-overlay">
              {activeCharacter.multiChar.characters.map((m, memberIdx) => {
                const muted = (sessionState.mutedMembers || []).includes(m.id);
                // Base member (0) rides the card-level characterCapacity; others get their own value.
                const isBaseMember = memberIdx === 0;
                const memberCap = isBaseMember
                  ? (sessionState.characterCapacity || 0)
                  : (sessionState.memberCapacities?.[m.id] || 0);
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={`multichar-mute-chip ${muted ? 'muted' : ''}`}
                    onClick={() => toggleMemberMute(m.id, !muted)}
                    title={muted ? `${m.name} is silent — click to let them speak` : `${m.name} can speak — click to silence`}
                  >
                    <span className="multichar-mute-name">{m.name || 'Character'}</span>
                    <span className="multichar-mute-bubble">{muted ? '🚫' : '💬'}</span>
                    {m.isPumpable && (
                      <MemberCapacityGauge
                        name={m.name || 'Character'}
                        capacity={memberCap}
                        volumeText={ccText(memberCap, maxVolumeFor(activeCharacter, m, isBaseMember))}
                      />
                    )}
                    {m.isPumpable && (
                      <span role="button" tabIndex={0}
                        className={`multichar-pump-chip ${(sessionState.pumpReady?.members || {})[m.id] ? 'pump-ready' : ''}`}
                        onClick={(e) => { e.stopPropagation(); setPumpReady('member', m.id, !((sessionState.pumpReady?.members || {})[m.id])); }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setPumpReady('member', m.id, !((sessionState.pumpReady?.members || {})[m.id])); } }}
                        title={(sessionState.pumpReady?.members || {})[m.id] ? `${m.name} pump connected — click to disconnect` : `${m.name} not pump-connected — click to connect`}>
                        🔃
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {/* Visibility toggle */}
          <button
            className={`portrait-visibility-toggle ${characterHidden ? 'hidden' : ''}`}
            onClick={toggleCharacterHidden}
            title={characterHidden ? 'Show portrait' : 'Hide portrait'}
          >
            {characterHidden ? '👁' : '👁'}
          </button>
          {/* Pump-ready toggle (bottom-right) — single pumpable character; defaults OFF (enable manually) */}
          {activeCharacter?.isPumpable && !activeCharacter?.multiChar?.enabled && (
            <button
              className={`portrait-pump-toggle ${(sessionState.pumpReady?.character ?? false) ? 'pump-ready' : ''}`}
              onClick={() => setPumpReady('character', activeCharacter?.id, !(sessionState.pumpReady?.character ?? false))}
              title={(sessionState.pumpReady?.character ?? false) ? 'Pump connected — click to disconnect' : 'Not pump-connected — click to connect (AI may inflate them)'}
            >🔃</button>
          )}
          {/* Character Capacity Gauge + Pain Emoji - top left of portrait (display-only; adjust via the auto-pump row gauge) */}
          {activeCharacter?.isPumpable && (
            <div
              className="char-inflate-overlay"
              title="Set capacity from the gauge in the auto-pump row above the chat"
            >
              <div className="char-capacity-gauge">
                <div className="char-gauge-bg"></div>
                <div
                  className="char-gauge-needle"
                  style={{ '--capacity': Math.min(sessionState.characterCapacity || 0, 100) }}
                ></div>
                <div className="char-gauge-center"></div>
                <span className="char-gauge-value">{sessionState.characterCapacity || 0}%</span>
              </div>
              {(() => {
                const vt = ccText(sessionState.characterCapacity, maxVolumeFor(activeCharacter, activeCharacter?.multiChar?.characters?.[0], true));
                return vt ? <span className="char-gauge-volume" title="Mock volume (capacity × Volume at 100%)">{vt}</span> : null;
              })()}
              <span className="char-pain-emoji">
                {(() => {
                  const cap = sessionState.characterCapacity || 0;
                  const painLevel = Math.min(10, Math.floor(cap / 10));
                  const emojis = ['\u{1F60A}', '\u{1F642}', '\u{1F610}', '\u{1F615}', '\u{1F61F}', '\u{1F623}', '\u{1F62B}', '\u{1F616}', '\u{1F62D}', '\u{1F92E}', '\u{1F635}'];
                  return emojis[painLevel];
                })()}
              </span>
            </div>
          )}
          {/* Character Pump Toggle Button - top center of portrait, right of gauge */}
          {activeCharacter?.isPumpable && (
            <button
              className={`char-pump-toggle ${sessionState.characterInflating ? 'pump-on' : 'pump-off'}`}
              onClick={(e) => {
                e.stopPropagation();
                if (sessionState.characterInflating) {
                  sendWsMessage('character_inflate_stop', {});
                } else {
                  sendWsMessage('character_inflate_start', {});
                }
              }}
            >
              PUMP: {sessionState.characterInflating ? 'ON' : 'OFF'}
            </button>
          )}
          {/* AI Pump Timer Overlay - bottom left of portrait */}
          {activeCharacter?.isPumpable && sessionState.characterInflating && (
            <div className="char-pump-timer-overlay">
              <div className="char-pump-timer-icon">&#9202;</div>
              <div className="char-pump-timer-value">
                {(() => {
                  const secs = sessionState.characterInflateElapsed || 0;
                  const m = Math.floor(secs / 60);
                  const s = secs % 60;
                  return m > 0 ? `${m}:${s.toString().padStart(2, '0')}` : `${s}s`;
                })()}
              </div>
            </div>
          )}
          {/* Frame overlay to match persona portrait */}
          <div className="status-badges-overlay">
            <div className="metallic-frame">
              <div className="frame-left"></div>
              <div className="frame-right"></div>
              <div className="frame-top">
                {(selectedMember?.name || activeCharacter?.name) && <span className="frame-name character-name">{selectedMember?.name || activeCharacter?.name}</span>}
              </div>
            </div>
            {/* Session Info Panel */}
            <div className="session-info-panel">
              <div className="session-info-item story-name">
                Story: {activeCharacter?.stories?.find(s => s.id === activeCharacter?.activeStoryId)?.name || 'Default'}
              </div>
              <ul className="session-info-list">
                <li>{controlMode === 'interactive' ? 'Interactive Mode' : 'Simulated Mode'}</li>
                {isLlmConfigured() && (() => {
                  const detectedModel = settings?.llm?.detectedModelName;
                  const activeProfile = connectionProfiles?.find(p => p.id === settings?.llm?.activeProfileId);
                  const profileName = activeProfile?.name || (settings?.llm?.endpointStandard === 'openrouter' ? 'OpenRouter' : 'Connected');
                  return <li>LLM: {detectedModel || profileName}</li>;
                })()}
                {!sessionState.autoReply && <li>Auto-Reply Off</li>}
                {(() => {
                  const charFlows = sessionState?.flowAssignments?.characters?.[activeCharacter?.id]?.length || 0;
                  const personaFlows = sessionState?.flowAssignments?.personas?.[activePersona?.id]?.length || 0;
                  const globalFlows = sessionState?.flowAssignments?.global?.length || 0;
                  const totalFlows = charFlows + personaFlows + globalFlows;
                  return totalFlows > 0 ? <li>{totalFlows} Flows Active</li> : null;
                })()}
                <li>Auto-Capacity {settings?.globalCharacterControls?.useAutoCapacity ? 'ON' : 'OFF'}</li>
                {settings?.globalCharacterControls?.allowOverInflation && <li>Over-Inflate Allowed</li>}
                {!(settings?.globalCharacterControls?.hidePlayerBurstFromDetails ?? true) && (!settings?.globalCharacterControls?.allowOverInflation || settings?.globalCharacterControls?.enableAutoPopRoleplay) && (
                  <li>Auto-Pop @ {effectivePopThreshold}%</li>
                )}
                <li>LLM Device Control {settings?.globalCharacterControls?.allowLlmDeviceControl ? 'ON' : 'OFF'}</li>
              </ul>
              {activeCharacter?.isPumpable && (
                <div className="char-pumpable-info">
                  <div className="char-pumpable-header">PUMPABLE</div>
                  {!(activeCharacter.hideCharBurstFromDetails ?? true) && (
                    <ul className="session-info-list char-pumpable-list">
                      <li>Auto-Pop @ {activeCharacter.charBurstPercent || 100}%</li>
                    </ul>
                  )}
                </div>
              )}
            </div>
            <div className="character-bottom-bar">
              <button
                className={`frame-btn ${devicesExpanded ? 'active' : ''}`}
                onClick={() => {
                  if (devicesExpanded) {
                    setDevicesExpanded(false);
                  } else {
                    setActionsExpanded(false);
                    setDevicesExpanded(true);
                  }
                }}
              >
                Devices
              </button>
              <button
                className={`frame-btn ${actionsExpanded ? 'active' : ''}`}
                onClick={() => {
                  if (actionsExpanded) {
                    setActionsExpanded(false);
                  } else {
                    setDevicesExpanded(false);
                    setActionsExpanded(true);
                  }
                }}
              >
                Actions
              </button>
            </div>

            {/* Sliding panels */}
            <div className={`character-panel devices-panel ${devicesExpanded ? 'expanded' : ''}`}>
              <div className="panel-content">
                {/* Device Access toggle */}
                {(() => {
                  const activeStory = activeCharacter?.stories?.find(s => s.id === activeCharacter?.activeStoryId) || activeCharacter?.stories?.[0];
                  const globalEnabled = settings?.globalCharacterControls?.allowLlmDeviceControl;
                  const storyEnabled = activeStory?.allowLlmDeviceAccess !== false; // undefined = enforced ON — display must match enforcement
                  const gateBlocked = !sessionState?.preInflationGateMet;

                  const handleToggleDeviceAccess = async () => {
                    if (!activeCharacter || !activeStory) return;
                    const updatedStories = activeCharacter.stories.map(s =>
                      s.id === activeStory.id ? { ...s, allowLlmDeviceAccess: !storyEnabled } : s
                    );
                    try {
                      await api.updateCharacter(activeCharacter.id, { stories: updatedStories });
                    } catch (e) {
                      console.error('Failed to toggle device access:', e);
                    }
                  };

                  return (
                    <div className="device-access-toggle">
                      <label className="toggle-switch">
                        <input
                          type="checkbox"
                          checked={storyEnabled && globalEnabled}
                          onChange={handleToggleDeviceAccess}
                          disabled={!globalEnabled}
                        />
                        <span className="toggle-slider"></span>
                      </label>
                      <span className="device-access-label">
                        {globalEnabled ? 'Device Access' : 'Device Access (global off)'}
                      </span>
                      {gateBlocked && (
                        <span className="device-access-gated">Checkpoint Gated</span>
                      )}
                    </div>
                  );
                })()}
                {devices && devices.length > 0 ? (
                  <div className="panel-device-list">
                    {devices.map((device, idx) => {
                      const deviceKey = device.childId ? `${device.ip}:${device.childId}` : (device.deviceId || device.ip);
                      const deviceState = polledDeviceStates[deviceKey];
                      return (
                        <div key={idx} className="panel-device-item">
                          <span className={`panel-device-indicator ${deviceState?.state || 'unknown'}`}></span>
                          <span className="panel-device-name">{device.label || device.name}</span>
                          <div className="panel-device-controls">
                            <button className="device-ctrl-btn" onClick={() => handleManualDeviceOn(device)}>On</button>
                            <button className="device-ctrl-btn" onClick={() => handleManualDeviceOff(device)}>Off</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="panel-empty">No devices configured</p>
                )}
              </div>
            </div>

            <div className={`character-panel actions-panel ${actionsExpanded ? 'expanded' : ''}`}>
              <div className="panel-content">
                {(() => {
                  // Filter buttons to only show those with actions linked to assigned flows
                  // Use sessionState.flowAssignments which is updated in real-time via WebSocket
                  // Fallback to active story's flows (flows are stored at story level, not character level)
                  const activeStory = activeCharacter?.stories?.find(s => s.id === activeCharacter?.activeStoryId) || activeCharacter?.stories?.[0];
                  const storyFlows = activeStory?.assignedFlows || activeCharacter?.assignedFlows || [];
                  const assignedFlows = sessionState?.flowAssignments?.characters?.[activeCharacter?.id] || storyFlows;
                  const filteredButtons = (activeCharacter?.buttons || []).filter(button => {
                    // If button has no actions, show it
                    if (!button.actions || button.actions.length === 0) return true;
                    // Check if any action references a flow - if so, only show if that flow is assigned
                    // Action types: 'trigger_flow' or 'link_to_flow'
                    const flowActions = button.actions.filter(a =>
                      (a.type === 'trigger_flow' || a.type === 'link_to_flow') && a.config?.flowId
                    );
                    if (flowActions.length === 0) return true; // No flow actions, show button
                    // Only show if at least one flow action references an assigned flow
                    return flowActions.some(a => assignedFlows.includes(a.config.flowId));
                  });

                  // Buttons are locked while ANYTHING is mid-flight: a generation (player OR a
                  // button/trigger-driven one via sessionState.isGenerating), a WAIT/gate (">>" next,
                  // await input/pump, Fire% capacity hold), or an open interactive modal (minigame /
                  // choice / input). Prevents overlapping fires while a button's own tree is running.
                  const actionsBusy = isGenerating || sessionState.isGenerating
                    || sessionState.actionBusy
                    || sessionState.nextGateActive || !!sessionState.awaitState || !!sessionState.capacityGate
                    || !!treeMiniGameData || !!checkpointChoiceData || !!selectMemberData || !!treePlayerInputData;
                  const isDisabled = sessionLoading || actionsBusy;
                  const totalPages = Math.ceil(filteredButtons.length / ACTIONS_PER_PAGE);
                  const currentPageButtons = filteredButtons.slice(
                    actionPage * ACTIONS_PER_PAGE,
                    (actionPage + 1) * ACTIONS_PER_PAGE
                  );

                  return filteredButtons.length > 0 ? (
                    <>
                      <div className="panel-actions-grid">
                        {currentPageButtons.map((button, idx) => (
                          <button
                            key={idx}
                            className={`panel-action-btn ${isDisabled ? 'disabled' : ''}`}
                            onClick={() => !isDisabled && handleExecuteButton(button)}
                            disabled={isDisabled}
                            title={sessionLoading ? 'Session starting...' : actionsBusy ? 'Please wait…' : button.name}
                          >
                            {button.name}
                          </button>
                        ))}
                      </div>
                      {totalPages > 1 && (
                        <div className="actions-pagination">
                          <button
                            className="pagination-arrow pagination-prev"
                            onClick={() => setActionPage(p => Math.max(0, p - 1))}
                            disabled={actionPage === 0}
                          >
                            ◀
                          </button>
                          <span className="pagination-info">{actionPage + 1} / {totalPages}</span>
                          <button
                            className="pagination-arrow pagination-next"
                            onClick={() => setActionPage(p => Math.min(totalPages - 1, p + 1))}
                            disabled={actionPage >= totalPages - 1}
                          >
                            ▶
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="panel-empty">No actions configured</p>
                  );
                })()}
              </div>
            </div>
          </div>
        </div>

      </div>

      {/* Mobile drawer toggle buttons (hidden on desktop via CSS) */}
      <div className="mobile-drawer-toggles">
        <button
          className="mobile-drawer-toggle left-toggle"
          onClick={() => setLeftDrawerOpen(!leftDrawerOpen)}
          aria-label="Toggle player panel"
        >
          ☰
        </button>
        <button
          className="mobile-drawer-toggle right-toggle"
          onClick={() => setRightDrawerOpen(!rightDrawerOpen)}
          aria-label="Toggle control panel"
        >
          ⚙
        </button>
      </div>

      {/* Constant Reminder Modal */}
      <ConstantReminderModal
        isOpen={showReminderModal}
        onClose={() => setShowReminderModal(false)}
        onSave={handleSaveReminder}
        reminder={editingReminder}
      />

      {/* Quick Text Add Modal */}
      {showQuickAddModal && (
        <div className="modal-overlay" onClick={() => setShowQuickAddModal(false)}>
          <div className="modal quick-text-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Add Quick Text</h3>
              <button className="modal-close" onClick={() => setShowQuickAddModal(false)}>×</button>
            </div>
            <div className="modal-body">
              <input
                type="text"
                value={newQuickText}
                onChange={(e) => setNewQuickText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddQuickText()}
                placeholder="Enter quick text..."
                autoFocus
              />
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => { setShowQuickAddModal(false); setNewQuickText(''); }}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleAddQuickText} disabled={!newQuickText.trim()}>
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Text Manage Modal */}
      {showQuickManageModal && (
        <div className="modal-overlay" onClick={() => { setShowQuickManageModal(false); setEditingQuickText(null); setNewQuickText(''); }}>
          <div className="modal quick-text-manage-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Manage Quick Texts</h3>
              <button className="modal-close" onClick={() => { setShowQuickManageModal(false); setEditingQuickText(null); setNewQuickText(''); }}>×</button>
            </div>
            <div className="modal-body">
              {quickTexts.length === 0 ? (
                <p className="text-muted">No quick texts yet. Add one to get started.</p>
              ) : (
                <div className="quick-text-list">
                  {quickTexts.map(qt => (
                    <div key={qt.id} className="quick-text-item">
                      {editingQuickText?.id === qt.id ? (
                        <div className="quick-text-edit-row">
                          <input
                            type="text"
                            value={newQuickText}
                            onChange={(e) => setNewQuickText(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && handleSaveEditQuickText()}
                            autoFocus
                          />
                          <button className="btn btn-sm btn-primary" onClick={handleSaveEditQuickText}>Save</button>
                          <button className="btn btn-sm btn-secondary" onClick={handleCancelEditQuickText}>Cancel</button>
                        </div>
                      ) : (
                        <>
                          <span className="quick-text-content">{qt.text}</span>
                          <div className="quick-text-actions">
                            <button className="btn-icon-small" onClick={() => handleEditQuickText(qt)} title="Edit">✏️</button>
                            <button className="btn-icon-small" onClick={() => handleDeleteQuickText(qt.id)} title="Delete">🗑️</button>
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-primary"
                onClick={() => { setShowQuickManageModal(false); setShowQuickAddModal(true); }}
              >
                + Add New
              </button>
              <button className="btn btn-secondary" onClick={() => { setShowQuickManageModal(false); setEditingQuickText(null); setNewQuickText(''); }}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Session Modal */}
      {showMobileSessionModal && (
        <div className="modal-overlay" onClick={() => setShowMobileSessionModal(false)}>
          <div className="modal mobile-session-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Session</h3>
              <button className="modal-close" onClick={() => setShowMobileSessionModal(false)}>×</button>
            </div>
            <div className="modal-body mobile-session-buttons">
              <button
                className="btn btn-secondary"
                onClick={() => { setShowMobileSessionModal(false); window.dispatchEvent(new Event('mobile-new-session')); }}
              >
                New
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => { setShowMobileSessionModal(false); window.dispatchEvent(new Event('mobile-load-session')); }}
              >
                Load
              </button>
              <button
                className="btn btn-primary"
                onClick={() => { setShowMobileSessionModal(false); window.dispatchEvent(new Event('mobile-save-session')); }}
              >
                Save
              </button>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowMobileSessionModal(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}


    </div>
  );
}

export default Chat;
