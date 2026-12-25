import React, { useState, useEffect } from 'react';
import { Navigate, Routes, Route, useLocation } from 'react-router-dom';
import NewsModal from './components/NewsModal';
import { useApp } from './context/AppContext';
import { useError } from './context/ErrorContext';
import Chat from './pages/Chat';
// Code-split every non-Chat page (audit C3): Chat is the app; the rest load on first visit,
// which cuts the main bundle for the page people actually sit in.
const Settings = React.lazy(() => import('./pages/Settings'));
const MiniGames = React.lazy(() => import('./pages/MiniGames'));
const ZonePlay = React.lazy(() => import('./pages/ZonePlay'));
const Dictionary = React.lazy(() => import('./pages/Dictionary'));
const Help = React.lazy(() => import('./pages/Help'));
const CharactersPersonas = React.lazy(() => import('./pages/CharactersPersonas'));
const Campaigns = React.lazy(() => import('./pages/Campaigns'));
const MediaAlbum = React.lazy(() => import('./pages/MediaAlbum'));
const Triggers = React.lazy(() => import('./pages/Triggers'));
import HamburgerMenu from './components/HamburgerMenu';
import AutoPumpHeader from './components/AutoPumpHeader';
import HelpPanel from './components/HelpPanel';
import SaveSessionModal from './components/modals/SaveSessionModal';
import LoadSessionModal from './components/modals/LoadSessionModal';
import { EMOTIONS } from './constants/stateValues';
import { API_BASE } from './config';
import './styles/App.css';
import './styles/mobile.css';

const TERMS_OF_SERVICE = `# SwellDreams - Terms of Service

**Effective Date: January 2026**

## 1. Acceptance of Terms

By accessing or using the SwellDreams application ("the Service") provided by Airegasm.com, you acknowledge that you have read, understood, and agree to be bound by these Terms of Service. If you do not agree to these terms, you must not use the Service.

## 2. Disclaimer of Liability

**Airegasm.com, its owners, operators, affiliates, and partners are not liable for any injury, harm, death, or damage of any kind** resulting from the irresponsible, unsafe, uneducated, negligent, or ignorant use of the SwellDreams application or any associated equipment, devices, or practices.

## 3. Assumption of Risk

You acknowledge and accept that body inflation activities carry inherent risks, including but not limited to physical injury, discomfort, or other adverse effects. By using this Service, you voluntarily assume all risks associated with such activities.

## 4. User Responsibility

The burden of responsible usage rests solely on the willing participants. Users are expected to:

- Educate themselves on safe practices before engaging in any inflation activities
- Use appropriate equipment that is designed and rated for such purposes
- Never exceed safe pressure limits or durations
- Immediately stop any activity that causes pain, discomfort, or distress
- Consult with medical professionals if they have any health concerns
- Never engage in activities while impaired by alcohol, drugs, or medication
- Ensure all participants are consenting adults

## 5. Safety Warning

**The EMERGENCY STOP button in this software should NOT be relied upon as your primary safety mechanism.** You should ALWAYS have a hardware disconnect (such as an inline shutoff valve or power disconnect) within arm's reach at all times during use. Software can fail, freeze, or experience delays - only a physical hardware disconnect provides reliable immediate safety.

## 6. Prohibited Conduct

Airegasm.com does not condone, support, or encourage any act that may cause bodily harm, injury, or death. The Service is intended for use by educated, responsible adults who understand the risks involved and take appropriate precautions.

## 7. No Medical Advice

The Service does not provide medical advice. Any information provided is for educational and entertainment purposes only. Always consult with qualified healthcare professionals regarding any health-related questions or concerns.

## 8. Indemnification

You agree to indemnify, defend, and hold harmless Airegasm.com and its owners, operators, employees, and affiliates from any claims, damages, losses, or expenses arising from your use of the Service or violation of these Terms.

## 9. Age Requirement

You must be at least 18 years of age (or the age of majority in your jurisdiction) to use this Service. By using the Service, you represent and warrant that you meet this requirement.

## 10. Modifications

Airegasm.com reserves the right to modify these Terms at any time. Continued use of the Service after any changes constitutes acceptance of the modified Terms.

## 11. Governing Law

These Terms shall be governed by and construed in accordance with applicable laws, without regard to conflict of law principles.

---

**BY USING SWELLDREAMS, YOU ACKNOWLEDGE THAT YOU HAVE READ, UNDERSTOOD, AND AGREE TO BE BOUND BY THESE TERMS OF SERVICE AND ACCEPT FULL RESPONSIBILITY FOR YOUR ACTIONS AND SAFETY.**`;

function App() {
  const location = useLocation();
  const isModalOpen = location.pathname !== '/';
  const { connected, api, controlMode, settings, messages, characters, personas, sessionState, startNewSession, sendWsMessage, onChatPage } = useApp();
  const { showError, showWarning, showSuccess } = useError();
  const [stopping, setStopping] = useState(false);
  const [showTOS, setShowTOS] = useState(false);
  const [connectionProfiles, setConnectionProfiles] = useState([]);

  // Load and apply skin on startup
  useEffect(() => {
    fetch(`${API_BASE}/api/display-settings`).then(r => r.json()).then(data => {
      const skin = data?.skins?.find(s => s.id === data.activeSkinId) || data?.skins?.[0];
      if (skin && skin.id !== 'swelldreams-default') {
        const root = document.documentElement;
        root.style.setProperty('--skin-player-outline', skin.playerOutlineColor || '#00ff88');
        root.style.setProperty('--skin-player-bg', skin.playerBubbleBg || 'rgba(31, 41, 55, 0.75)');
        root.style.setProperty('--skin-player-text', skin.playerTextColor || '#f3f4f6');
        root.style.setProperty('--skin-player-font', skin.playerFont || 'inherit');
        root.style.setProperty('--skin-char-outline', skin.charOutlineColor || '#ff6b6b');
        root.style.setProperty('--skin-char-bg', skin.charBubbleBg || 'rgba(22, 33, 62, 0.75)');
        root.style.setProperty('--skin-char-text', skin.charTextColor || '#ffffff');
        root.style.setProperty('--skin-char-font', skin.charFont || 'inherit');
        root.style.setProperty('--skin-system-outline', skin.systemOutlineColor || 'rgba(100, 149, 237, 0.5)');
        root.style.setProperty('--skin-system-bg', skin.systemBubbleBg || 'rgba(30, 60, 114, 0.85)');
        root.style.setProperty('--skin-system-text', skin.systemTextColor || 'rgba(200, 220, 255, 0.95)');
        root.style.setProperty('--skin-system-font', skin.systemFont || 'inherit');
        root.style.setProperty('--skin-header', skin.uiHeaderColor || 'linear-gradient(180deg, #1e2a4a 0%, #16213e 40%, #0d1526 100%)');
        root.style.setProperty('--skin-tab', skin.uiTabColor || 'linear-gradient(180deg, #2a2d31 0%, #1a1c1f 100%)');
        if (skin.backgroundImage) root.style.setProperty('--skin-chat-bg', `url("${skin.backgroundImage}")`);
        if (skin.uiModalBgImage) root.style.setProperty('--skin-modal-bg', `url("${skin.uiModalBgImage}")`);
        if (skin.inputBoxBg) root.style.setProperty('--skin-input-bg', skin.inputBoxBg);
        if (skin.inputBoxFont) root.style.setProperty('--skin-input-font', skin.inputBoxFont);
        if (skin.inputBoxTextColor) root.style.setProperty('--skin-input-text', skin.inputBoxTextColor);
        if (skin.inputBoxFontSize) root.style.setProperty('--skin-input-font-size', skin.inputBoxFontSize + 'px');
        if (skin.inputButtonFaceColor) root.style.setProperty('--skin-btn-face', skin.inputButtonFaceColor);
        if (skin.historyArrowColor) root.style.setProperty('--skin-arrow-color', skin.historyArrowColor);
        if (skin.frameBtnFaceColor) root.style.setProperty('--skin-frame-btn-face', skin.frameBtnFaceColor);
        if (skin.frameBtnTextColor) root.style.setProperty('--skin-frame-btn-text', skin.frameBtnTextColor);
        if (skin.charActionMenuBg) root.style.setProperty('--skin-char-action-menu-bg', skin.charActionMenuBg);
        if (skin.charActionBtnFace) root.style.setProperty('--skin-char-action-btn-face', skin.charActionBtnFace);
        if (skin.charActionBtnText) root.style.setProperty('--skin-char-action-btn-text', skin.charActionBtnText);
        if (skin.personaActionMenuBg) root.style.setProperty('--skin-persona-action-menu-bg', skin.personaActionMenuBg);
        if (skin.personaActionBtnFace) root.style.setProperty('--skin-persona-action-btn-face', skin.personaActionBtnFace);
        if (skin.personaActionBtnText) root.style.setProperty('--skin-persona-action-btn-text', skin.personaActionBtnText);
        if (skin.leftSidebarBg) root.style.setProperty('--skin-left-sidebar-bg', skin.leftSidebarBg);
        root.style.setProperty('--skin-left-sidebar-img', skin.leftSidebarBgImage ? `url("${skin.leftSidebarBgImage}")` : 'none');
        if (skin.rightSidebarBg) root.style.setProperty('--skin-right-sidebar-bg', skin.rightSidebarBg);
        root.style.setProperty('--skin-right-sidebar-img', skin.rightSidebarBgImage ? `url("${skin.rightSidebarBgImage}")` : 'none');
        if (skin.sceneDetailsBg) root.style.setProperty('--skin-scene-details-bg', skin.sceneDetailsBg);
        if (skin.sceneDetailsText) root.style.setProperty('--skin-scene-details-text', skin.sceneDetailsText);
        if (skin.sceneDetailsFont) root.style.setProperty('--skin-scene-details-font', skin.sceneDetailsFont);
        if (skin.sceneDetailsFontSize) root.style.setProperty('--skin-scene-details-font-size', skin.sceneDetailsFontSize + 'px');
        if (skin.pumpableColor) root.style.setProperty('--skin-pumpable-color', skin.pumpableColor);
        if (skin.trimTopperColor) root.style.setProperty('--skin-trim-topper', skin.trimTopperColor);
        if (skin.trimCenterColor) root.style.setProperty('--skin-trim-center', skin.trimCenterColor);
        if (skin.trimFooterColor) root.style.setProperty('--skin-trim-footer', skin.trimFooterColor);
        if (!skin.nameBackingTransparent && skin.nameBackingColor) root.style.setProperty('--skin-name-backing', skin.nameBackingColor);
        if (skin.uiHeaderTextColor) root.style.setProperty('--skin-header-text', skin.uiHeaderTextColor);
        if (skin.uiSectionHeaderColor) root.style.setProperty('--skin-section-header', skin.uiSectionHeaderColor);
        if (skin.uiSectionBgColor) root.style.setProperty('--skin-section-bg', skin.uiSectionBgColor);
        if (skin.uiSectionFontColor) root.style.setProperty('--skin-section-font', skin.uiSectionFontColor);
        if (!skin.uiCentralMenuTransparent && skin.uiCentralMenuBg) root.style.setProperty('--skin-central-menu-bg', skin.uiCentralMenuBg);
        if (skin.uiSelectorDescFontColor) root.style.setProperty('--skin-selector-desc', skin.uiSelectorDescFontColor);
        if (skin.actionTextColor) root.style.setProperty('--skin-action-text', skin.actionTextColor);
        if (skin.bubbleOpacity !== undefined && skin.bubbleOpacity !== null) root.style.setProperty('--skin-bubble-opacity', skin.bubbleOpacity);
      }
    }).catch(() => {});
  }, []);

  // Update checking state
  const [updateStatus, setUpdateStatus] = useState('checking'); // 'checking', 'up-to-date', 'available', 'installing', 'restarting', 'error'
  const [updateInfo, setUpdateInfo] = useState(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  // Session management state (lifted from Chat.js)
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showLoadModal, setShowLoadModal] = useState(false);
  const [savedSessions, setSavedSessions] = useState([]);

  // New session "Real Time Data" popup state
  const [showNewSessionPopup, setShowNewSessionPopup] = useState(false);

  // Floating help panel state
  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [newSessionData, setNewSessionData] = useState({
    capacity: 0,
    pain: 0,
    emotion: 'neutral',
    capacityModifier: 1.0
  });

  // Get active character and persona
  const activeCharacter = characters.find(c => c.id === settings?.activeCharacterId);
  const activePersona = personas.find(p => p.id === settings?.activePersonaId);

  // Check if there are messages beyond welcome message
  const hasUnsavedChanges = messages.length > 1;

  // Generate default session name
  const getDefaultSessionName = () => {
    const personaName = activePersona?.displayName || 'Player';
    const charName = activeCharacter?.name || 'Character';
    const timestamp = new Date().toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    return `${personaName}-${charName}-${timestamp}`;
  };

  // Session handlers
  const handleNewSession = () => {
    // Use active character's active story's session defaults
    const activeCharacter = characters.find(c => c.id === settings?.activeCharacterId);
    const activeStory = activeCharacter?.stories?.find(s => s.id === activeCharacter.activeStoryId) || activeCharacter?.stories?.[0];

    const defaults = activeStory?.sessionDefaults || activeCharacter?.sessionDefaults || {
      capacity: 0,
      pain: 0,
      emotion: 'neutral',
      capacityModifier: 1.0
    };

    // Start new session directly without popup
    startNewSession(defaults);
  };

  const handleConfirmNewSession = async () => {
    setShowNewSessionPopup(false);
    await startNewSession(newSessionData);
  };

  const handleCancelNewSession = () => {
    setShowNewSessionPopup(false);
  };

  const handleSaveSession = async (name) => {
    try {
      await api.saveSession({
        name,
        personaId: settings?.activePersonaId,
        characterId: settings?.activeCharacterId
      });
      setShowSaveModal(false);
    } catch (error) {
      console.error('Failed to save session:', error);
      showError('Failed to save session');
    }
  };

  const handleOpenLoadModal = async () => {
    try {
      const sessions = await api.listSessions(
        settings?.activePersonaId,
        settings?.activeCharacterId
      );
      setSavedSessions(sessions);
      setShowLoadModal(true);
    } catch (error) {
      console.error('Failed to list sessions:', error);
      showError('Failed to load sessions list');
    }
  };

  const handleLoadSession = async (sessionId) => {
    try {
      await api.loadSession(sessionId);
      setShowLoadModal(false);
    } catch (error) {
      console.error('Failed to load session:', error);
      showError('Failed to load session');
    }
  };

  // Load connection profiles
  useEffect(() => {
    api.getConnectionProfiles()
      .then(setConnectionProfiles)
      .catch(err => {
        console.error('Failed to load connection profiles:', err);
        // Don't show error toast on initial load failure - might just be starting up
      });
  }, [api]);

  // Check if LLM is configured
  const isLlmConfigured = () => {
    const llm = settings?.llm;
    if (!llm) return false;
    return llm.llmUrl
      || (llm.endpointStandard === 'openrouter' && llm.openRouterApiKey)
      || llm.endpointStandard === 'aihorde';
  };

  // Get active profile name
  const getActiveProfileName = () => {
    const activeId = settings?.llm?.activeProfileId;
    if (!activeId) return null;
    const profile = connectionProfiles.find(p => p.id === activeId);
    return profile?.name || null;
  };

  // Get LLM status for badge
  const getLlmStatus = () => {
    if (!isLlmConfigured()) {
      return { text: 'LLM: Offline', className: 'llm-offline' };
    }
    if (sessionState?.isGenerating) {
      return { text: 'LLM: Generating', className: 'llm-generating' };
    }
    return { text: 'LLM: Idle', className: 'llm-idle' };
  };

  // Check if TOS was accepted this session
  useEffect(() => {
    const tosAccepted = sessionStorage.getItem('swelldreams_tos_accepted');
    if (!tosAccepted) {
      setShowTOS(true);
    }
  }, []);

  // Check for updates when TOS modal is shown
  useEffect(() => {
    if (!showTOS) return;

    const checkForUpdates = async () => {
      setUpdateStatus('checking');
      try {
        const response = await fetch('/api/updates/check');
        const data = await response.json();
        setUpdateInfo(data);

        if (data.error) {
          setUpdateStatus('error');
        } else if (data.hasUpdates) {
          setUpdateStatus('available');
        } else {
          setUpdateStatus('up-to-date');
        }
      } catch (error) {
        console.error('Failed to check for updates:', error);
        setUpdateStatus('error');
        setUpdateInfo({ error: error.message });
      }
    };

    checkForUpdates();
  }, [showTOS]);

  // Handle installing updates
  const handleInstallUpdate = async () => {
    setUpdateStatus('installing');
    try {
      const response = await fetch('/api/updates/install', { method: 'POST' });
      const data = await response.json();

      if (data.success) {
        setUpdateStatus('restarting');
        // Wait for server to restart, then reload the page
        setTimeout(() => {
          const checkServer = async () => {
            try {
              const res = await fetch('/api/settings');
              if (res.ok) {
                window.location.reload();
              } else {
                setTimeout(checkServer, 1000);
              }
            } catch {
              setTimeout(checkServer, 1000);
            }
          };
          checkServer();
        }, 3000);
      } else {
        setUpdateStatus('error');
        setUpdateInfo({ error: data.error });
      }
    } catch (error) {
      setUpdateStatus('error');
      setUpdateInfo({ error: error.message });
    }
  };

  // Reset banner dismissed state when connection is restored
  useEffect(() => {
    if (connected) {
      setBannerDismissed(false);
    }
  }, [connected]);

  // Listen for mobile menu session events
  useEffect(() => {
    const handleMobileNewSession = () => handleNewSession();
    const handleMobileSaveSession = () => setShowSaveModal(true);
    const handleMobileLoadSession = () => handleOpenLoadModal();

    window.addEventListener('mobile-new-session', handleMobileNewSession);
    window.addEventListener('mobile-save-session', handleMobileSaveSession);
    window.addEventListener('mobile-load-session', handleMobileLoadSession);

    return () => {
      window.removeEventListener('mobile-new-session', handleMobileNewSession);
      window.removeEventListener('mobile-save-session', handleMobileSaveSession);
      window.removeEventListener('mobile-load-session', handleMobileLoadSession);
    };
  }, []);

  // Listen for model unavailable events (OpenRouter model no longer exists)
  useEffect(() => {
    const handleModelUnavailable = (event) => {
      const { modelId, message } = event.detail;
      console.warn('[App] Model unavailable:', modelId);
      showError(message || `Model "${modelId}" is no longer available. Please select a new model.`);
    };

    window.addEventListener('model_unavailable', handleModelUnavailable);
    return () => window.removeEventListener('model_unavailable', handleModelUnavailable);
  }, []);

  const handleAcceptTOS = () => {
    sessionStorage.setItem('swelldreams_tos_accepted', 'true');
    setShowTOS(false);
  };

  const handleDeclineTOS = () => {
    window.location.href = 'about:blank';
  };

  // E-STOP / ABORT button handler — uses WebSocket for instant response
  const handleEmergencyStop = async () => {
    if (controlMode === 'simulated' || stopping) return;

    setStopping(true);

    // Send via WebSocket first (instant, not blocked by HTTP connection pool)
    sendWsMessage('emergency_stop', {});

    // Also send via HTTP as a fallback
    try {
      await fetch('/api/emergency-stop', { method: 'POST' });
    } catch (error) {
      // WS already handled it — HTTP failure is non-critical
      console.warn('HTTP emergency stop fallback failed:', error.message);
    }

    showWarning('Shutoff Initiated', 3000);

    setStopping(false);
  };

  // Determine E-STOP button state
  const getEstopState = () => {
    if (controlMode === 'simulated') {
      return { text: 'SIM MODE', className: 'estop-simulated', disabled: true };
    }
    return { text: 'E-STOP', className: 'estop-active', disabled: false };
  };

  const estopState = getEstopState();

  return (
    <div className={`app chat-layout ${isModalOpen ? 'modal-open' : ''}`}>
      <span className="version-badge">v10.1.0</span>
      {/* Top metallic frame border */}
      <div className="top-frame-border"></div>

      {/* Column top bars - contain logo and nav elements */}
      <div className="left-column-top-bar">
        <img src="/logo.png" alt="SwellDreams" className="nav-logo" />
      </div>
      <div className="right-column-top-bar">
        <div className="nav-badges">
          <span className={`connection-status ${getLlmStatus().className}`}>
            🤖
          </span>
        </div>
        {/* The chat page uses ONLY the E-STOP in the grey strip above the textbox (Chat.js). This
            top-right one is kept on every OTHER page so emergency stop stays reachable there. Gated on
            the actual route ('/' = chat) — onChatPage was unreliable since Chat is always mounted. */}
        {location.pathname !== '/' && (
          <button
            className={`estop-btn ${estopState.className} ${stopping ? 'stopping' : ''}`}
            onClick={handleEmergencyStop}
            disabled={estopState.disabled || stopping}
            title={estopState.disabled ? 'Simulation mode active' : 'Emergency stop - stops all devices, flows, and LLM'}
          >
            {stopping ? '...' : estopState.text}
          </button>
        )}
      </div>

      {/* Header extension: one row per pumpable char (name · capacity · AUTO-PUMP). Chat page only;
          stays mounted so the toggles survive navigation. */}
      <AutoPumpHeader visible={location.pathname === '/'} />

      {/* Hamburger menu floats independently on top of everything */}
      <HamburgerMenu
        onNewSession={handleNewSession}
        onSaveSession={() => setShowSaveModal(true)}
        onLoadSession={handleOpenLoadModal}
        onHelpOpen={() => setShowHelpPanel(true)}
      />

      {/* Bottom metallic frame border */}
      <div className="bottom-frame-border"></div>

      {/* Column bottom bars */}
      <div className="left-column-bottom-bar"></div>
      <div className="right-column-bottom-bar"></div>

      {/* Reconnecting Banner */}
      {!connected && !bannerDismissed && (
        <div className="offline-banner reconnecting">
          <span className="spinner-small"></span>
          <div className="offline-message">
            <strong>Reconnecting…</strong>
          </div>
          <button
            className="offline-banner-close"
            onClick={() => setBannerDismissed(true)}
            title="Dismiss"
          >
            &times;
          </button>
        </div>
      )}

      <main className="main-content">
        {/* Always render Chat in background */}
        <Chat />

        {/* Center Modal Overlays - positioned over middle section only */}
        <React.Suspense fallback={<div className="center-modal-overlay"><div style={{ padding: 24 }}>Loading…</div></div>}>
        <Routes>
          <Route path="/" element={null} />
          <Route path="/characters-personas" element={
            <div className="center-modal-overlay">
              <CharactersPersonas />
            </div>
          } />
          {/* Campaigns used to be a tab in Characters; old links still work. */}
          <Route path="/characters-personas/campaigns" element={<Navigate to="/campaigns" replace />} />
          <Route path="/campaigns" element={<div className="center-modal-overlay"><Campaigns /></div>} />
          <Route path="/campaigns/:tab" element={<div className="center-modal-overlay"><Campaigns /></div>} />
          <Route path="/characters-personas/:tab" element={
            <div className="center-modal-overlay">
              <CharactersPersonas />
            </div>
          } />
          <Route path="/media-album" element={
            <div className="center-modal-overlay">
              <MediaAlbum />
            </div>
          } />
          <Route path="/media-album/:tab" element={
            <div className="center-modal-overlay">
              <MediaAlbum />
            </div>
          } />
          <Route path="/triggers" element={<div className="center-modal-overlay"><Triggers /></div>} />
          <Route path="/minigames" element={<MiniGames />} />
          <Route path="/zone-play/:zoneId/:saveId" element={<ZonePlay />} />
          <Route path="/dictionary" element={<div className="center-modal-overlay"><Dictionary /></div>} />
          <Route path="/settings" element={
            <div className="center-modal-overlay">
              <Settings />
            </div>
          } />
          <Route path="/settings/:tab" element={
            <div className="center-modal-overlay">
              <Settings />
            </div>
          } />
          <Route path="/help" element={
            <div className="center-modal-overlay">
              <Help />
            </div>
          } />
          <Route path="/help/:tab" element={
            <div className="center-modal-overlay">
              <Help />
            </div>
          } />
        </Routes>
        </React.Suspense>
      </main>

      {/* Terms of Service Modal */}
      {showTOS && (
        <div className="tos-overlay">
          <div className="tos-modal">
            <div className="tos-header">
              <h2>Terms of Service</h2>
            </div>
            <div className="tos-content">
              <pre className="tos-text">{TERMS_OF_SERVICE}</pre>
            </div>
            <div className="tos-footer">
              {/* Update Status Section */}
              <div className="tos-update-status">
                {updateStatus === 'checking' && (
                  <span className="update-checking">
                    <span className="spinner-small"></span> Checking for updates...
                  </span>
                )}
                {updateStatus === 'up-to-date' && (
                  <span className="update-ok">
                    ✓ v{updateInfo?.currentVersion} - Up to date
                  </span>
                )}
                {updateStatus === 'available' && (
                  <div className="update-available">
                    <span className="update-badge">⬆ Update Available</span>
                    <span className="update-details">
                      {updateInfo?.behindCount} commit{updateInfo?.behindCount > 1 ? 's' : ''} behind
                    </span>
                    <button
                      className="btn btn-sm btn-warning update-install-btn"
                      onClick={handleInstallUpdate}
                    >
                      Install & Restart
                    </button>
                  </div>
                )}
                {updateStatus === 'installing' && (
                  <span className="update-installing">
                    <span className="spinner-small"></span> Installing update...
                  </span>
                )}
                {updateStatus === 'restarting' && (
                  <span className="update-restarting">
                    <span className="spinner-small"></span> Restarting server...
                  </span>
                )}
                {updateStatus === 'error' && (
                  <span className="update-error">
                    ⚠ Update check failed {updateInfo?.error && `(${updateInfo.error})`}
                  </span>
                )}
              </div>

              <p className="tos-agreement">
                By clicking "I Agree" you acknowledge that you have read, understood, and agree to the Terms of Service,
                and certify that you are at least 18 years of age.
              </p>
              <div className="tos-buttons">
                <button className="btn btn-danger tos-exit-btn" onClick={handleDeclineTOS}>
                  Exit
                </button>
                <button
                  className="btn btn-primary tos-agree-btn"
                  onClick={handleAcceptTOS}
                  disabled={updateStatus === 'checking' || updateStatus === 'installing' || updateStatus === 'restarting'}
                >
                  {updateStatus === 'checking' ? 'Please wait...' :
                   updateStatus === 'installing' || updateStatus === 'restarting' ? 'Updating...' :
                   'I Agree'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Session Modals */}
      <SaveSessionModal
        isOpen={showSaveModal}
        onClose={() => setShowSaveModal(false)}
        onSave={handleSaveSession}
        defaultName={getDefaultSessionName()}
      />

      <LoadSessionModal
        isOpen={showLoadModal}
        onClose={() => setShowLoadModal(false)}
        onLoad={handleLoadSession}
        onSaveFirst={handleSaveSession}
        sessions={savedSessions}
        hasUnsavedChanges={hasUnsavedChanges}
        defaultSaveName={getDefaultSessionName()}
      />

      {/* New Session Modal */}
      {showNewSessionPopup && (
        <div className="modal-overlay" onClick={handleCancelNewSession}>
          <div className="modal new-session-modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header new-session-header">
              <h3>New Session</h3>
              <button className="modal-close" onClick={handleCancelNewSession}>&times;</button>
            </div>

            <div className="modal-body new-session-body">
              <p className="new-session-subtitle">Set starting values for the new session</p>

              <div className="form-group">
                <div className="form-label-row">
                  <label>Starting Capacity</label>
                  <span className="form-value">{newSessionData.capacity}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={newSessionData.capacity}
                  onChange={(e) => setNewSessionData(prev => ({ ...prev, capacity: parseInt(e.target.value) }))}
                />
              </div>

              <div className="form-group">
                <div className="form-label-row">
                  <label>Pain Level</label>
                  <span className="form-value">{newSessionData.pain}</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="10"
                  step="1"
                  value={newSessionData.pain}
                  onChange={(e) => setNewSessionData(prev => ({ ...prev, pain: parseInt(e.target.value) }))}
                />
              </div>

              <div className="form-group">
                <label>Emotion</label>
                <div className="emotion-select-row">
                  <span className="emotion-preview">
                    {EMOTIONS.find(e => e.key === newSessionData.emotion)?.emoji}
                  </span>
                  <select
                    value={newSessionData.emotion}
                    onChange={(e) => setNewSessionData(prev => ({ ...prev, emotion: e.target.value }))}
                  >
                    {EMOTIONS.map(emotion => (
                      <option key={emotion.key} value={emotion.key}>
                        {emotion.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-group">
                <div className="form-label-row">
                  <label>Auto-Capacity Speed</label>
                  <span className="form-value">{newSessionData.capacityModifier.toFixed(2)}x</span>
                </div>
                <input
                  type="range"
                  min="0.25"
                  max="2"
                  step="0.25"
                  value={newSessionData.capacityModifier}
                  onChange={(e) => setNewSessionData(prev => ({ ...prev, capacityModifier: parseFloat(e.target.value) }))}
                />
                <div className="form-hint">Affects how fast capacity increases during auto-mode</div>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={handleCancelNewSession}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleConfirmNewSession}>
                Start Session
              </button>
            </div>
          </div>
        </div>
      )}

      {/* News after an update: once, and only after the terms are accepted */}
      {!showTOS && sessionStorage.getItem('swelldreams_tos_accepted') && <NewsModal />}

      {/* Floating Help Panel */}
      <HelpPanel
        isOpen={showHelpPanel}
        onClose={() => setShowHelpPanel(false)}
      />
    </div>
  );
}

export default App;
