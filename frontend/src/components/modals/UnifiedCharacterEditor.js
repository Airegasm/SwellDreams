import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { EMOTIONS } from '../../constants/stateValues';
import { useApp } from '../../context/AppContext';
import { API_BASE } from '../../config';
import { apiFetch } from '../../utils/api';
import CheckpointProfiles from '../common/CheckpointProfiles';
import StoryBeatsEvents from '../common/StoryBeatsEvents';
import { convertStoryCheckpointsToBeats } from '../../utils/checkpointConverter';
import { PUMP_DEVICE_OPTIONS, PUMP_FLUID_OPTIONS, FLUID_PUMP_DEVICES, OutfitDatalist } from '../common/TriggerRow';
import CardLoreSection from '../common/CardLoreSection';
import CollapsibleSection from '../common/CollapsibleSection';
import LoreEntryEditor from '../common/LoreEntryEditor';
import ScopeTreeSection, { remapIds } from '../common/ScopeTreeSection';
import TriggerBlockComposer from '../common/TriggerBlockComposer';
import MediaCropModal from './MediaCropModal';
import { STAGED_PORTRAIT_RANGES } from '../../utils/stagedPortraits';
import './CharacterEditorModal.css';

/*
 * ============================================================================
 *  UnifiedCharacterEditor — Stage 3 (tab bodies filled)
 * ============================================================================
 *  One card to rule them all. Collapses the three legacy editors
 *  (CharacterEditorModal / MultiCharEditorModal / InstructorEditorModal) into a
 *  single "SwellD" card whose shape is driven by two flags already on the data
 *  model — `multiChar.enabled` (1 member = single, N = group) and
 *  `instructor.enabled` (Instructor Mode) — plus per-card Author's Note and a
 *  Character Versioning layer.
 *
 *  DATA MODEL (additions to the existing character):
 *    character.authorsNote          string   — per-card, seeded from the global default on create
 *    character.standardStash        object   — snapshot of Standard-mode fields, restored on un-Instructor
 *    character.instructorStash      object   — snapshot of Instructor-mode fields, restored on re-Instructor
 *    character.versions             [{ id, name, savedAt, config }]  — saved full-card snapshots
 *    character.activeVersionId      string
 *  Existing flags reused as MODE: character.instructor.enabled, character.multiChar.enabled/characters[]
 *
 *  NON-DESTRUCTIVE SWITCHOVER:
 *    Ticking Instructor Mode  → stash the Standard-only fields, restore prior instructor state.
 *    Unticking                → reverse: stash instructor fields, restore standardStash verbatim.
 *  So the card always round-trips to exactly the Standard state it left.
 * ============================================================================
 */

const GENDERS = ['', 'female', 'male', 'non-binary', 'androgynous', 'unspecified'];
const MEMBER_GENDERS = [
  { value: '', label: 'Unspecified (they/them)' },
  { value: 'male', label: 'Male (he/him)' },
  { value: 'female', label: 'Female (she/her)' },
  { value: 'nonbinary', label: 'Non-binary (they/them)' },
];

// Standard-mode stash is INVERTED (audit B4): snapshot EVERYTHING except the instructor-owned
// keys, mode-shared identity fields, and the stash/versioning bookkeeping itself. The old
// explicit allowlist silently skipped every newly added card field (treeLibrary and miniGames
// both had to be hand-added) — with the inversion, new fields round-trip by default.
// Shared-identity + bookkeeping fields deliberately NOT stashed (live values persist across the
// toggle): id/name/avatar/shortDescription, stories/activeStoryId (the ACTIVE story is snapshotted
// separately as __story), versions, timestamps, and the stashes themselves.
const STASH_EXCLUDE = new Set([
  'id', 'name', 'avatar', 'avatarData', 'shortDescription', 'hardInstruct', 'createdAt', 'updatedAt',
  'stories', 'activeStoryId', 'versions', 'activeVersionId',
  'instructor', 'standardStash', 'instructorStash',
]);
const pickStandardStash = (obj) => Object.fromEntries(
  Object.entries(obj || {}).filter(([k]) => !STASH_EXCLUDE.has(k) && !INSTRUCTOR_KEYS.includes(k))
);

// ---- Fork-to-card helpers (bake a global tree + its fire_tree closure onto the character) ----
const ridc = (p = 'n') => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
// Rewrite fire_tree refs through an old->new id map (mirror of the backend's remapTreeRefs).
function remapForkRefs(nodes, idMap) {
  return (nodes || []).map(n => {
    let params = n.params;
    if (n.type === 'fire_tree' && n.params?.treeId && idMap.has(n.params.treeId)) params = { ...n.params, treeId: idMap.get(n.params.treeId) };
    return { ...n, params, children: n.children ? remapForkRefs(n.children, idMap) : n.children };
  });
}
function collectGameIdsFromNodes(nodes, out) {
  for (const n of (nodes || [])) {
    if (!n) continue;
    if (n.type === 'call_minigame' && n.params?.miniGameId) out.add(n.params.miniGameId);
    if (n.children) collectGameIdsFromNodes(n.children, out);
  }
}
// Top-level instructor-mode fields.
const INSTRUCTOR_KEYS = [
  'instructorBrief', 'instructorProfileId', 'instructorDisposition', 'instructorLibraryGroupIds', 'mission',
  'ignoreDictionary', 'ignoreTokenSwapping', 'gender', 'immutable',
];

const pick = (obj, keys) => keys.reduce((a, k) => (k in (obj || {}) ? (a[k] = obj[k], a) : a), {});

// Directions-tab row. Defined OUTSIDE the editor: an inline component is a new type every render,
// which remounted its textareas on each keystroke (focus lost, page jumped to the top).
function DirRow({ title, when, where, children }) {
  return (
    <div className="dir-row">
      <div className="dir-head"><strong>{title}</strong><span className="section-hint"> · {when}</span>{where && <span className="dir-where">{where}</span>}</div>
      {children}
    </div>
  );
}

function UnifiedCharacterEditor({ isOpen, onClose, onSave, character, defaultAuthorsNote = '' }) {
  const { api, settings } = useApp();
  const [ttsVoices, setTtsVoices] = useState([]);
  const [showVars, setShowVars] = useState(false); // Variables reference panel (any tab)
  const [showBackups, setShowBackups] = useState(false); // card backups (full-card save points)
  useEffect(() => { api.getTtsVoices?.().then(d => setTtsVoices(d?.voices || [])).catch(() => {}); }, []); // eslint-disable-line
  const [activeTab, setActiveTab] = useState('main');
  const [formData, setFormData] = useState(() => buildInitial(character, defaultAuthorsNote));

  // Assignables for the Instructor Settings tab.
  const [profiles, setProfiles] = useState([]);
  const [groups, setGroups] = useState([]);
  const [availableSkins, setAvailableSkins] = useState([]);

  // Custom Buttons editor state (ported from CharacterEditorModal).
  const [devices, setDevices] = useState([]);
  const [showButtonForm, setShowButtonForm] = useState(false);
  const [editingButtonId, setEditingButtonId] = useState(null);
  const [buttonForm, setButtonForm] = useState({ name: '', buttonId: null, actions: [], enabled: true });

  // Instructor Card Library entry editor state (ported from InstructorEditorModal).
  const [showReminderForm, setShowReminderForm] = useState(false);
  const [editingReminderId, setEditingReminderId] = useState(null);
  const emptyReminderForm = () => ({ name: '', text: '', target: 'character', keys: [], secondaryKeys: [], logic: 'and_any', probability: 100, group: '', recurse: true, caseSensitive: false, priority: 100, scanDepth: 10 });
  const [reminderForm, setReminderForm] = useState(emptyReminderForm());

  // Lorebook import (standard/group Library tab) — ported from CharacterEditorModal.
  const lorebookFileInputRef = useRef(null);
  const [importingLorebook, setImportingLorebook] = useState(false);

  // Member portrait crop.
  const [showCropModal, setShowCropModal] = useState(false);
  const [uploadedImage, setUploadedImage] = useState(null);
  const cropTargetRef = useRef(null); // member index whose portrait is being cropped
  const [selectedMemberIndex, setSelectedMemberIndex] = useState(0);

  // Member import flows: SwellD two-pane picker + V2/V3 file import.
  const [showSwellDPicker, setShowSwellDPicker] = useState(false);
  const [swellDList, setSwellDList] = useState([]);
  const [selectedSwellDId, setSelectedSwellDId] = useState(null);
  const [importingV2V3, setImportingV2V3] = useState(false);
  const v2v3FileInputRef = useRef(null);

  // ---- Main-tab story content (ported from CharacterEditorModal basic tab) ----
  const [personas, setPersonas] = useState([]);
  const [enhancingWelcomeMessage, setEnhancingWelcomeMessage] = useState(false);
  const [enhancingScenario, setEnhancingScenario] = useState(false);
  const cancelledRef = useRef({ welcomeMessage: false, scenario: false });
  // Manual pump maxes (global, shared with Smart Devices › Manual Devices) — settings, NOT formData.
  const [bulbMaxField, setBulbMaxField] = useState('');
  const [bikeMaxField, setBikeMaxField] = useState('');
  // Story selector inline-rename scratch state (ported from CharacterEditorModal).
  const [editingStoryName, setEditingStoryName] = useState(false);
  const [storyNameInput, setStoryNameInput] = useState('');
  // Story-level example dialogue add/edit scratch state.
  const [newDialogue, setNewDialogue] = useState({ user: '', character: '' });
  const [editDialogue, setEditDialogue] = useState({ user: '', character: '' });
  const [editingDialogueIndex, setEditingDialogueIndex] = useState(null);
  // Staged Portrait media file-input refs (per range, idle + transition).
  const charMediaIdleRefs = useRef({});
  const charMediaTransRefs = useRef({});

  // Inline instructor-profile manager form: { id|null, name, prompt } while open.
  const [instrProfileForm, setInstrProfileForm] = useState(null);

  // MiniGames tab + fork-to-card: master minigame list and global tree list (builtIn flags).
  const [masterGames, setMasterGames] = useState([]);
  const [globalTrees, setGlobalTrees] = useState([]);
  const [gamePickId, setGamePickId] = useState('');

  useEffect(() => { if (isOpen) { setFormData(buildInitial(character, defaultAuthorsNote)); setActiveTab('main'); setSelectedMemberIndex(0); } }, [isOpen, character, defaultAuthorsNote]);

  useEffect(() => {
    if (!isOpen) return;
    Promise.all([api.getInstructorProfiles?.(), api.getInstructorLibrary?.()])
      .then(([p, g]) => {
        setProfiles(p?.profiles || []);
        setGroups(g?.groups || []);
      })
      .catch(() => {});
    api.getDevices?.().then(d => setDevices(Array.isArray(d) ? d : [])).catch(() => {});
    apiFetch(`${API_BASE}/api/display-settings`).then(d => setAvailableSkins(d?.skins || [])).catch(() => {});
    api.getPersonas?.().then(p => setPersonas(Array.isArray(p) ? p : (p?.personas || []))).catch(() => {});
    api.getMiniGames?.().then(d => setMasterGames(d?.games || [])).catch(() => {});
    api.getTriggerTrees?.().then(d => setGlobalTrees(d?.trees || [])).catch(() => {});
  }, [isOpen, api]);

  // ---- Fork a global library tree ONTO this card: the root becomes the caller's inline copy,
  // its non-builtin fire_tree closure lands in formData.treeLibrary (fresh ids, refs remapped —
  // built-in deps stay linked by their stable ids since they ship with the app), and every
  // minigame the closure calls is auto-baked into formData.miniGames. Everything exports with
  // the card, so the button/scope keeps working on installs that have none of the originals. ----
  const forkTreeClosure = useCallback(async (treeId) => {
    const env = await api.exportTriggerTree(treeId);
    if (!env?.trees?.length) return null;
    const [root, ...deps] = env.trees; // envelope order: root first, then its transitive deps
    const lib = formData.treeLibrary || [];
    const idMap = new Map();
    const fresh = [];
    for (const d of deps) {
      const prior = lib.find(t => t.sourceTreeId === d.id); // re-fork reuses the earlier card copy
      if (prior) { idMap.set(d.id, prior.id); continue; }
      idMap.set(d.id, ridc('ctree'));
      fresh.push(d);
    }
    // Copy AFTER the map is complete so dep→dep fire_tree hops remap correctly.
    const newLib = fresh.map(d => ({
      id: idMap.get(d.id), name: `${d.name} (card)`, sourceTreeId: d.id,
      nodes: remapForkRefs(remapIds(d.nodes || []), idMap),
    }));
    const gameIds = new Set();
    for (const t of env.trees) collectGameIdsFromNodes(t.nodes, gameIds);
    const haveGames = new Set((formData.miniGames || []).map(g => g.id));
    const newGames = [...gameIds].filter(id => !haveGames.has(id))
      .map(id => masterGames.find(g => g.id === id)).filter(Boolean)
      .map(g => JSON.parse(JSON.stringify(g)));
    if (newLib.length || newGames.length) {
      setFormData(prev => ({
        ...prev,
        treeLibrary: [...(prev.treeLibrary || []), ...newLib],
        miniGames: [...(prev.miniGames || []), ...newGames],
      }));
    }
    return { inline: { id: ridc('tree'), name: `${root.name} (card)`, nodes: remapForkRefs(remapIds(root.nodes || []), idMap) } };
  }, [api, formData.treeLibrary, formData.miniGames, masterGames]);

  // One click: fork EVERY button "Run Trigger Tree" action still linked to a non-builtin global
  // tree. Built-in links stay linked (every install ships them); card-side refs are untouched.
  const bakeAllButtonTrees = async () => {
    const nextButtons = JSON.parse(JSON.stringify(formData.buttons || []));
    let baked = 0, builtins = 0;
    for (const b of nextButtons) {
      for (const a of (b.actions || [])) {
        if (a.type !== 'run_tree') continue;
        const tid = a.config?.treeRef?.treeId || a.config?.treeId;
        if (!tid) continue;
        const g = globalTrees.find(t => t.id === tid);
        if (!g) continue;
        if (g.builtIn) { builtins++; continue; }
        try {
          const ref = await forkTreeClosure(tid);
          if (ref) { a.config = { ...(a.config || {}), treeRef: ref }; delete a.config.treeId; baked++; }
        } catch (e) { console.error(`Bake failed for tree ${tid}`, e); }
      }
    }
    if (baked) setFormData(prev => ({ ...prev, buttons: nextButtons }));
    window.alert(baked
      ? `Baked ${baked} button tree link(s) into the card.${builtins ? ` ${builtins} built-in link(s) left linked (they ship with the app).` : ''}`
      : (builtins ? 'Only built-in tree links found — those ship with the app and stay linked.' : 'No global tree links found on the buttons.'));
  };

  // ---- MiniGames tab handlers ----
  const addGameToCard = () => {
    const g = masterGames.find(m => m.id === gamePickId);
    if (!g) return;
    setFormData(prev => ({ ...prev, miniGames: [...(prev.miniGames || []).filter(x => x.id !== g.id), JSON.parse(JSON.stringify(g))] }));
    setGamePickId('');
  };
  const removeGameFromCard = (id) => setFormData(prev => ({ ...prev, miniGames: (prev.miniGames || []).filter(g => g.id !== id) }));
  const refreshGameFromLibrary = (id) => {
    const g = masterGames.find(m => m.id === id);
    if (!g) return;
    setFormData(prev => ({ ...prev, miniGames: (prev.miniGames || []).map(x => (x.id === id ? JSON.parse(JSON.stringify(g)) : x)) }));
  };
  const addGameToLibrary = async (g) => {
    try {
      await api.createMiniGame(g.name, g.type, g.config || {}, g.id); // stable id → the card's refs resolve to the library copy
      const d = await api.getMiniGames();
      setMasterGames(d?.games || []);
    } catch (e) { console.error('Add to library failed', e); window.alert('Add to library failed: ' + (e.message || e)); }
  };

  // ---- Media tab: files in the character's personal directory (chars/custom/<id>/media/) ----
  const [mediaSubTab, setMediaSubTab] = useState('image'); // image | video | audio
  const [mediaView, setMediaView] = useState('icons-md');  // list | icons-sm | icons-md | icons-lg
  const [charMedia, setCharMedia] = useState({ image: [], video: [], audio: [] });
  const [libMedia, setLibMedia] = useState({ image: [], video: [], audio: [] });
  const [mediaClonePick, setMediaClonePick] = useState('');
  const mediaUploadRef = useRef(null);
  const mediaCharId = character?.id; // media lives server-side — needs a SAVED character

  const refreshCharMedia = useCallback(() => {
    if (!mediaCharId) return;
    api.getCharacterMedia(mediaCharId).then(m => setCharMedia({ image: m?.image || [], video: m?.video || [], audio: m?.audio || [] })).catch(() => {});
  }, [api, mediaCharId]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'media' || !mediaCharId) return;
    refreshCharMedia();
    // Library lists for the clone-in picker (normalized: endpoints return the raw index array).
    const norm = (d, key) => (Array.isArray(d) ? d : (d?.[key] || []));
    api.getMediaImages?.().then(d => setLibMedia(p => ({ ...p, image: norm(d, 'images') }))).catch(() => {});
    api.getMediaVideos?.().then(d => setLibMedia(p => ({ ...p, video: norm(d, 'videos') }))).catch(() => {});
    api.getMediaAudio?.().then(d => setLibMedia(p => ({ ...p, audio: norm(d, 'audios') }))).catch(() => {});
  }, [isOpen, activeTab, mediaCharId, api, refreshCharMedia]);

  const handleMediaUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const f of files) {
      try { await api.uploadCharacterMedia(mediaCharId, mediaSubTab, f); }
      catch (err) { window.alert(`Upload failed for ${f.name}: ${err.message}`); }
    }
    refreshCharMedia();
  };
  const handleMediaClone = async () => {
    if (!mediaClonePick) return;
    try { await api.cloneCharacterMedia(mediaCharId, mediaSubTab, mediaClonePick); setMediaClonePick(''); refreshCharMedia(); }
    catch (err) { window.alert(`Clone failed: ${err.message}`); }
  };
  const handleMediaDelete = async (name) => {
    if (!window.confirm(`Delete "${name}" from this character's media?`)) return;
    try { await api.deleteCharacterMedia(mediaCharId, mediaSubTab, name); refreshCharMedia(); }
    catch (err) { window.alert(`Delete failed: ${err.message}`); }
  };
  // Double-click: OS-associated app when the backend is local; browser tab as the fallback.
  const handleMediaOpen = (item) => {
    api.openCharacterMedia(mediaCharId, mediaSubTab, item.name)
      .catch(() => window.open(`${API_BASE}${item.url}`, '_blank'));
  };

  // Keep the local manual-pump-max fields in sync with global settings.
  useEffect(() => {
    const sv = settings?.systemVariables || {};
    setBulbMaxField(sv.BulbMax ?? '');
    setBikeMaxField(sv.BikeMax ?? '');
  }, [settings?.systemVariables]);

  const isInstructorMode = !!formData?.instructor?.enabled;
  const members = formData?.multiChar?.characters || [];
  const isGroup = !!formData?.multiChar?.enabled && members.length > 1;
  // Button sets are isolated by card mode (single / multi / instructor), NOT by version or story.
  const cardMode = isInstructorMode ? 'instructor' : (isGroup ? 'multi' : 'single');
  // Card-level pump UI gate: base-only uses the card flag; group mode uses any member's per-member flag.
  const anyMemberPumpable = members.some(m => m?.isPumpable);
  const pumpUiActive = isGroup ? anyMemberPumpable : !!formData.isPumpable;

  const set = useCallback((patch) => setFormData(prev => {
    const next = { ...prev, ...patch };
    // The BASE member (multiChar.characters[0]) IS the base character — mirror the card's own identity
    // onto it automatically, so a group's first member is always the card itself (auto + immutable).
    const mirror = {};
    if ('name' in patch) mirror.name = patch.name;
    if ('description' in patch) mirror.description = patch.description;
    if ('personality' in patch) mirror.personality = patch.personality;
    if ('gender' in patch) mirror.gender = patch.gender;
    if ('avatar' in patch) mirror.portrait = patch.avatar;
    if ('hardInstruct' in patch) mirror.hardInstruct = patch.hardInstruct;
    if (Object.keys(mirror).length && next.multiChar?.characters?.length) {
      next.multiChar = { ...next.multiChar, characters: next.multiChar.characters.map((m, i) => (i === 0 ? { ...m, ...mirror } : m)) };
    }
    return next;
  }), []);

  const activeStory = formData.stories?.find(s => s.id === formData.activeStoryId) || formData.stories?.[0];
  const updateStoryField = (field, value) => setFormData(prev => ({
    ...prev,
    stories: (prev.stories || []).map(s => (s.id === activeStory?.id ? { ...s, [field]: value } : s)),
  }));
  // Patch the active story object in one pass (used by version add/delete that touch two keys).
  const patchActiveStory = (patch) => setFormData(prev => ({
    ...prev,
    stories: (prev.stories || []).map(s => (s.id === activeStory?.id ? { ...s, ...patch } : s)),
  }));

  // ---- Per-member attribute store (group mode) ----
  // The backend reads activeStory.memberAttributes[memberId] for each member's attribute roll
  // chances (dominant/sadistic/…) and inflation dispositions (desireToInflateOthers/PopOthers),
  // falling back to the shared story.attributes when a member has none. Single-char cards keep
  // using story.attributes + card-level disposition fields.
  const memberAttrs = (mid) => (activeStory?.memberAttributes?.[mid]) || {};
  // Traits & desires are a property of the CHARACTER, not of one story: the server reads them from the
  // active story, so the editor writes every change to ALL of the card's stories (switching story no
  // longer silently swaps the sliders).
  const updateAllStories = (fn) => setFormData(prev => ({ ...prev, stories: (prev.stories || []).map(fn) }));
  const setMemberAttr = (mid, patch) => updateAllStories(st => ({
    ...st, memberAttributes: { ...(st.memberAttributes || {}), [mid]: { ...((st.memberAttributes || {})[mid] || {}), ...patch } },
  }));

  // ---- Story selector + add/rename/delete ("versions of versions" of a character) ----
  // Ported from CharacterEditorModal. activeStoryId is the single source of truth here.
  const stories = formData.stories || [];
  const handleStoryChange = (storyId) => set({ activeStoryId: storyId });
  const handleAddStory = () => {
    const newId = `story-${Date.now()}`;
    const newStory = {
      id: newId,
      name: `Story ${stories.length + 1}`,
      welcomeMessages: [{ id: `wm-${Date.now()}`, text: '', llmEnhanced: false }],
      activeWelcomeMessageId: `wm-${Date.now()}`,
      scenarios: [{ id: `sc-${Date.now()}`, text: '' }],
      activeScenarioId: `sc-${Date.now()}`,
      exampleDialogues: [],
      autoReplyEnabled: false,
      allowLlmDeviceAccess: true,
      assignedFlows: [],
      assignedButtons: [],
      constantReminderIds: [],
      globalReminderIds: [],
      startingEmotion: 'neutral',
      storyProgressionEnabled: false,
      storyProgressionMaxOptions: 3,
      checkpoints: {},
      attributes: {},
    };
    set({ stories: [...stories, newStory], activeStoryId: newId });
  };
  const handleDeleteStory = () => {
    if (stories.length <= 1) { alert('Cannot delete the last story'); return; }
    if (!window.confirm('Delete this story?')) return;
    const storyId = activeStory?.id;
    const filtered = stories.filter(s => s.id !== storyId);
    set({ stories: filtered, activeStoryId: filtered[0]?.id || null });
  };
  const handleRenameStory = () => { setStoryNameInput(activeStory?.name || ''); setEditingStoryName(true); };
  const handleSaveStoryName = () => {
    if (!storyNameInput.trim()) { alert('Story name cannot be empty'); return; }
    updateStoryField('name', storyNameInput.trim());
    setEditingStoryName(false);
  };
  const handleCancelStoryName = () => { setEditingStoryName(false); setStoryNameInput(''); };

  // ---- Manual pump maxes (global settings, NOT formData) ----
  const saveMaxField = (which, raw) => {
    const clean = String(raw).replace(/[^0-9]/g, '');
    const sv = { ...(settings?.systemVariables || {}) };
    if (which === 'bulb') sv.BulbMax = clean === '' ? '' : Number(clean);
    else sv.BikeMax = clean === '' ? '' : Number(clean);
    api.updateSettings?.({ systemVariables: sv }).catch(() => {});
  };

  // ---- Pumpable: player primary-pump calibration (for the sync-with-player option) ----
  const playerPumpCalibration = useMemo(() => {
    const pump = devices?.find(d => d.isPrimaryPump === true) || devices?.find(d => d.deviceType === 'PUMP');
    return pump?.calibrationTime || null;
  }, [devices]);

  // ---- F3: auto staged portraits (A1111-compatible Stable Diffusion) ----
  const [sdUrl, setSdUrl] = useState('');
  useEffect(() => { setSdUrl(settings?.sdApi?.url || ''); }, [settings?.sdApi?.url]);
  const [sdPrompt, setSdPrompt] = useState('');
  const [sdNegative, setSdNegative] = useState('lowres, bad anatomy, extra limbs, watermark, text');
  const [sdChainRef, setSdChainRef] = useState(true);
  const [sdBusy, setSdBusy] = useState(false);
  const [sdStatus, setSdStatus] = useState('');
  // {desc} substitutions per range — mirrors the backend's capacity descriptions so the
  // generated set and the prompt narration agree on what each stage looks like.
  const SD_RANGE_DESCS = {
    range_5_10: 'flat stomach with the faintest hint of fullness',
    range_11_20: 'mildly bloated belly, like after a large meal',
    range_21_30: 'noticeably swollen belly pushing out',
    range_31_40: 'clearly rounded, swollen belly',
    range_41_50: 'significantly inflated round taut belly',
    range_51_60: 'heavily inflated belly, stretched drum-tight',
    range_61_70: 'very heavily inflated, straining belly',
    range_71_80: 'massively distended belly, skin pulled tight',
    range_81_90: 'enormous overinflated belly at its limit',
    range_91_100: 'gigantic belly straining at absolute maximum capacity',
    burst: 'catastrophically overinflated, at the moment of bursting',
  };
  const generateStagedSet = async () => {
    if (!character?.id) { setSdStatus('Save the character first.'); return; }
    if (!sdPrompt.trim()) { setSdStatus('Write a prompt template first.'); return; }
    setSdBusy(true);
    const folder = character._isDefault ? 'default' : 'custom';
    const ranges = [...STAGED_PORTRAIT_RANGES.filter(r => !r.isPop).map(r => r.id), 'burst'];
    let prevSlot = null;
    try {
      if (sdUrl && sdUrl !== settings?.sdApi?.url) api.updateSettings({ sdApi: { ...(settings?.sdApi || {}), url: sdUrl } }).catch(() => {});
      for (let i = 0; i < ranges.length; i++) {
        const rid = ranges[i];
        setSdStatus(`Generating ${i + 1}/${ranges.length}: ${rid}…`);
        const prompt = sdPrompt.replace(/\{desc\}/g, SD_RANGE_DESCS[rid] || rid).replace(/\{range\}/g, rid);
        const r = await apiFetch(`${API_BASE}/api/portraits/generate-range`, {
          method: 'POST', timeout: 310000,
          body: JSON.stringify({ type: 'chars', folder, id: character.id, slot: `idle-${rid}`, prompt, negativePrompt: sdNegative, url: sdUrl || undefined, refSlot: sdChainRef ? prevSlot : null }),
        });
        const url = `${r.url}?v=${Date.now()}`;
        setFormData(prev => ({
          ...prev,
          charStagedPortraits: { ...prev.charStagedPortraits, [rid]: url },
          charPortraitMedia: { ...prev.charPortraitMedia, [rid]: { ...(prev.charPortraitMedia?.[rid] || {}), idle: url, idleType: 'image' } },
        }));
        if (sdChainRef) prevSlot = `idle-${rid}`;
      }
      setSdStatus(`Done — ${ranges.length} portraits generated.`);
    } catch (e) {
      setSdStatus(`Failed: ${e.message || 'generation error'}`);
    } finally { setSdBusy(false); }
  };

  // ---- Staged Portraits: media upload + crop handlers (ported from CharacterEditorModal) ----
  const uploadPortraitMedia = async (file, slot) => {
    if (!character?.id) return null;
    const folder = character._isDefault ? 'default' : 'custom';
    const form = new FormData();
    form.append('file', file);
    form.append('slot', slot);
    try {
      const res = await fetch(`${window.location.protocol}//${window.location.hostname}:${window.location.port || 3001}/api/portrait-media/chars/${folder}/${character.id}`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) throw new Error('Upload failed');
      return await res.json();
    } catch (err) {
      console.error('[PortraitMedia] Upload error:', err);
      return null;
    }
  };

  const handleIdleUpload = async (e, rangeId) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const isVideo = file.type.startsWith('video/');
    const isImage = file.type.startsWith('image/');
    if (!isVideo && !isImage) return;
    if (isImage) {
      // Images go through base64; stored in legacy charStagedPortraits too.
      const reader = new FileReader();
      reader.onload = (event) => {
        const url = event.target.result;
        setFormData(prev => ({
          ...prev,
          charStagedPortraits: { ...prev.charStagedPortraits, [rangeId]: url },
          charPortraitMedia: {
            ...prev.charPortraitMedia,
            [rangeId]: { ...(prev.charPortraitMedia?.[rangeId] || {}), idle: url, idleType: 'image' },
          },
        }));
      };
      reader.readAsDataURL(file);
    } else {
      const result = await uploadPortraitMedia(file, `idle-${rangeId}`);
      if (result?.url) {
        setFormData(prev => ({
          ...prev,
          charPortraitMedia: {
            ...prev.charPortraitMedia,
            [rangeId]: { ...(prev.charPortraitMedia?.[rangeId] || {}), idle: result.url, idleType: 'video' },
          },
        }));
      }
    }
  };

  const handleTransUpload = async (e, rangeId) => {
    const file = e.target.files?.[0];
    if (!file || !file.type.startsWith('video/')) return;
    e.target.value = '';
    const result = await uploadPortraitMedia(file, `trans-${rangeId}`);
    if (result?.url) {
      setFormData(prev => ({
        ...prev,
        charPortraitMedia: {
          ...prev.charPortraitMedia,
          [rangeId]: { ...(prev.charPortraitMedia?.[rangeId] || {}), trans: result.url },
        },
      }));
    }
  };

  const handleRemoveIdle = (rangeId) => {
    const updated = { ...formData.charPortraitMedia };
    if (updated[rangeId]) {
      delete updated[rangeId].idle;
      delete updated[rangeId].idleType;
      if (!updated[rangeId].trans) delete updated[rangeId];
    }
    const legacyUpdated = { ...formData.charStagedPortraits };
    delete legacyUpdated[rangeId];
    setFormData(prev => ({ ...prev, charPortraitMedia: updated, charStagedPortraits: legacyUpdated }));
  };

  const handleRemoveTrans = (rangeId) => {
    const updated = { ...formData.charPortraitMedia };
    if (updated[rangeId]) {
      delete updated[rangeId].trans;
      if (!updated[rangeId].idle) delete updated[rangeId];
    }
    setFormData(prev => ({ ...prev, charPortraitMedia: updated }));
  };

  const handleCropChange = (field, value) => {
    setFormData(prev => ({
      ...prev,
      charPortraitCrop: { ...(prev.charPortraitCrop || { scale: 1, offsetX: 0, offsetY: 0 }), [field]: value },
    }));
  };

  // ---- POV derived from the active persona (used to steer LLM enhancement) ----
  const activePersona = personas?.find(p => p.id === settings?.activePersonaId);
  const playerName = activePersona?.displayName || 'The player';
  const personaPronouns = activePersona?.pronouns || 'they/them';
  const activePOV = personaPronouns === 'she/her' ? 'FEMPOV' : personaPronouns === 'he/him' ? 'MALEPOV' : 'ANYPOV';
  const getPovInstruction = () => {
    const genderNote = activePOV === 'FEMPOV' ? `${playerName} is female (she/her).`
      : activePOV === 'MALEPOV' ? `${playerName} is male (he/him).`
      : `${playerName} is unspecified gender (they/them).`;
    return `- ${genderNote} When referring to the player with pronouns, ALWAYS use the [Gender] variable instead of writing literal pronouns. Examples: "looks at [Gender]", "[Gender] eyes", "[Gender] smiles". The [Gender] tag auto-resolves to the correct pronoun form at runtime.`;
  };

  // ---- Welcome message versioning ----
  const getActiveWelcomeMessage = () => {
    const list = activeStory?.welcomeMessages || [];
    if (!list.length) return null;
    return list.find(wm => wm.id === activeStory?.activeWelcomeMessageId) || list[0];
  };
  const handleWelcomeMessageChange = (wmId) => updateStoryField('activeWelcomeMessageId', wmId);
  const handleAddWelcomeMessage = () => {
    const list = activeStory?.welcomeMessages || [];
    const newId = `wm-${Date.now()}`;
    patchActiveStory({ welcomeMessages: [...list, { id: newId, text: '', llmEnhanced: false }], activeWelcomeMessageId: newId });
  };
  const handleDeleteWelcomeMessage = (wmId) => {
    const list = activeStory?.welcomeMessages || [];
    if (list.length <= 1) { alert('Cannot delete the last welcome message'); return; }
    if (!window.confirm('Delete this welcome message version?')) return;
    const filtered = list.filter(wm => wm.id !== wmId);
    const newActiveId = activeStory?.activeWelcomeMessageId === wmId ? filtered[0]?.id : activeStory?.activeWelcomeMessageId;
    patchActiveStory({ welcomeMessages: filtered, activeWelcomeMessageId: newActiveId });
  };
  const handleUpdateWelcomeMessageText = (text) => {
    const list = activeStory?.welcomeMessages || [];
    const id = activeStory?.activeWelcomeMessageId;
    updateStoryField('welcomeMessages', list.map(wm => (wm.id === id ? { ...wm, text } : wm)));
  };
  const handleToggleWelcomeMessageLlm = () => {
    const list = activeStory?.welcomeMessages || [];
    const id = activeStory?.activeWelcomeMessageId;
    const cur = list.find(wm => wm.id === id);
    updateStoryField('welcomeMessages', list.map(wm => (wm.id === id ? { ...wm, llmEnhanced: !cur?.llmEnhanced } : wm)));
  };
  const handleEnhanceWelcomeMessage = async () => {
    if (enhancingWelcomeMessage) { cancelledRef.current.welcomeMessage = true; setEnhancingWelcomeMessage(false); return; }
    const activeWm = getActiveWelcomeMessage();
    const currentText = activeWm?.text || '';
    const description = formData.description || '';
    const personality = formData.personality || '';
    const exampleDialogues = activeStory?.exampleDialogues || [];
    let dialogExamplesSection = '';
    if (exampleDialogues.length > 0) {
      dialogExamplesSection = '\n\nDialog Examples (showing how this character speaks):\n';
      exampleDialogues.forEach((d, idx) => { dialogExamplesSection += `\nExample ${idx + 1}:\n[Player]: ${d.user}\n${formData.name || 'Character'}: ${d.character}\n`; });
    }
    const povInstructions = getPovInstruction();
    const prompt = `You are a creative writing assistant helping to craft an immersive character greeting message.

Character Name: ${formData.name || 'Character'}
${description ? `Description: ${description}` : ''}
${personality ? `Personality: ${personality}` : ''}${dialogExamplesSection}

IMPORTANT INSTRUCTIONS:
- Write the greeting AS THE CHARACTER in first-person perspective
- Use roleplay format: *actions in asterisks* mixed with "dialog in quotes"
- Use [Player] for the player's name and [Gender] for their pronouns (both auto-resolve at runtime)
${povInstructions}
- The greeting should show what the character is doing and saying in the moment
- Make it engaging, sensory, and in-character
- Keep language natural and grounded - avoid purple prose or overly flowery descriptions
${exampleDialogues.length > 0 ? '- Match the speaking style and tone shown in the dialog examples above' : ''}

${currentText ? `Current greeting:\n${currentText}\n\nPlease rewrite and enhance this greeting following the format above. Keep the same general intent but improve the prose, add sensory details, and ensure proper roleplay formatting.` : 'Write a compelling first greeting message from this character\'s perspective. Use the roleplay format with *actions* and "dialog", include [Player] variable where appropriate.'}

Write only the greeting message itself, no explanations or meta-commentary.`;
    try {
      cancelledRef.current.welcomeMessage = false;
      setEnhancingWelcomeMessage(true);
      const response = await api.generateText({ prompt, maxTokens: 500 });
      if (cancelledRef.current.welcomeMessage) return;
      if (response && response.text) handleUpdateWelcomeMessageText(response.text.trim());
    } catch (error) {
      if (cancelledRef.current.welcomeMessage) return;
      alert(`Failed to enhance welcome message: ${error.message}`);
    } finally { setEnhancingWelcomeMessage(false); }
  };

  // ---- Scenario versioning ----
  const getActiveScenario = () => {
    const list = activeStory?.scenarios || [];
    if (!list.length) return null;
    return list.find(sc => sc.id === activeStory?.activeScenarioId) || list[0];
  };
  const handleScenarioChange = (scId) => updateStoryField('activeScenarioId', scId);
  const handleAddScenario = () => {
    const list = activeStory?.scenarios || [];
    const newId = `sc-${Date.now()}`;
    patchActiveStory({ scenarios: [...list, { id: newId, text: '' }], activeScenarioId: newId });
  };
  const handleDeleteScenario = (scId) => {
    const list = activeStory?.scenarios || [];
    if (list.length <= 1) { alert('Cannot delete the last scenario'); return; }
    if (!window.confirm('Delete this scenario version?')) return;
    const filtered = list.filter(sc => sc.id !== scId);
    const newActiveId = activeStory?.activeScenarioId === scId ? filtered[0]?.id : activeStory?.activeScenarioId;
    patchActiveStory({ scenarios: filtered, activeScenarioId: newActiveId });
  };
  const handleUpdateScenarioText = (text) => {
    const list = activeStory?.scenarios || [];
    const id = activeStory?.activeScenarioId;
    updateStoryField('scenarios', list.map(sc => (sc.id === id ? { ...sc, text } : sc)));
  };
  const handleEnhanceScenario = async () => {
    if (enhancingScenario) { cancelledRef.current.scenario = true; setEnhancingScenario(false); return; }
    const activeScenario = getActiveScenario();
    const currentText = activeScenario?.text || '';
    const description = formData.description || '';
    const personality = formData.personality || '';
    const exampleDialogues = activeStory?.exampleDialogues || [];
    let dialogExamplesSection = '';
    if (exampleDialogues.length > 0) {
      dialogExamplesSection = '\n\nDialog Examples (showing character context):\n';
      exampleDialogues.forEach((d, idx) => { dialogExamplesSection += `\nExample ${idx + 1}:\n[Player]: ${d.user}\n${formData.name || 'Character'}: ${d.character}\n`; });
    }
    const povInstructions = getPovInstruction();
    const prompt = `You are a creative writing assistant helping to craft a concise scenario description.

Character Name: ${formData.name || 'Character'}
${description ? `Description: ${description}` : ''}
${personality ? `Personality: ${personality}` : ''}${dialogExamplesSection}

IMPORTANT INSTRUCTIONS:
- Write a simple, descriptive scenario in 1-2 sentences
- Use third-person perspective (describe the situation objectively)
- Use [Player] for the player's name and [Gender] for their pronouns
${povInstructions}
- Focus on setting and situation, not actions or dialog
- Keep it concise and atmospheric
- Use natural, grounded language - avoid purple prose or excessive flowery descriptions
${exampleDialogues.length > 0 ? '- Consider the context and relationship shown in the dialog examples' : ''}

${currentText ? `Current scenario:\n${currentText}\n\nPlease rewrite this scenario following the guidelines above. Keep it brief (1-2 sentences) but vivid.` : 'Write a brief scenario description (1-2 sentences) that sets the scene for this character.'}

Write only the scenario description itself, no explanations.`;
    try {
      cancelledRef.current.scenario = false;
      setEnhancingScenario(true);
      const response = await api.generateText({ prompt, maxTokens: 100 });
      if (cancelledRef.current.scenario) return;
      if (response && response.text) handleUpdateScenarioText(response.text.trim());
    } catch (error) {
      if (cancelledRef.current.scenario) return;
      alert(`Failed to enhance scenario: ${error.message}`);
    } finally { setEnhancingScenario(false); }
  };

  // ---- Story-level example dialogues ----
  const handleAddDialogue = () => {
    if (newDialogue.user.trim() && newDialogue.character.trim()) {
      updateStoryField('exampleDialogues', [...(activeStory?.exampleDialogues || []), newDialogue]);
      setNewDialogue({ user: '', character: '' });
    }
  };
  const handleRemoveDialogue = (index) => {
    updateStoryField('exampleDialogues', (activeStory?.exampleDialogues || []).filter((_, i) => i !== index));
    if (editingDialogueIndex === index) setEditingDialogueIndex(null);
  };
  const handleStartEditDialogue = (index) => {
    const d = activeStory?.exampleDialogues?.[index];
    if (d) { setEditDialogue({ user: d.user, character: d.character }); setEditingDialogueIndex(index); }
  };
  const handleSaveEditDialogue = () => {
    if (editDialogue.user.trim() && editDialogue.character.trim()) {
      updateStoryField('exampleDialogues', (activeStory?.exampleDialogues || []).map((d, i) => (i === editingDialogueIndex ? editDialogue : d)));
      setEditingDialogueIndex(null);
      setEditDialogue({ user: '', character: '' });
    }
  };
  const handleCancelEditDialogue = () => { setEditingDialogueIndex(null); setEditDialogue({ user: '', character: '' }); };

  // ---- Instructor Mode toggle: non-destructive stash/restore ----
  // Story-nested data lives on the active story; we snapshot the whole story object
  // (not fake "story.x" dot-paths) so prereqs/preFill/treeRefs/checkpoints survive.
  const toggleInstructorMode = (on) => {
    setFormData(prev => {
      const activeId = prev.activeStoryId || prev.stories?.[0]?.id;
      const curStory = (prev.stories || []).find(s => s.id === activeId) || prev.stories?.[0] || null;
      if (on) {
        // Entering instructor mode: snapshot ALL standard top-level fields (inverted stash — see
        // pickStandardStash) + the active story.
        const standardStash = { ...pickStandardStash(prev), __story: curStory };
        const restored = prev.instructorStash || { mission: prev.mission || '', instructorDisposition: 'knowledgeable' };
        const restoredStory = prev.instructorStash?.__story;
        const stories = restoredStory
          ? (prev.stories || []).map(s => (s.id === activeId ? restoredStory : s))
          : prev.stories;
        const { __story: _is, ...restoredTop } = restored;
        return {
          ...prev,
          ...restoredTop,
          stories,
          instructor: { ...(prev.instructor || {}), enabled: true },
          multiChar: { enabled: false, characters: [] }, // instructors are single-voice; members hidden, not lost (in stash)
          standardStash,
        };
      }
      // Leaving instructor mode: snapshot the instructor top-level fields + active story; restore the exact standard state.
      const instructorStash = { ...pick(prev, INSTRUCTOR_KEYS), __story: curStory };
      const restored = prev.standardStash || {};
      const { __story: restoredStory, ...restoredTop } = restored;
      const stories = restoredStory
        ? (prev.stories || []).map(s => (s.id === activeId ? restoredStory : s))
        : prev.stories;
      return {
        ...prev,
        ...restoredTop,
        stories,
        instructor: { ...(prev.instructor || {}), enabled: false },
        instructorStash,
      };
    });
  };

  // ---- Members (standard → group) ----
  const setMembers = (next) => setFormData(prev => ({
    ...prev,
    // >1 member: preserve the explicit Single/Group choice (default group when unset). 1 member: never group.
    multiChar: { ...(prev.multiChar || {}), enabled: next.length > 1 ? (prev.multiChar?.enabled ?? true) : false, characters: next },
  }));
  const addMember = () => {
    // Seed new members from the base card's description/personality/portrait (editable per-member) instead of blank.
    const next = [...members, { id: `m-${Date.now()}`, name: '', description: formData.description || '', personality: formData.personality || '', portrait: formData.avatar || '' }];
    setMembers(next);
    setSelectedMemberIndex(next.length - 1);
  };
  const updateMember = (i, patch) => setMembers(members.map((m, idx) => (idx === i ? { ...m, ...patch } : m)));
  const removeMember = (i) => {
    const next = members.filter((_, idx) => idx !== i);
    setMembers(next);
    setSelectedMemberIndex(Math.max(0, Math.min(selectedMemberIndex, next.length - 1)));
  };

  // Map any SwellD-shaped character into a new member (identity + persona prose + example dialogues).
  const memberFromCharacter = (src) => {
    const srcStory = src.stories?.find(s => s.id === src.activeStoryId) || src.stories?.[0];
    return {
      id: `m-${Date.now()}`,
      name: src.name || '',
      description: src.description || '',
      personality: src.personality || '',
      gender: src.gender || '',
      portrait: src.avatar || '',
      exampleDialogues: (srcStory?.exampleDialogues || src.exampleDialogues || []).map(e => ({ user: e.user || '', character: e.character || '' })),
    };
  };
  const addMemberFrom = (src) => {
    const next = [...members, memberFromCharacter(src)];
    setMembers(next);
    setSelectedMemberIndex(next.length - 1);
  };

  // ---- Import SwellD card → member: two-pane picker (list | portrait + description) ----
  const openSwellDPicker = async () => {
    let list = [];
    try {
      const res = await api.getCharacters?.();
      list = Array.isArray(res) ? res : (res?.characters || []);
    } catch (e) { /* non-fatal */ }
    const singles = (list || []).filter(c => c.id !== formData.id && !c.multiChar?.enabled && !c.instructor?.enabled);
    if (!singles.length) { alert('No single-character cards available to import.'); return; }
    setSwellDList(singles);
    setSelectedSwellDId(singles[0].id);
    setShowSwellDPicker(true);
  };
  const confirmSwellDImport = () => {
    const src = swellDList.find(c => c.id === selectedSwellDId);
    if (src) addMemberFrom(src);
    setShowSwellDPicker(false);
  };

  // ---- Import V2/V3 card file (.png/.json) → member (no-persist server conversion) ----
  const handleV2V3Import = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportingV2V3(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`${API_BASE}/api/convert/character-card`, { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok || !data?.character) throw new Error(data?.error || 'Conversion failed');
      addMemberFrom(data.character);
    } catch (err) {
      alert(`Could not import card: ${err.message || 'unknown error'}`);
    } finally {
      setImportingV2V3(false);
    }
  };

  // Extract a member into its own standalone single-character card.
  const saveMemberAsCard = async (i) => {
    const m = members[i];
    if (!m) return;
    if (!m.name?.trim()) { alert('Give the member a name first.'); return; }
    const card = {
      name: m.name.trim(),
      avatar: m.portrait || '',
      gender: m.gender || '',
      description: m.description || '',
      personality: m.personality || '',
      multiChar: { enabled: false, characters: [] },
      instructor: { enabled: false },
      stories: [{ id: 'story-1', name: 'Story', exampleDialogues: m.exampleDialogues || [], checkpointProfiles: [] }],
      activeStoryId: 'story-1',
    };
    try {
      await api.createCharacter?.(card);
      alert(`Saved "${m.name}" as its own card.`);
    } catch (e) {
      alert('Could not save member as card: ' + (e?.message || 'unknown error'));
    }
  };

  const handleMemberPortrait = (i, file) => {
    if (!file || !file.type.startsWith('image/')) { alert('Please upload an image file'); return; }
    const reader = new FileReader();
    reader.onload = (ev) => { cropTargetRef.current = i; setUploadedImage(ev.target.result); setShowCropModal(true); };
    reader.readAsDataURL(file);
  };
  const handleCropSave = (cropped) => {
    const i = cropTargetRef.current;
    if (i === 'avatar') {
      set({ avatar: cropped });
    } else if (i != null) {
      updateMember(i, { portrait: cropped });
    }
    setShowCropModal(false); setUploadedImage(null); cropTargetRef.current = null;
  };

  // ---- Base-character avatar (top-level formData.avatar) ----
  const avatarFileInputRef = useRef(null);
  const handleAvatarClick = () => avatarFileInputRef.current?.click();
  const handleAvatarUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { alert('Please upload an image file'); return; }
    const reader = new FileReader();
    reader.onload = (ev) => { cropTargetRef.current = 'avatar'; setUploadedImage(ev.target.result); setShowCropModal(true); };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // ---- Instructor Card Library entries (constantReminders/globalReminders) ----
  // Canonical card-lore field is constantReminders (the only one the backend reads). The old
  // editor mirrored every write into globalReminders too — stop that; read-fallback keeps old
  // cards working and the stale mirror key is dropped on the next write.
  const ownEntries = formData.constantReminders || formData.globalReminders || [];
  const setOwnEntries = (next) => setFormData(prev => {
    const { globalReminders: _legacyMirror, ...rest } = prev;
    return { ...rest, constantReminders: next };
  });
  const handleAddReminder = () => { setEditingReminderId(null); setReminderForm(emptyReminderForm()); setShowReminderForm(true); };
  const handleEditReminder = (r) => {
    setEditingReminderId(r.id);
    setReminderForm({
      name: r.name, text: r.text, target: r.target || 'character', keys: r.keys || [], secondaryKeys: r.secondaryKeys || [],
      logic: r.logic || 'and_any', probability: r.probability == null ? 100 : r.probability, group: r.group || '',
      recurse: r.recurse !== false, caseSensitive: r.caseSensitive || false,
      priority: r.priority !== undefined ? r.priority : 100, scanDepth: r.scanDepth !== undefined ? r.scanDepth : 10,
    });
    setShowReminderForm(true);
  };
  const handleDeleteReminder = (id) => { if (window.confirm('Delete this entry?')) setOwnEntries(ownEntries.filter(r => r.id !== id)); };
  const handleToggleReminder = (id, enabled) => setOwnEntries(ownEntries.map(r => (r.id === id ? { ...r, enabled } : r)));
  const handleSaveReminder = () => {
    if (!reminderForm.name.trim() || !reminderForm.text.trim()) { alert('Title and content are required'); return; }
    const keys = reminderForm.keys || [];
    const fields = {
      name: reminderForm.name, text: reminderForm.text, target: reminderForm.target, keys,
      secondaryKeys: reminderForm.secondaryKeys || [], logic: reminderForm.logic || 'and_any',
      probability: reminderForm.probability === '' || reminderForm.probability == null ? 100 : Number(reminderForm.probability),
      group: (reminderForm.group || '').trim(), recurse: reminderForm.recurse !== false,
      caseSensitive: reminderForm.caseSensitive || false,
      priority: reminderForm.priority !== undefined ? reminderForm.priority : 100,
      scanDepth: reminderForm.scanDepth !== undefined ? reminderForm.scanDepth : 10,
      constant: keys.length === 0,
    };
    if (editingReminderId) setOwnEntries(ownEntries.map(r => (r.id === editingReminderId ? { ...r, ...fields } : r)));
    else setOwnEntries([...ownEntries, { id: `reminder-${Date.now()}`, enabled: true, ...fields }]);
    setShowReminderForm(false); setEditingReminderId(null); setReminderForm(emptyReminderForm());
  };
  const handleCancelReminderEdit = () => { setShowReminderForm(false); setEditingReminderId(null); setReminderForm(emptyReminderForm()); };

  // ---- Lorebook import (V2/V3 character_book + SillyTavern world info) ----
  const handleLorebookImportClick = () => { lorebookFileInputRef.current?.click(); };
  const handleLorebookImport = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportingLorebook(true);
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      // Support multiple formats:
      // 1. V2/V3 character_book with array entries
      // 2. SillyTavern world info with object entries
      // 3. Direct array of entries
      let entries = [];
      if (data.character_book?.entries && Array.isArray(data.character_book.entries)) {
        entries = data.character_book.entries;
      } else if (data.character_book?.entries && typeof data.character_book.entries === 'object') {
        entries = Object.values(data.character_book.entries);
      } else if (data.data?.character_book?.entries && Array.isArray(data.data.character_book.entries)) {
        entries = data.data.character_book.entries;
      } else if (data.data?.character_book?.entries && typeof data.data.character_book.entries === 'object') {
        entries = Object.values(data.data.character_book.entries);
      } else if (data.entries && Array.isArray(data.entries)) {
        entries = data.entries;
      } else if (data.entries && typeof data.entries === 'object') {
        entries = Object.values(data.entries);
      } else if (Array.isArray(data)) {
        entries = data;
      } else {
        throw new Error('Invalid lorebook format. Expected character_book.entries or entries object/array.');
      }
      if (!Array.isArray(entries)) throw new Error('Lorebook entries must be an array.');
      const newReminders = entries
        .filter(entry => entry.enabled !== false && entry.disable !== true)
        .map(entry => ({
          id: `reminder-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
          name: entry.name || entry.comment || 'Lorebook Entry',
          text: entry.content || entry.value || '',
          target: 'character',
          enabled: true,
          constant: entry.constant === true || (entry.selective !== undefined && !entry.selective),
          keys: entry.keys || entry.key || [],
          caseSensitive: entry.caseSensitive || entry.case_sensitive || false,
          priority: entry.priority !== undefined ? entry.priority : (entry.insertion_order || entry.order || 100),
          scanDepth: entry.extensions?.scan_depth || entry.scanDepth || entry.depth || 10,
        }));
      if (newReminders.length === 0) throw new Error('No valid lorebook entries found in file.');
      setOwnEntries([...ownEntries, ...newReminders]);
      alert(`Successfully imported ${newReminders.length} lorebook entries as Library.`);
    } catch (error) {
      console.error('Failed to import lorebook:', error);
      alert(error.message || 'Failed to import lorebook file');
    } finally {
      setImportingLorebook(false);
      if (lorebookFileInputRef.current) lorebookFileInputRef.current.value = '';
    }
  };

  const toggleInstructorGroup = (id) => setFormData(prev => {
    const cur = prev.instructorLibraryGroupIds || [];
    const has = cur.includes(id);
    return { ...prev, instructorLibraryGroupIds: has ? cur.filter(g => g !== id) : [...cur, id] };
  });

  // ---- Custom Buttons editor (ported from CharacterEditorModal) ----
  const buttons = useMemo(() => formData.buttons || [], [formData.buttons]);
  const getNextButtonId = () => {
    const existingIds = buttons.map(b => b.buttonId).filter(id => typeof id === 'number');
    return existingIds.length === 0 ? 1 : Math.max(...existingIds) + 1;
  };
  const [showButtonAdvanced, setShowButtonAdvanced] = useState(false);
  // New buttons start with one "Steps" script — the same step editor used everywhere else.
  const handleAddButton = () => { setEditingButtonId(null); setButtonForm({ name: '', buttonId: getNextButtonId(), actions: [{ type: 'run_tree', config: {} }], enabled: true }); setShowButtonForm(true); setShowButtonAdvanced(false); };
  const handleToggleButton = (buttonId, enabled) => setFormData(prev => ({ ...prev, buttons: (prev.buttons || []).map(b => (b.buttonId === buttonId ? { ...b, enabled } : b)) }));
  const handleEditButton = (button) => { setEditingButtonId(button.buttonId); setButtonForm(JSON.parse(JSON.stringify(button))); setShowButtonForm(true); setShowButtonAdvanced(false); };
  const handleDeleteButton = (buttonId) => { if (window.confirm('Delete this button?')) setFormData(prev => ({ ...prev, buttons: (prev.buttons || []).filter(b => b.buttonId !== buttonId) })); };
  const handleSaveButton = () => {
    if (!buttonForm.name.trim()) { alert('Button name is required'); return; }
    setFormData(prev => {
      const cur = prev.buttons || [];
      return editingButtonId !== null
        ? { ...prev, buttons: cur.map(b => (b.buttonId === editingButtonId ? buttonForm : b)) }
        : { ...prev, buttons: [...cur, buttonForm] };
    });
    setShowButtonForm(false); setEditingButtonId(null); setButtonForm({ name: '', buttonId: null, actions: [] });
  };
  const handleCancelButtonEdit = () => { setShowButtonForm(false); setEditingButtonId(null); setButtonForm({ name: '', buttonId: null, actions: [] }); };
  const handleAddAction = () => setButtonForm({ ...buttonForm, actions: [...buttonForm.actions, { type: 'message', config: {} }] });
  const handleUpdateAction = (index, field, value) => {
    const updated = [...buttonForm.actions];
    if (field === 'type') updated[index] = { type: value, config: {} };
    else { const cur = updated[index]; updated[index] = { ...cur, config: { ...(cur.config || {}), [field]: value } }; }
    setButtonForm({ ...buttonForm, actions: updated });
  };
  const handleDeleteAction = (index) => setButtonForm({ ...buttonForm, actions: buttonForm.actions.filter((_, i) => i !== index) });
  const handleMoveAction = (index, direction) => {
    if (direction === 'up' && index === 0) return;
    if (direction === 'down' && index === buttonForm.actions.length - 1) return;
    const updated = [...buttonForm.actions];
    const ni = direction === 'up' ? index - 1 : index + 1;
    [updated[index], updated[ni]] = [updated[ni], updated[index]];
    setButtonForm({ ...buttonForm, actions: updated });
  };

  // ---- Persona-fy: one-way identity-only snapshot into a NEW persona ----
  const personafy = async () => {
    if (!formData.name?.trim()) { alert('Give the card a name first.'); return; }
    try {
      // name is REQUIRED by the backend validator; displayName mirrors it. Identity-only —
      // do NOT forward personality/mission/exampleDialogues or any AI fields into the persona.
      await api.createPersona({
        name: formData.name,
        displayName: formData.name,
        avatar: formData.avatar || '',
        appearance: formData.description || '',
      });
      alert(`Created a new persona "${formData.name}" (identity snapshot).\nNote: the character description was copied verbatim into the persona's appearance and may need trimming.`);
    } catch (e) {
      alert('Could not create persona: ' + (e?.message || 'unknown error'));
    }
  };

  // ---- Versioning CRUD (saved full-card snapshots) ----
  // Fixed semantics: loading CONFIRMS before clobbering the form; deleting confirms + detaches
  // activeVersionId (it used to keep pointing at the deleted snapshot → blank select); versions
  // can be renamed and updated in place ("Save New" was the only op, so iterating piled up
  // "Version 1..N" and edits silently diverged from the snapshot the select claimed was loaded).
  const versions = formData.versions || [];
  const saveVersion = () => {
    const name = window.prompt('Name for this version snapshot:', `Version ${versions.length + 1}`);
    if (name === null) return;
    const id = `v-${Date.now()}`;
    const { versions: _v, activeVersionId: _a, ...config } = formData;
    set({ versions: [...versions, { id, name: name.trim() || `Version ${versions.length + 1}`, savedAt: Date.now(), config }], activeVersionId: id });
  };
  const updateVersion = () => {
    const id = formData.activeVersionId;
    const v = versions.find(x => x.id === id);
    if (!v) return;
    if (!window.confirm(`Overwrite "${v.name}" with the current form state?`)) return;
    const { versions: _v, activeVersionId: _a, ...config } = formData;
    set({ versions: versions.map(x => (x.id === id ? { ...x, savedAt: Date.now(), config } : x)) });
  };
  const renameVersion = () => {
    const id = formData.activeVersionId;
    const v = versions.find(x => x.id === id);
    if (!v) return;
    const name = window.prompt('Rename version:', v.name || '');
    if (name === null || !name.trim()) return;
    set({ versions: versions.map(x => (x.id === id ? { ...x, name: name.trim() } : x)) });
  };
  const loadVersion = (id) => {
    if (!id) { set({ activeVersionId: '' }); return; } // detach to "(current)" without touching the form
    const v = versions.find(x => x.id === id);
    if (!v) return;
    if (!window.confirm(`Load "${v.name}"? The editor will be replaced with that snapshot — unsaved edits to the current state are lost.`)) return;
    setFormData(prev => ({ ...v.config, versions: prev.versions, activeVersionId: id }));
  };
  const deleteVersion = (id) => {
    const v = versions.find(x => x.id === id);
    if (!v) return;
    if (!window.confirm(`Delete version "${v.name}"? Only the snapshot is removed — the current form is unchanged.`)) return;
    set({ versions: versions.filter(x => x.id !== id), activeVersionId: formData.activeVersionId === id ? '' : formData.activeVersionId });
  };

  // ---- Character Variables (Library tab): named vars with a default value that loads on New Session.
  // Reference anywhere with [CharVar:Name]; a "Set CharVar" trigger mutates them mid-session. ----
  const charVariables = formData.charVariables || [];
  const addCharVar = () => set({ charVariables: [...charVariables, { id: `cv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, name: '', value: '' }] });
  const updateCharVar = (id, field, val) => set({ charVariables: charVariables.map(v => (v.id === id ? { ...v, [field]: val } : v)) });
  const deleteCharVar = (id) => set({ charVariables: charVariables.filter(v => v.id !== id) });

  // ---- Button Sets (swap whole sets of custom buttons; isolated by card mode) ----
  // The working buttons live in formData.buttons (backend + existing CRUD use them). A set is a
  // named snapshot tagged with a mode; loading copies its buttons into formData.buttons. Saving on
  // the card syncs the active set's buttons so edits to a loaded set persist.
  const buttonSets = formData.buttonSets || [];
  const modeButtonSets = buttonSets.filter(s => (s.mode || 'single') === cardMode);
  const activeButtonSet = buttonSets.find(s => s.id === formData.activeButtonSetId && (s.mode || 'single') === cardMode) || null;
  const saveButtonSet = () => {
    const name = window.prompt('Name this button set:', `Set ${modeButtonSets.length + 1}`);
    if (name === null) return;
    const id = `bs-${Date.now()}`;
    const newSet = { id, name: name.trim() || `Set ${modeButtonSets.length + 1}`, mode: cardMode, buttons: JSON.parse(JSON.stringify(formData.buttons || [])) };
    set({ buttonSets: [...buttonSets, newSet], activeButtonSetId: id });
  };
  const loadButtonSet = (id) => {
    if (!id) { set({ activeButtonSetId: '' }); return; }
    const bs = buttonSets.find(s => s.id === id);
    if (bs) set({ buttons: JSON.parse(JSON.stringify(bs.buttons || [])), activeButtonSetId: id });
  };
  const updateButtonSet = () => {
    if (!activeButtonSet) return;
    set({ buttonSets: buttonSets.map(s => (s.id === activeButtonSet.id ? { ...s, buttons: JSON.parse(JSON.stringify(formData.buttons || [])) } : s)) });
  };
  const renameButtonSet = () => {
    if (!activeButtonSet) return;
    const name = window.prompt('Rename button set:', activeButtonSet.name);
    if (!name) return;
    set({ buttonSets: buttonSets.map(s => (s.id === activeButtonSet.id ? { ...s, name: name.trim() } : s)) });
  };
  const deleteButtonSet = () => {
    if (!activeButtonSet) return;
    if (!window.confirm('Delete this button set? The buttons currently loaded stay until you change them.')) return;
    set({ buttonSets: buttonSets.filter(s => s.id !== activeButtonSet.id), activeButtonSetId: '' });
  };

  // Shipped default characters are read-only (backend rejects edits too). The editor becomes a
  // viewer with a "Duplicate to Edit" action that spins off an editable custom copy.
  const isDefaultReadOnly = !!character?._isDefault;

  const handleSave = () => {
    if (isDefaultReadOnly) return; // guarded in the UI, but never save a default
    // Sync the active set's buttons with the working buttons so edits to a loaded set persist.
    const data = activeButtonSet
      ? { ...formData, buttonSets: buttonSets.map(s => (s.id === activeButtonSet.id ? { ...s, buttons: formData.buttons || [] } : s)) }
      : formData;
    onSave?.(data);
  };

  const handleDuplicateToEdit = async () => {
    try {
      const { id, _isDefault, createdAt, updatedAt, activeVersionId, versions, ...charData } = formData;
      await api.createCharacter({ ...charData, name: `${formData.name || 'Character'} (Copy)` });
      onClose?.(); // the new editable copy now appears in the list
    } catch (e) {
      console.error('Duplicate failed:', e);
      alert('Failed to duplicate character.');
    }
  };

  // Tabs depend on mode (the "face" change). Standard and Instructor get SEPARATE Library/Checkpoint tabs.
  // In group Individual-Responses mode, attributes are set PER MEMBER (in the Members tab), so the
  // shared Attributes tab is hidden.
  // Classic checkpoint ranges tab only while the story still HAS unconverted range content.
  const hasClassicRanges = useMemo(() => !!activeStory && !activeStory.checkpointsMigrated && !!convertStoryCheckpointsToBeats(activeStory),
    [activeStory?.checkpointProfiles, activeStory?.checkpointsMigrated, activeStory?.characterCheckpoints]);
  const tabs = useMemo(() => ([
    { id: 'main', label: 'Main' },
    ...(isInstructorMode ? [{ id: 'instructor', label: 'Instructor Settings' }] : []),
    ...(isInstructorMode ? [] : [{ id: 'members', label: isGroup ? 'Members' : 'Member' }]),
    ...((isGroup && !isInstructorMode) ? [{ id: 'interactions', label: 'Interactions' }] : []),
    // Single cards: traits + every inflation setting in one tab. Groups: the shared pump settings
    // (each member's traits & desires live on the Members tab). Instructors: none.
    ...(isInstructorMode ? [] : [{ id: 'attributes', label: isGroup ? 'Inflation' : 'Traits & Inflation' }]),
    ...((!isInstructorMode && pumpUiActive && !isGroup) ? [{ id: 'charPortraits', label: 'Staged Portraits' }] : []),
    ...(isInstructorMode ? [] : [{ id: 'directions', label: 'Directions' }]),
    ...(isInstructorMode ? [] : [{ id: 'scene', label: 'Scene' }]),
    { id: 'beats', label: 'Beats & Events' },
    // Checkpoints are retired (cards convert to Beats & Events on save/startup); instructors keep theirs.
    ...(isInstructorMode ? [{ id: 'checkpoints', label: 'Checkpoints' }] : []),
    { id: 'library', label: 'Library' },
    { id: 'events', label: 'Custom Buttons' },
    { id: 'minigames', label: 'MiniGames' },
    { id: 'media', label: 'Media' },
  ]), [isInstructorMode, isGroup, pumpUiActive, hasClassicRanges]);

  // If the active tab disappears (e.g. Attributes/Staged Portraits hidden after switching to group /
  // individual mode), fall back to Main so the body isn't left blank.
  useEffect(() => { if (!tabs.some(t => t.id === activeTab)) setActiveTab('main'); }, [tabs, activeTab]);
  // Phones: the tab strip scrolls sideways — keep the selected tab visible (only the strip scrolls).
  useEffect(() => {
    const el = document.querySelector('.character-modal-tabs .modal-tab.active');
    const strip = el?.parentElement;
    if (!el || !strip || strip.scrollWidth <= strip.clientWidth) return;
    strip.scrollTo({ left: Math.max(0, el.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2), behavior: 'smooth' });
  }, [activeTab]);

  if (!isOpen) return null;
  const member = members[selectedMemberIndex] || members[0];

  // ---- Card-level switches shared by standard AND instructor cards ----
  // Instructor auto-reply defaults ON when unset (mirrors backend resolveCardAutoReply);
  // standard cards default OFF.
  const autoReplyChecked = isInstructorMode
    ? (activeStory?.autoReplyEnabled ?? true)
    : (activeStory?.autoReplyEnabled || false);
  const autoReplyToggle = (
    <div className="story-field auto-reply-field">
      <label className="toggle-switch">
        <input
          type="checkbox"
          checked={autoReplyChecked}
          onChange={(e) => updateStoryField('autoReplyEnabled', e.target.checked)}
        />
        <span className="toggle-slider"></span>
      </label>
      <div className="auto-reply-text">
        <span className="auto-reply-label">Auto Reply</span>
        <span className="auto-reply-hint">
          {isInstructorMode
            ? 'Instructor replies automatically after each player message (instructors default to ON)'
            : 'Automatically send character response after player message'}
        </span>
      </div>
    </div>
  );
  const aiPumpToggle = (
    <div className="story-field auto-reply-field">
      <label className="toggle-switch">
        <input
          type="checkbox"
          checked={activeStory?.allowLlmDeviceAccess !== false} /* undefined = enforced ON (inherit) — the box shows what the backend actually does */
          onChange={(e) => updateStoryField('allowLlmDeviceAccess', e.target.checked)}
          disabled={!settings?.globalCharacterControls?.allowLlmDeviceControl}
        />
        <span className="toggle-slider"></span>
      </label>
      <div className="auto-reply-text">
        <span className="auto-reply-label">AI Pump Control</span>
        <span className="auto-reply-hint">
          {settings?.globalCharacterControls?.allowLlmDeviceControl
            ? 'Allow this character to trigger device commands via LLM responses'
            : 'Enable "Allow LLM Device Control" in Settings → Global first'}
        </span>
      </div>
    </div>
  );


  // ---- Session setup (Scene tab; instructors get a short version on Main): skin, one card per person
  // with starting capacity + starting scene state, gauge, auto-track, memory, auto-capacity speed. ----
  const renderSessionSetup = (forInstructor) => {
    const sss = activeStory?.startingSceneState || {};
    const setSS = (key, field, v) => updateStoryField('startingSceneState', { ...sss, [key]: { ...(sss[key] || {}), [field]: v } });
    const caps = activeStory?.charStartingCapacities || {};
    const rowsSS = isGroup
      ? members.filter(m => m?.name).map(m => ({ key: m.id === members[0]?.id ? 'base' : m.id, name: m.name, pumpable: !!m.isPumpable }))
      : [{ key: 'base', name: formData.name || 'Character', pumpable: !!formData.isPumpable }];
    const capSlider = (label, value, onChange) => (
      <label className="ss-field ss-wide ss-cap">
        <span>{label} — {value || 0}%</span>
        <input type="range" min="0" max="100" step="5" value={value || 0} onChange={(e) => onChange(parseInt(e.target.value, 10))} />
      </label>
    );
    return (
      <div className="session-setup">
        <h4 style={{ margin: '8px 0 4px' }}>Session setup</h4>
        <p className="section-hint" style={{ marginTop: 0 }}>Starting values when a new session begins with this story. Everything here can change live in chat (⚙) or from triggers.</p>
        <div className="form-group">
          <label>Session Skin</label>
          <select value={activeStory?.skinId || ''} onChange={(e) => updateStoryField('skinId', e.target.value || '')}>
            <option value="">SwellDreams (Default)</option>
            {availableSkins.filter(sk => sk.id !== 'swelldreams-default').map(sk => (
              <option key={sk.id} value={sk.id}>{sk.name}{sk.builtIn ? ' (Built-in)' : ''}</option>
            ))}
          </select>
        </div>
        {forInstructor ? (
          <div className="form-group">{capSlider('Player starting capacity', activeStory?.startingCapacity, (v) => updateStoryField('startingCapacity', v))}</div>
        ) : (
          <>
            <OutfitDatalist />
            <p className="section-hint" style={{ margin: '0 0 4px' }}>Per person. Leave anything blank for nothing; restraint describes how ("wrists cuffed behind her back"), blank = free.</p>
            <div className="ss-people">
              {[{ key: 'player', name: 'Player', isPlayer: true, pumpable: true }, ...rowsSS].map(r => {
                const v = sss[r.key] || {};
                return (
                  <div key={`ss-${r.key}`} className="ss-person">
                    <div className="ss-person-name" title={r.name}>{r.name}</div>
                    <div className="ss-grid">
                      {r.isPlayer
                        ? capSlider('Starting capacity', activeStory?.startingCapacity, (val) => updateStoryField('startingCapacity', val))
                        : r.pumpable && capSlider('Starting capacity', caps[r.key], (val) => updateStoryField('charStartingCapacities', { ...caps, [r.key]: val }))}
                      {!r.isPlayer && (
                        <label className="ss-field">
                          <span>Emotion</span>
                          <select value={v.emotion || 'neutral'} onChange={(e) => setSS(r.key, 'emotion', e.target.value)}>
                            {EMOTIONS.map(em => <option key={em.key} value={em.key}>{em.label}</option>)}
                          </select>
                        </label>
                      )}
                      <label className="ss-field ss-wide">
                        <span>Outfit</span>
                        <input type="text" placeholder="e.g. nude, a hospital gown" list="outfit-presets" value={v.outfit || ''} onChange={(e) => setSS(r.key, 'outfit', e.target.value)} />
                      </label>
                      <label className="ss-field ss-wide">
                        <span>Restraint</span>
                        <input type="text" placeholder="blank = free, e.g. wrists cuffed behind her back" value={v.restraint || ''} onChange={(e) => setSS(r.key, 'restraint', e.target.value)} />
                      </label>
                      {r.pumpable && (<>
                        <label className="ss-field">
                          <span>Nozzle at start</span>
                          <select value={v.nozzle || ''} onChange={(e) => setSS(r.key, 'nozzle', e.target.value)}>
                            <option value="">Not specified</option><option value="in">Inserted</option><option value="out">Not inserted</option>
                          </select>
                        </label>
                        <label className="ss-field">
                          <span>Pump device</span>
                          <select value={v.pumpDevice || ''} onChange={(e) => setSS(r.key, 'pumpDevice', e.target.value)}>
                            <option value="">Default</option>
                            {PUMP_DEVICE_OPTIONS.map(o => <option key={o.value} value={o.value} title={o.desc}>{o.label}</option>)}
                          </select>
                          {PUMP_DEVICE_OPTIONS.find(o => o.value === v.pumpDevice)?.desc && <small className="ss-hint">{PUMP_DEVICE_OPTIONS.find(o => o.value === v.pumpDevice).desc}</small>}
                        </label>
                        {FLUID_PUMP_DEVICES.includes(v.pumpDevice) && (
                          <label className="ss-field">
                            <span>Fluid</span>
                            <select value={v.pumpFluid || 'water'} onChange={(e) => setSS(r.key, 'pumpFluid', e.target.value)}>
                              {PUMP_FLUID_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          </label>
                        )}
                        <label className="ss-field">
                          <span>Operated by</span>
                          <select value={['', 'self', 'auto', ...[{ name: '[Player]' }, ...rowsSS].map(x => x.name)].includes(v.pumpOperator || '') ? (v.pumpOperator || '') : '__custom'}
                            onChange={(e) => setSS(r.key, 'pumpOperator', e.target.value === '__custom' ? (v.pumpOperator || '') : e.target.value)}>
                            <option value="">Not specified</option>
                            <option value="self">{r.name} (self)</option>
                            {!r.isPlayer && <option value="[Player]">Player</option>}
                            {rowsSS.filter(x => x.key !== r.key).map(x => <option key={x.key} value={x.name}>{x.name}</option>)}
                            {v.pumpOperator && !['self', 'auto', '[Player]', ...rowsSS.map(x => x.name)].includes(v.pumpOperator) && <option value="__custom">{v.pumpOperator}</option>}
                          </select>
                        </label>
                        {!r.isPlayer && (devices || []).some(d => d.deviceType === 'PUMP' && !d.isPrimaryPump) && (
                          <label className="ss-field">
                            <span>Real pump</span>
                            <select value={v.hardwareDeviceId || ''} onChange={(e) => setSS(r.key, 'hardwareDeviceId', e.target.value)}>
                              <option value="">None (simulated)</option>
                              {(devices || []).filter(d => d.deviceType === 'PUMP' && !d.isPrimaryPump).map(d => { const dv = d.id || d.deviceId || d.ip; return <option key={dv} value={dv}>{d.label || d.name || dv}</option>; })}
                            </select>
                          </label>
                        )}
                      </>)}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="form-group">
              <label className="inline-check">
                <input type="checkbox" checked={!!activeStory?.gaugeVisible} onChange={(e) => updateStoryField('gaugeVisible', e.target.checked)} />
                Readable gauge in the scene
              </label>
              <p className="section-hint">Off: characters never say a capacity % or volume — they describe how the belly looks and feels. Turn on when a dial, readout or marked bag is visible to them (or flip it mid-scene with the "Readable Gauge in Scene" trigger).</p>
            </div>
            <div className="form-group">
              <label className="inline-check">
                <input type="checkbox" checked={!!activeStory?.autoTrack} onChange={(e) => updateStoryField('autoTrack', e.target.checked)} />
                Auto-track scene state from the story
              </label>
              <p className="section-hint">After each character reply, a quick background check updates outfits (incl. nude), restraints, nozzle in/out, emotions and story devices when the reply clearly changes them — with a 📝 note in chat. One short extra AI call per reply.</p>
            </div>
          </>
        )}
        <div className="form-group">
          <label className="inline-check">
            <input type="checkbox" checked={activeStory?.memoryEnabled === true} onChange={(e) => updateStoryField('memoryEnabled', e.target.checked)} />
            Remember past sessions (long-term memory)
          </label>
          <p className="section-hint">Remembers earlier sessions with this persona (a recap of each plus relevant past moments). Switches itself on once a long chat starts moving older messages to memory. Leave off for scenes that restart from the same opening. See and edit it in chat → ⚙ → 🧠 Memory.</p>
        </div>
        <div className="form-group">
          <label>Auto-Capacity Speed — {(activeStory?.startingCapacityModifier || 1.0).toFixed(2)}x</label>
          <input type="range" min="0.25" max="2" step="0.25" value={activeStory?.startingCapacityModifier || 1.0}
            onChange={(e) => updateStoryField('startingCapacityModifier', parseFloat(e.target.value))} />
          <p className="section-hint">How fast capacity rises in auto-mode.</p>
        </div>
      </div>
    );
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal character-editor-modal" onClick={(e) => e.stopPropagation()}>
        {/* ---- Header: name + Instructor Mode + Version CRUD ---- */}
        <div className="character-modal-header">
          <h3>{character ? 'Edit Character' : 'New Character'} <span className="section-hint">(SwellD unified)</span></h3>
          <button className="modal-close" onClick={onClose}>×</button>
        </div>

        <div className="character-modal-subbar" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', padding: '8px 16px' }}>
          <label className="tree-check" style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <input type="checkbox" checked={isInstructorMode} onChange={(e) => toggleInstructorMode(e.target.checked)} />
            Instructor Mode
          </label>
        </div>

        {/* ---- Tabs ---- */}
        <div className="modal-tabs character-modal-tabs">
          {tabs.map(t => (
            <button key={t.id} type="button" className={`modal-tab ${activeTab === t.id ? 'active' : ''}`} onClick={() => setActiveTab(t.id)}>{t.label}</button>
          ))}
          <button type="button" className={`modal-tab vars-tab ${showVars ? 'active' : ''}`} onClick={() => setShowVars(v => !v)}
            title="Variables you can use in any text field ([Player], [CharCapacity:Name], [If …] …)">[x] Variables</button>
        </div>
        {showVars && (
          <div className="vars-panel">
            <div className="vars-panel-head"><strong>Variables</strong> <span className="section-hint">— usable in any text field on any tab</span>
              <button type="button" className="modal-close" onClick={() => setShowVars(false)}>×</button></div>
            <div style={{ marginTop: '6px', lineHeight: 1.6 }}>
                      <strong>Names</strong><br/>
                      <code>[Player]</code> / <code>{'{{user}}'}</code> — Player persona name<br/>
                      <code>[Char]</code> / <code>{'{{char}}'}</code> — Active character / card name<br/>
                      <code>[Group]</code> — Every group member as a natural list ("X, Y, and Z"); single cards → the character's name<br/>
                      <code>[Gender]</code> — Persona pronoun, grammar-aware (he/him/his · she/her/hers · they/them/their)<br/>
                      <code>[SelectedChar]</code> — Member picked by a tree's Select Member popup; resets to the base character at each tree run<br/>
                      <strong>Capacity &amp; state</strong><br/>
                      <code>[Capacity]</code> — Player inflation % (0-100)<br/>
                      <code>[CharCapacity]</code> / <code>{'{{charCapacity}}'}</code> — Base character inflation %<br/>
                      <code>[CharCapacity:Name]</code> — A group member's inflation % (name or id; nests: <code>[CharCapacity:[SelectedChar]]</code>)<br/>
                      <code>[Pain]</code> / <code>[Feeling]</code> — Pain as a label (None → Excruciating)<br/>
                      <code>[PainLevel]</code> — Player pain as a number 0-10 (scaled by the persona's Pain Tolerance)<br/>
                      <code>[CharPain]</code> / <code>[CharPain:Name]</code>, <code>[CharPainLevel:Name]</code> — A character's pain label / 0-10 (their Pain Tolerance)<br/>
                      <code>[Emotion]</code> — Player's current emotion · <code>[CharEmotion]</code> / <code>[CharEmotion:Name]</code> — a character's<br/>
                      <code>[Outfit]</code>, <code>[Restraint]</code> — Player's scene state · <code>[CharOutfit:Name]</code>, <code>[CharRestraint:Name]</code> — a character's (empty restraint = free)<br/>
                      <code>[Volume]</code> / <code>[MaxVolume]</code> — Player's mock cc (capacity × Volume at 100%) · <code>[CharVolume:Name]</code> / <code>[CharMaxVolume:Name]</code><br/>
                      <code>[PlayerIsInflating]</code> — true/false while the latched pump is on · <code>[PumpOn]</code> — any player pump running · <code>[CharPumpOn:Name]</code><br/>
                      <code>[GaugeVisible]</code> — true when a readable gauge is in the scene<br/>
                      <code>[Nozzle]</code> / <code>[CharNozzle:Name]</code> — "inserted" / "not inserted" / blank · <code>[PumpDevice]</code>, <code>[PumpOperator]</code> (+ <code>Char…:Name</code>) · <code>[DeviceInUse]</code> / <code>[CharDeviceInUse]</code> — story device currently in use<br/>
                      <strong>Inputs &amp; variables</strong><br/>
                      <code>[PlayerInput:1]</code>, <code>[PlayerInput:2]</code>… — Row values from a tree's Player Input popup<br/>
                      <code>[CharVar:name]</code> — Custom variable (Set CharVar action; supports math and nesting)<br/>
                      <code>[System:Name]</code> or <code>[Name]</code> — System config variables (Settings → System Variables)<br/>
                      <strong>Pump session</strong><br/>
                      <code>[PumpType]</code>, <code>[PumpInit]</code>, <code>[BulbCurrent]</code>, <code>[BikeCurrent]</code> — Active pump kind, init mode, manual pump counters<br/>
                      <strong>Games &amp; choices</strong><br/>
                      <code>[Choice]</code> — Most recent Player Choice label<br/>
                      <code>[Roll]</code> / <code>[Segment]</code> / <code>[Segments]</code> / <code>[Slots]</code> — MiniGame results (dice, wheel, slots)<br/>
                      <code>[ChallengeResult]</code> / <code>[ChallengeType]</code> / <code>[ChallengeOutcome]</code> — Last challenge outcome<br/>
                      <strong>Conditional text</strong><br/>
                      <code>[If CharCapacity &gt;= 70]</code>…<code>[ElseIf CharCapacity &gt;= 30]</code>…<code>[Else]</code>…<code>[EndIf]</code> (or <code>[Fi]</code>) — only the matching branch is kept.
                      Conditions use macro names without brackets, numbers or "quoted text"; <code>= != &gt; &gt;= &lt; &lt;=</code>, <code>and</code> / <code>or</code> / <code>not</code>;
                      a bare name tests true/set (<code>[If CharRestraint:Mia]</code>). Pain compares as 0-10 or a label (<code>Pain = "severe"</code>). Nesting works.
                    </div>
                  
          </div>
        )}

        {/* ---- Main tab (face changes by mode) ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'main' ? 'block' : 'none' }}>
          {/* Single Char / Group Mode toggle — only meaningful when the card has >1 member. Flips
              multiChar.enabled: OFF = standard single layout (functions as a single char), ON = group. */}
          {members.length > 1 && (
            <div className="form-group">
              <label>Card Mode</label>
              <div className="ab-toggle" style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-color, #444)' }}>
                <button type="button" onClick={() => setFormData(prev => ({ ...prev, multiChar: { ...(prev.multiChar || {}), enabled: false } }))}
                  style={{ padding: '6px 14px', border: 'none', cursor: 'pointer', fontWeight: 600, background: !formData.multiChar?.enabled ? 'var(--accent-color, #6a4caf)' : 'transparent', color: !formData.multiChar?.enabled ? '#fff' : 'inherit' }}>
                  Single Char
                </button>
                <button type="button" onClick={() => setFormData(prev => ({ ...prev, multiChar: { ...(prev.multiChar || {}), enabled: true } }))}
                  style={{ padding: '6px 14px', border: 'none', cursor: 'pointer', fontWeight: 600, background: formData.multiChar?.enabled ? 'var(--accent-color, #6a4caf)' : 'transparent', color: formData.multiChar?.enabled ? '#fff' : 'inherit' }}>
                  Group Mode
                </button>
              </div>
            </div>
          )}

          {/* Group Name — the name shown on the group's chat bubble ONLY. Does NOT change [Char]. */}
          {isGroup && (
            <div className="form-group">
              <label>Group Name <span className="section-hint">(shown on the group's chat bubble — does not replace [Char])</span></label>
              <input type="text" value={formData.multiChar?.groupName || ''}
                onChange={(e) => setFormData(prev => ({ ...prev, multiChar: { ...(prev.multiChar || {}), groupName: e.target.value } }))}
                placeholder="e.g. The Girls" />
            </div>
          )}

          <div className="form-group">
            <label>{isGroup ? <>Base character name * <span className="section-hint">(the first member — also what [Char] means)</span></> : 'Name *'}</label>
            <input type="text" value={formData.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="Character name" />
          </div>

          <div className="form-group">
            <label>Short Description <span className="section-hint">(shown only in the character list — never sent to the AI)</span></label>
            <input type="text" value={formData.shortDescription || ''} onChange={(e) => set({ shortDescription: e.target.value })}
              placeholder="e.g. Group Member Test" />
          </div>

          <div className="form-group">
            <label>{isGroup ? <>Group Avatar <span className="section-hint">(also the base member's portrait)</span></> : 'Character Avatar'}</label>
            <div className={`avatar-upload-area ${formData.avatar ? 'has-avatar' : ''}`} onClick={handleAvatarClick}>
              {formData.avatar ? (
                <img src={formData.avatar} alt="Avatar" className="avatar-preview" />
              ) : (
                <div className="avatar-placeholder">
                  <span className="upload-icon">📷</span>
                  <span className="upload-text">Click to upload</span>
                </div>
              )}
            </div>
            <input
              ref={avatarFileInputRef}
              type="file"
              accept="image/*"
              onChange={handleAvatarUpload}
              style={{ display: 'none' }}
            />
            {formData.avatar && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={(e) => { e.stopPropagation(); set({ avatar: '' }); }}
                style={{ marginTop: '0.5rem' }}
              >
                Remove Avatar
              </button>
            )}
          </div>

          {!isGroup && <div className="form-group">
            <label>Hard Instruct{isGroup ? ` — ${formData.name || 'Base character'}` : ''} <span className="section-hint">(sent with EVERY reply, like a guided-generation note{isGroup ? '; other members set theirs on the Members tab' : ''})</span></label>
            <textarea value={formData.hardInstruct || ''} onChange={(e) => set({ hardInstruct: e.target.value })} rows={2}
              placeholder="e.g. Speak like a cold, calculating medical professional." />
            <p className="section-hint">One short line describing how {isGroup ? 'the base character speaks' : 'this character speaks'}. Re-asserted right before every generated reply so smaller models don't drift out of voice. Supports [Player], [Char], etc.</p>
          </div>}
          {isGroup && <p className="section-hint">Each member's voice (Hard Instruct), description and personality are on the <strong>Members</strong> tab.</p>}

          {/* TTS voice for single cards (groups set it per member on the Members tab). */}
          {!isGroup && ttsVoices.length > 0 && (
            <div className="form-group">
              <label>TTS Voice <span className="section-hint">(blank = global default)</span></label>
              <select style={{ maxWidth: 300 }} value={formData.ttsVoice || ''} onChange={(e) => set({ ttsVoice: e.target.value })}>
                <option value="">(default voice)</option>
                {ttsVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </div>
          )}

          {/* Linked persona (same setting as the character list): loads with this character. */}
          {character?.id && (() => {
            const links = settings?.characterPersonaLinks || {};
            const link = links[character.id] || {};
            const setLink = (patch) => {
              const next = { ...link, ...patch };
              const all = { ...links };
              if (!next.personaId) delete all[character.id]; else all[character.id] = { personaId: next.personaId, auto: next.auto !== false };
              api.updateSettings({ characterPersonaLinks: all }).catch(() => {});
            };
            return (
              <div className="form-group">
                <label>Linked persona <span className="section-hint">(saved immediately — same as the dropdown in the character list)</span></label>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <select style={{ maxWidth: 300 }} value={link.personaId || ''} onChange={(e) => setLink({ personaId: e.target.value, auto: link.personaId ? link.auto : true })}>
                    <option value="">— whoever is selected —</option>
                    {(personas || []).map(pp => <option key={pp.id} value={pp.id}>{pp.displayName || pp.name || pp.id}</option>)}
                  </select>
                  {link.personaId && (
                    <label className="inline-check"><input type="checkbox" checked={link.auto !== false} onChange={(e) => setLink({ auto: e.target.checked })} /> auto-load with this character</label>
                  )}
                </div>
              </div>
            );
          })()}

          {isInstructorMode ? (
            <>
              <p className="section-hint">Mission, brief, gender and pump type are on the <strong>Instructor Settings</strong> tab.</p>
              {/* Card-level switches — instructors need these too (they were unreachable in
                  instructor mode before; the backend honors them for instructor cards). */}
              {autoReplyToggle}
              {aiPumpToggle}
            </>
          ) : (
            <p className="section-hint">Author's Note, scene rules and other steering live on the <strong>Directions</strong> tab.</p>
          )}
          {isInstructorMode && renderSessionSetup(true)}


          {/* ---- Base-character fields + story content (standard mode only) ---- */}
          {!isInstructorMode && (
            <>
              {/* Gender is a per-member field in group mode (lives on the Members tab). */}
              {!isGroup && (
                <div className="form-group">
                  <label>Gender</label>
                  <select value={formData.gender || ''} onChange={(e) => set({ gender: e.target.value })}>
                    {MEMBER_GENDERS.map(g => <option key={g.value || 'none'} value={g.value}>{g.label}</option>)}
                  </select>
                </div>
              )}

              {/* Description & Personality are per-member in group mode (Members tab). */}
              {!isGroup && (
                <div className="form-group">
                  <label>Description</label>
                  <textarea value={formData.description || ''} onChange={(e) => set({ description: e.target.value })}
                    placeholder="Brief character description..." />
                </div>
              )}

              {!isGroup && (
                <div className="form-group">
                  <label>Personality</label>
                  <textarea value={formData.personality || ''} onChange={(e) => set({ personality: e.target.value })}
                    placeholder="Detailed personality traits..." />
                </div>
              )}
              {!isGroup && (
                <div className="form-group">
                  <label>Obsessions <span className="section-hint">(optional)</span></label>
                  <textarea rows={3} value={formData.obsessions || ''} onChange={(e) => set({ obsessions: e.target.value })}
                    placeholder={'e.g.\nmeasuring belly size with a tape\ncalling people "balloon"\nthe sound the pump makes'} />
                  <p className="section-hint">One per line — things they keep coming back to (a word they love, a fetish, a habit, a topic). Mentioned now and then, never derailing the scene.</p>
                </div>
              )}

              {/* ---- Story selector (versions of versions): add / rename / delete ----
                  Rendered in BOTH single and group mode. In group mode the story IS the group's
                  shared narrative; the backend reads activeStory.welcomeMessages/scenarios/
                  exampleDialogues regardless of mode, so the same versioned editors below drive
                  the group greeting/scenario/dialogue. (The old flat group* keys were write-only
                  dead ends and have been removed; their content is migrated into the story on load.) */}
              <div className="story-field">
                <label>{isGroup ? 'Group Story' : 'Story'}</label>
                <div className="story-controls">
                  {editingStoryName ? (
                    <div className="story-name-edit">
                      <input
                        type="text"
                        value={storyNameInput}
                        onChange={(e) => setStoryNameInput(e.target.value)}
                        className="story-name-input"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveStoryName();
                          if (e.key === 'Escape') handleCancelStoryName();
                        }}
                      />
                      <button type="button" className="btn-icon btn-save" onClick={handleSaveStoryName} title="Save">💾</button>
                      <button type="button" className="btn-icon btn-cancel" onClick={handleCancelStoryName} title="Cancel">✕</button>
                    </div>
                  ) : (
                    <>
                      <select
                        value={activeStory?.id || ''}
                        onChange={(e) => handleStoryChange(e.target.value)}
                        className="story-select"
                      >
                        {stories.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                      <button type="button" className="btn-icon btn-add" onClick={handleAddStory} title="Add story">+</button>
                      <button type="button" className="btn-icon btn-edit" onClick={handleRenameStory} title="Rename">✏️</button>
                      <button type="button" className="btn-icon btn-delete" onClick={handleDeleteStory} title="Delete" disabled={stories.length <= 1}>🗑️</button>
                    </>
                  )}
                </div>
              </div>

              {/* ---- Story content: scenario + welcome message versions + example dialogues ----
                  Rendered in BOTH modes. The backend reads activeStory.welcomeMessages/scenarios/
                  exampleDialogues for single AND group cards, so these versioned editors are what
                  actually drive the group greeting/scenario/dialogue. CardLoreSection / Auto Reply /
                  AI Pump Control stay card/group level and render in both modes. ---- */}
              {activeStory && (
                <>
                  <>
                  {/* Welcome Message */}
                  <div className="story-field">
                    <div className="story-field-header">
                      <label>{isGroup ? 'Group Greeting' : 'Welcome Message'}{enhancingWelcomeMessage && <span className="spinner-inline"> ⏳</span>}</label>
                      <div className="version-controls">
                        <button type="button" className={`btn-icon btn-llm ${getActiveWelcomeMessage()?.llmEnhanced ? 'active' : ''}`}
                          onClick={handleToggleWelcomeMessageLlm} title={getActiveWelcomeMessage()?.llmEnhanced ? 'LLM-enhance on session open: ON — this greeting is rewritten fresh by the LLM each time a session opens' : 'LLM-enhance on session open: OFF — click to have this greeting rewritten fresh by the LLM each time a session opens'}>🤖</button>
                        <button type="button" className={`btn-icon btn-random-version ${activeStory?.randomWelcomeVersion ? 'active' : ''}`}
                          onClick={() => updateStoryField('randomWelcomeVersion', !activeStory?.randomWelcomeVersion)}
                          title={activeStory?.randomWelcomeVersion ? 'Random greeting: ON — a random greeting version from this story is used when a session starts' : 'Random greeting: OFF — click to use a random greeting version from this story when a session starts'}>R</button>
                        <select value={activeStory?.activeWelcomeMessageId || ''} onChange={(e) => handleWelcomeMessageChange(e.target.value)} className="version-select">
                          {(activeStory?.welcomeMessages || []).map((wm, idx) => <option key={wm.id} value={wm.id}>Ver {idx + 1}{wm.label ? ` — ${wm.label}` : ''}</option>)}
                        </select>
                        <button type="button" className="btn-icon btn-add" onClick={handleAddWelcomeMessage} title="Add version">+</button>
                        <button type="button" className="btn-icon btn-delete" onClick={() => handleDeleteWelcomeMessage(activeStory?.activeWelcomeMessageId)}
                          disabled={(activeStory?.welcomeMessages || []).length <= 1} title="Delete version">🗑️</button>
                        <button type="button" className={`btn-icon btn-magic ${enhancingWelcomeMessage ? 'active enhancing' : ''}`}
                          onClick={handleEnhanceWelcomeMessage} title={enhancingWelcomeMessage ? 'Enhancing… click to abort' : 'Rewrite this greeting field now with the LLM (edits the text here)'}>🪄</button>
                      </div>
                    </div>
                    <p className="format-req-note" style={{ margin: '0 0 6px', fontSize: '0.8rem', lineHeight: 1.4, padding: '6px 8px', borderRadius: 4, background: 'rgba(220, 160, 40, 0.12)', border: '1px solid rgba(220, 160, 40, 0.4)', color: 'var(--text-primary, #e6e6e6)' }}>
                      ⚠️ <strong>Required format (here and in Example Dialogues):</strong> put all spoken dialogue in <code>"double quotes"</code> and all actions/narration in <code>*asterisks*</code>. The app parses replies on these markers — unmarked text can be stripped or mis-attributed.
                    </p>
                    <textarea value={getActiveWelcomeMessage()?.text || ''} onChange={(e) => handleUpdateWelcomeMessageText(e.target.value)}
                      placeholder='The first message — e.g. *she smiles* "Hello there."' rows={9} />
                    {/* Per-greeting links: when THIS greeting opens the session, use this scenario / scene profile /
                        beat set (blank = the story's default). Lets each greeting be its own setup. */}
                    {((activeStory?.scenarios || []).length > 1 || (activeStory?.checkpointProfiles || []).length > 1 || (activeStory?.beatSets || []).length > 0) && (() => {
                      const list = activeStory?.welcomeMessages || []; const id = activeStory?.activeWelcomeMessageId || list[0]?.id;
                      const cur = list.find(w => w.id === id) || {};
                      const setLink = (k, v) => updateStoryField('welcomeMessages', list.map(wm => (wm.id === id ? { ...wm, [k]: v } : wm)));
                      return (
                        <div className="welcome-links">
                          <span className="section-hint">When this greeting opens the session, use:</span>
                          {(activeStory?.scenarios || []).length > 1 && (
                            <select value={cur.scenarioId || ''} onChange={(e) => setLink('scenarioId', e.target.value)} title="Scenario version for this greeting">
                              <option value="">scenario: story default</option>
                              {(activeStory?.scenarios || []).map((sc, i) => <option key={sc.id} value={sc.id}>scenario: Ver {i + 1}</option>)}
                            </select>
                          )}
                          {(activeStory?.checkpointProfiles || []).length > 1 && (
                            <select value={cur.checkpointProfileId || ''} onChange={(e) => setLink('checkpointProfileId', e.target.value)} title="Scene profile (Scene tab) for this greeting">
                              <option value="">scene: story default</option>
                              {(activeStory?.checkpointProfiles || []).map(pr => <option key={pr.id} value={pr.id}>scene: {pr.name}</option>)}
                            </select>
                          )}
                          {(activeStory?.beatSets || []).length > 0 && (
                            <select value={cur.beatSetId || ''} onChange={(e) => setLink('beatSetId', e.target.value)} title="Beat set (Beats & Events tab) for this greeting">
                              <option value="">beats: story default</option>
                              {(activeStory?.beatSets || []).map(bs => <option key={bs.id} value={bs.id}>beats: {bs.name}</option>)}
                            </select>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  {/* Scenario */}
                  <div className="story-field">
                    <div className="story-field-header">
                      <label>{isGroup ? 'Group Scenario' : 'Scenario'}{enhancingScenario && <span className="spinner-inline"> ⏳</span>}</label>
                      <div className="version-controls">
                        <div className="version-controls-spacer"></div>
                        <select value={activeStory?.activeScenarioId || ''} onChange={(e) => handleScenarioChange(e.target.value)} className="version-select">
                          {(activeStory?.scenarios || []).map((sc, idx) => <option key={sc.id} value={sc.id}>Ver {idx + 1}</option>)}
                        </select>
                        <button type="button" className="btn-icon btn-add" onClick={handleAddScenario} title="Add version">+</button>
                        <button type="button" className="btn-icon btn-delete" onClick={() => handleDeleteScenario(activeStory?.activeScenarioId)}
                          disabled={(activeStory?.scenarios || []).length <= 1} title="Delete version">🗑️</button>
                        <button type="button" className={`btn-icon btn-magic ${enhancingScenario ? 'active enhancing' : ''}`}
                          onClick={handleEnhanceScenario} title={enhancingScenario ? 'Click to abort' : 'Enhance with LLM'}>🪄</button>
                      </div>
                    </div>
                    <textarea value={getActiveScenario()?.text || ''} onChange={(e) => handleUpdateScenarioText(e.target.value)}
                      placeholder="Current situation/scenario..." rows={2} />
                  </div>

                  {/* Example Dialogues — group cards author the reply as ONE blended block where
                      every member speaks (dialog in "quotes", actions in *asterisks*), no name fields. */}
                  <div className="story-field">
                    <label>{isGroup ? 'Group Dialogues' : 'Example Dialogues'}</label>
                    {isGroup && (
                      <p className="section-hint">Each example shows one player line and one <strong>blended group reply</strong> where any/all members speak — write dialog in "quotes" and actions in *asterisks*, attributing lines by name.</p>
                    )}
                    <div className="dialogues-list">
                      {(activeStory?.exampleDialogues || []).map((dialogue, i) => (
                        <div key={i} className="dialogue-item">
                          {editingDialogueIndex === i ? (
                            <div className="dialogue-edit-form">
                              <input type="text" placeholder="Player says..." value={editDialogue.user}
                                onChange={(e) => setEditDialogue({ ...editDialogue, user: e.target.value })} />
                              {isGroup ? (
                                <textarea placeholder={'The group responds — blend everyone:\nLana: *smiles* "Hey, baby."\nScarlett: *arches a brow* "Sit."'}
                                  rows={5} value={editDialogue.character}
                                  onChange={(e) => setEditDialogue({ ...editDialogue, character: e.target.value })} />
                              ) : (
                                <input type="text" placeholder="Character responds..." value={editDialogue.character}
                                  onChange={(e) => setEditDialogue({ ...editDialogue, character: e.target.value })} />
                              )}
                              <div className="dialogue-edit-actions">
                                <button type="button" className="btn btn-sm btn-primary" onClick={handleSaveEditDialogue}>Save</button>
                                <button type="button" className="btn btn-sm btn-secondary" onClick={handleCancelEditDialogue}>Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="dialogue-content">
                                <p><strong>Player:</strong> {dialogue.user}</p>
                                {isGroup
                                  ? <p style={{ whiteSpace: 'pre-wrap' }}><strong>Group:</strong> {dialogue.character}</p>
                                  : <p><strong>{formData.name || 'Character'}:</strong> {dialogue.character}</p>}
                              </div>
                              <div className="dialogue-actions">
                                <button type="button" className="btn-icon btn-edit-small" onClick={() => handleStartEditDialogue(i)} title="Edit">✏️</button>
                                <button type="button" className="btn-icon btn-delete-small" onClick={() => handleRemoveDialogue(i)} title="Delete">🗑️</button>
                              </div>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="add-dialogue">
                      <input type="text" placeholder="Player says..." value={newDialogue.user}
                        onChange={(e) => setNewDialogue({ ...newDialogue, user: e.target.value })} />
                      {isGroup ? (
                        <textarea placeholder={'The group responds — blend everyone:\nLana: *smiles* "Hey, baby."\nScarlett: *arches a brow* "Sit."'}
                          rows={5} value={newDialogue.character}
                          onChange={(e) => setNewDialogue({ ...newDialogue, character: e.target.value })} />
                      ) : (
                        <input type="text" placeholder="Character responds..." value={newDialogue.character}
                          onChange={(e) => setNewDialogue({ ...newDialogue, character: e.target.value })} />
                      )}
                      <button type="button" className="btn btn-secondary btn-sm" onClick={handleAddDialogue}>Add</button>
                    </div>
                  </div>
                  </>

                  {/* Story Details — Card lore: Dictionary group selection + shared Library groups.
                      (Matches the release single-char Main tab; the Library tab holds only the entry editor.) */}
                  <div className="story-subsection">
                    <label className="subsection-label">Lore</label>
                    <p className="section-hint" style={{ margin: 0 }}>
                      {(activeStory?.dictionaryGroupIds || []).length ? `${activeStory.dictionaryGroupIds.length} Dictionary group(s)` : 'All Dictionary groups'} · {(activeStory?.libraryGroupIds || []).length} shared group(s) · {ownEntries.length} card entr{ownEntries.length === 1 ? 'y' : 'ies'} —{' '}
                      <button type="button" className="link-btn" onClick={() => setActiveTab('library')}>edit in the Library tab</button>
                    </p>
                  </div>


                  {/* Group response mode — Respond as Group (blended reply) vs Individual Responses
                      (each member replies in their own named bubble, round-robin). Group layout only. */}
                  {isGroup && (
                    <div className="story-field" style={{ margin: '8px 0' }}>
                      <label className="subsection-label" style={{ display: 'block', marginBottom: 4 }}>Response Mode</label>
                      <div className="ab-toggle" style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-color, #444)' }}>
                        {[['group', 'Respond as Group'], ['individual', 'Individual Responses'], ['alternate', 'Alternate']].map(([val, lbl]) => {
                          const active = (formData.multiChar?.responseMode || 'group') === val;
                          return (
                            <button key={val} type="button"
                              onClick={() => setFormData(prev => ({ ...prev, multiChar: { ...(prev.multiChar || {}), responseMode: val } }))}
                              style={{ padding: '6px 14px', border: 'none', cursor: 'pointer', fontWeight: 600, background: active ? 'var(--accent-color, #6a4caf)' : 'transparent', color: active ? '#fff' : 'inherit' }}>
                              {lbl}
                            </button>
                          );
                        })}
                      </div>
                      <span className="auto-reply-hint" style={{ display: 'block', marginTop: 4 }}>
                        {(formData.multiChar?.responseMode || 'group') === 'individual'
                          ? 'Members reply in their own named bubbles (mentioned members always; the rest by chance each turn, at least one), using their own Response Tokens.'
                          : formData.multiChar?.responseMode === 'alternate'
                            ? 'Each turn randomly picks Respond as Group or Individual Responses.'
                            : 'One blended reply where members speak together, shown under the Group Name.'}
                      </span>
                      {(formData.multiChar?.responseMode || 'group') !== 'individual' && (
                        <label className="tree-check" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}
                          title="Each speaking member is generated in its own short pass ending on that member's Hard Instruct, then stitched into one group bubble. Keeps voices distinct on weaker models; costs one LLM call per speaking member.">
                          <input type="checkbox" checked={!!formData.multiChar?.voiceLocked}
                            onChange={(e) => setFormData(prev => ({ ...prev, multiChar: { ...(prev.multiChar || {}), voiceLocked: e.target.checked } }))} />
                          <span><strong>Voice-locked group replies</strong> — one pass per speaking member (their own Hard Instruct), joined into one bubble. Slower: one LLM call per member.</span>
                        </label>
                      )}
                    </div>
                  )}

                </>
              )}

              {/* ---- Advanced: reply length, history, auto reply, AI pump control ---- */}
              <details className="form-group advanced-block">
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Advanced <span className="section-hint">(reply length · history · auto reply · AI pump control)</span></summary>
                <div className="form-group">
                  <label>{isGroup ? 'Group reply length (tokens)' : 'Reply length (tokens)'} <span className="section-hint">(blank = global setting{isGroup ? '; Individual Responses use each member\'s length on the Members tab' : ''})</span></label>
                  <input type="text" inputMode="numeric" value={formData.responseTokens ?? ''}
                    onChange={(e) => set({ responseTokens: e.target.value.replace(/[^0-9]/g, '') })} placeholder="Leave blank to use the global setting" />
                </div>
                <div className="form-group">
                  <label>Fixed history depth <span className="section-hint">(messages — advanced)</span></label>
                  <input type="text" inputMode="numeric" value={formData.historyDepth ?? ''}
                    onChange={(e) => set({ historyDepth: e.target.value.replace(/[^0-9]/g, '') })} placeholder="Blank = automatic (recommended)" />
                  <p className="section-hint">Blank: the automatic window (fills to Settings → Chat Memory → Window fill, older messages move to memory). A number forces exactly that many recent messages for this card instead — only for special cases like a terse, stateless character.</p>
                </div>
                {autoReplyToggle}
                {aiPumpToggle}
              </details>
            </>
          )}

          {formData.extensions?.v2v3Import && (
            <details className="form-group">
              <summary style={{ cursor: 'pointer', fontWeight: 600, margin: '8px 0 4px' }}>Original Imported Content (Reference)</summary>
              <p className="section-hint" style={{ color: 'var(--warning-color)' }}>Read-only originals from the imported card — write inflation-appropriate versions above.</p>
              {formData.extensions.v2v3Import.originalGreeting && (
                <><label>Original Welcome Message</label>
                  <textarea value={formData.extensions.v2v3Import.originalGreeting} readOnly rows={3} style={{ backgroundColor: 'var(--bg-secondary)', cursor: 'not-allowed' }} /></>
              )}
              {formData.extensions.v2v3Import.originalAlternateGreetings?.length > 0 && (
                <><label>Original Alternate Greetings ({formData.extensions.v2v3Import.originalAlternateGreetings.length})</label>
                  {formData.extensions.v2v3Import.originalAlternateGreetings.map((g, idx) => (
                    <textarea key={idx} value={g} readOnly rows={2} style={{ backgroundColor: 'var(--bg-secondary)', cursor: 'not-allowed', marginBottom: 6 }} />
                  ))}</>
              )}
              {formData.extensions.v2v3Import.originalScenario && (
                <><label>Original Scenario</label>
                  <textarea value={formData.extensions.v2v3Import.originalScenario} readOnly rows={2} style={{ backgroundColor: 'var(--bg-secondary)', cursor: 'not-allowed' }} /></>
              )}
            </details>
          )}

          <div className="form-group">
            <button type="button" className="btn btn-sm btn-secondary" onClick={personafy}>Persona-fy</button>
            <p className="section-hint">Snapshot this card's identity (name + avatar + description) into a new, independent Persona. One-way — no live link.</p>
          </div>
        </div>

        {/* ---- Interactions tab (groups): how each member relates to / addresses / treats each other
             member and the player. Card-level (formData.interactions[fromKey][toKey]); 'base' = the
             base member, 'player' = the active persona. Sent in the group cast list every reply. ---- */}
        {isGroup && !isInstructorMode && (
          <div className="modal-body character-modal-body" style={{ display: activeTab === 'interactions' ? 'block' : 'none' }}>
            <p className="section-hint">How each character relates to, addresses and treats the others and the player. Leave anything blank to let the story decide. Sent to the AI with every group reply.</p>
            {(() => {
              const keyOf = (m, i) => (i === 0 ? 'base' : m.id);
              const people = members.map((m, i) => ({ key: keyOf(m, i), name: i === 0 ? (formData.name || m.name) : m.name })).filter(p => p.name);
              const ix = formData.interactions || {};
              const setIx = (from, to, field, v) => setFormData(prev => {
                const all = { ...(prev.interactions || {}) };
                all[from] = { ...(all[from] || {}), [to]: { ...((all[from] || {})[to] || {}), [field]: v } };
                return { ...prev, interactions: all };
              });
              return people.map(from => (
                <CollapsibleSection key={from.key} title={`${from.name} →`} subtitle="toward the others and the player"
                  badge={Object.values(ix[from.key] || {}).filter(v => v && (v.relation || v.callsThem || v.treats)).length || ''}>
                  {[...people.filter(p => p.key !== from.key), { key: 'player', name: 'Player ([Player])' }].map(to => {
                    const v = (ix[from.key] || {})[to.key] || {};
                    return (
                      <div key={to.key} className="ix-row">
                        <div className="ix-to">→ {to.name}</div>
                        <input type="text" value={v.relation || ''} onChange={(e) => setIx(from.key, to.key, 'relation', e.target.value)} placeholder="Relationship (e.g. older sister, rival, ex)" />
                        <input type="text" value={v.callsThem || ''} onChange={(e) => setIx(from.key, to.key, 'callsThem', e.target.value)} placeholder='Calls them (e.g. "piglet", "Miss Hart")' />
                        <input type="text" value={v.treats || ''} onChange={(e) => setIx(from.key, to.key, 'treats', e.target.value)} placeholder="How they treat them (e.g. bossy, protective, flirty)" />
                      </div>
                    );
                  })}
                </CollapsibleSection>
              ));
            })()}
          </div>
        )}

        {/* ---- Members tab (standard → group; hidden in instructor mode) ---- */}
        {!isInstructorMode && (
          <div className="modal-body character-modal-body" style={{ display: activeTab === 'members' ? 'block' : 'none' }}>
            <p className="section-hint">This card's characters. One member = single card; add more to make it a group. The story, scenario, scene and Author's Note belong to the whole card; each member has their own voice, description, traits and inflation settings below.</p>

            <div className="form-group">
              <label>Members</label>
              <div className="multi-char-names">
                {members.map((m, i) => (
                  <div key={m.id || i} className="multi-char-name-row" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className="multi-char-label">{i === 0 ? 'Base' : `Char ${i + 1}`}</span>
                    <input type="text" value={m.name || ''} placeholder={i === 0 ? 'Base character' : `Member ${i + 1}`}
                      readOnly={i === 0} disabled={i === 0}
                      title={i === 0 ? 'This is the base character — edit its name on the Main tab' : ''}
                      onChange={(e) => updateMember(i, { name: e.target.value })}
                      style={{ flex: 1, ...(i === 0 ? { opacity: 0.65, cursor: 'not-allowed' } : {}) }} />
                    {i > 0 && <button type="button" className="btn-icon btn-delete-small" onClick={() => removeMember(i)} title="Remove member">X</button>}
                    {i > 0 && <button type="button" className="btn btn-sm btn-secondary" onClick={() => saveMemberAsCard(i)}>Save as own card</button>}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-sm btn-primary" onClick={addMember}>+ Add Character</button>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={openSwellDPicker}>Import SwellD card…</button>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={() => v2v3FileInputRef.current?.click()} disabled={importingV2V3}>
                    {importingV2V3 ? 'Importing…' : 'Import V2/V3…'}
                  </button>
                  <input ref={v2v3FileInputRef} type="file" accept=".png,.json,image/png,application/json" onChange={handleV2V3Import} style={{ display: 'none' }} />
                </div>
              </div>
            </div>

            {/* Per-member parameter fields only exist once the card is a group (>1 member).
                Base-only cards show just the member list + Add above; their identity fields
                live on the Main tab. */}
            {members.length > 1 && (<>
            {/* Per-member fields, selected via dropdown */}
            <div className="form-group">
              <label>Edit member</label>
              <select className="multi-char-selector" value={selectedMemberIndex} onChange={(e) => setSelectedMemberIndex(parseInt(e.target.value, 10))}>
                {members.map((m, i) => <option key={m.id || i} value={i}>{m.name || (i === 0 ? 'Base character' : `Character ${i + 1}`)}</option>)}
              </select>
            </div>

            {member && (
              <>
                {selectedMemberIndex === 0 && (
                  <p className="section-hint" style={{ background: 'var(--bg-input, rgba(0,0,0,0.2))', padding: '8px 10px', borderRadius: 'var(--border-radius)' }}>
                    <strong>Base character.</strong> Gender, description, and personality edit the card itself from right here. Only the name and portrait live on the <strong>Main</strong> tab.
                  </p>
                )}
                <div className="form-group" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-end' }}>
                  <div style={{ flex: '0 0 auto' }}>
                    <label>Gender</label>
                    {/* Base member edits write the CARD field via set() — the member-0 mirror keeps
                        them identical (the old disabled state left these uneditable anywhere in
                        group mode, since the Main tab hides them behind !isGroup). */}
                    <select value={(selectedMemberIndex === 0 ? formData.gender : member.gender) || ''}
                      onChange={(e) => selectedMemberIndex === 0 ? set({ gender: e.target.value }) : updateMember(selectedMemberIndex, { gender: e.target.value })}>
                      {MEMBER_GENDERS.map(g => <option key={g.value || 'none'} value={g.value}>{g.label}</option>)}
                    </select>
                  </div>
                  <div style={{ flex: 1 }}>
                    <label>Portrait</label>
                    {selectedMemberIndex === 0
                      ? <div className="section-hint" style={{ marginTop: 4 }}>Set on the Main tab.</div>
                      : <input type="file" accept="image/*" onChange={(e) => { handleMemberPortrait(selectedMemberIndex, e.target.files?.[0]); e.target.value = ''; }} />}
                    {member.portrait && <img src={member.portrait} alt="portrait" style={{ height: 48, marginTop: 4, borderRadius: 4 }} />}
                  </div>
                </div>

                <div className="form-group">
                  <label>Hard Instruct <span className="section-hint">(how {member.name || 'this member'} speaks — sent with every reply)</span></label>
                  <textarea rows={2} value={(selectedMemberIndex === 0 ? (member.hardInstruct ?? formData.hardInstruct) : member.hardInstruct) || ''}
                    onChange={(e) => selectedMemberIndex === 0 ? set({ hardInstruct: e.target.value }) : updateMember(selectedMemberIndex, { hardInstruct: e.target.value })}
                    placeholder={`e.g. Speak like a bubbly, chatty gym instructor.`} />
                  <p className="section-hint">Each member's line is sent by name ("{member.name || 'Name'}: …") so the model knows who speaks which way — all lines in a group reply, only the speaker's line in Individual Responses.</p>
                </div>

                <div className="form-group">
                  <label>Description</label>
                  <textarea value={(selectedMemberIndex === 0 ? formData.description : member.description) || ''}
                    onChange={(e) => selectedMemberIndex === 0 ? set({ description: e.target.value }) : updateMember(selectedMemberIndex, { description: e.target.value })}
                    placeholder={`Description for ${member.name || 'this character'}…`} />
                </div>
                <div className="form-group">
                  <label>Personality</label>
                  <textarea value={(selectedMemberIndex === 0 ? formData.personality : member.personality) || ''}
                    onChange={(e) => selectedMemberIndex === 0 ? set({ personality: e.target.value }) : updateMember(selectedMemberIndex, { personality: e.target.value })}
                    placeholder={`Personality traits for ${member.name || 'this character'}…`} />
                </div>
                <div className="form-group">
                  <label>Obsessions <span className="section-hint">(optional)</span></label>
                  <textarea rows={3} value={(selectedMemberIndex === 0 ? formData.obsessions : member.obsessions) || ''}
                    onChange={(e) => selectedMemberIndex === 0 ? set({ obsessions: e.target.value }) : updateMember(selectedMemberIndex, { obsessions: e.target.value })}
                    placeholder={`Things ${member.name || 'this character'} keeps gravitating to, one per line`} />
                  <p className="section-hint">One per line — things they keep coming back to (a word they love, a fetish, a habit, a topic). Mentioned now and then, never derailing the scene.</p>
                </div>

                {isGroup && (
                  <div className="form-group">
                    <label>Individual reply length (tokens) <span className="section-hint">{selectedMemberIndex === 0
                      ? '(Individual Responses mode; the Base value is also every member’s default — the blended group reply length is under Main → Advanced)'
                      : '(Individual Responses mode; blank = the Base member’s length, then global)'}</span></label>
                    <input type="text" inputMode="numeric"
                      value={(selectedMemberIndex === 0 ? formData.individualResponseTokens : member.responseTokens) ?? ''}
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^0-9]/g, '');
                        if (selectedMemberIndex === 0) set({ individualResponseTokens: v });
                        else updateMember(selectedMemberIndex, { responseTokens: v });
                      }}
                      placeholder={selectedMemberIndex === 0 ? '150' : 'Blank = Base default'} style={{ maxWidth: 300 }} />
                  </div>
                )}

                {/* F2b: per-member TTS voice — resolved at speak time (member > card > default). */}
                {ttsVoices.length > 0 && (
                  <div className="form-group">
                    <label>TTS Voice <span className="section-hint">(spoken voice for this {selectedMemberIndex === 0 ? 'card' : 'member'}; blank = {selectedMemberIndex === 0 ? 'global default' : 'card voice, then global default'})</span></label>
                    <select style={{ maxWidth: 300 }}
                      value={(selectedMemberIndex === 0 ? formData.ttsVoice : member.ttsVoice) || ''}
                      onChange={(e) => selectedMemberIndex === 0 ? set({ ttsVoice: e.target.value }) : updateMember(selectedMemberIndex, { ttsVoice: e.target.value })}>
                      <option value="">(default voice)</option>
                      {ttsVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>
                  </div>
                )}

                <div className="form-group">
                  <label>Example Dialogues <span className="section-hint">(this member's voice)</span></label>
                  {(member.exampleDialogues || []).map((d, i) => {
                    const list = member.exampleDialogues || [];
                    const upd = (patch) => updateMember(selectedMemberIndex, { exampleDialogues: list.map((x, idx) => (idx === i ? { ...x, ...patch } : x)) });
                    const rm = () => updateMember(selectedMemberIndex, { exampleDialogues: list.filter((_, idx) => idx !== i) });
                    return (
                      <div key={i} className="instr-example-row">
                        <input type="text" value={d.user || ''} onChange={(e) => upd({ user: e.target.value })} placeholder="Player says…" />
                        <input type="text" value={d.character || ''} onChange={(e) => upd({ character: e.target.value })} placeholder="Character responds…" />
                        <button type="button" className="prereq-del-sm" onClick={rm} title="Remove">×</button>
                      </div>
                    );
                  })}
                  <button type="button" className="prereq-add-sm" onClick={() => updateMember(selectedMemberIndex, { exampleDialogues: [...(member.exampleDialogues || []), { user: '', character: '' }] })}>+ Example</button>
                </div>

                {/* Per-member Attributes (memberAttributes[id]) — drives this member's Individual
                    Responses reply, and overrides the shared card attributes in group replies. */}
                {isGroup && (
                  <div className="form-group" style={{ marginTop: 8 }}>
                    <label style={{ fontWeight: 700 }}>{member.name || 'This member'}'s traits, desires &amp; inflation</label>
                    <div style={{ marginTop: 4 }}>
                      <p className="section-hint">How strongly each trait shows in {member.name || 'this member'}'s replies (always on, plus an occasional extra push), and how they feel about inflation. Each member has their own.</p>
                      {[
                        { key: 'dominant', label: 'Dominant' }, { key: 'submissive', label: 'Submissive' }, { key: 'sadistic', label: 'Sadistic' },
                        { key: 'psychopathic', label: 'Psychopathic' }, { key: 'sensual', label: 'Sensual' }, { key: 'sexual', label: 'Sexual' },
                      ].map(({ key, label }) => (
                        <div className="form-group" key={key}>
                          <label>{label}: {(memberAttrs(member.id)[key]) || 0}%</label>
                          <input type="range" min="0" max="100" step="5" value={(memberAttrs(member.id)[key]) || 0}
                            onChange={(e) => setMemberAttr(member.id, { [key]: parseInt(e.target.value) })} style={{ width: '100%' }} />
                        </div>
                      ))}
                {/* Per-member valid-inflation-target toggle (relocated from the Main tab).
                    The card/group-level inflation settings stay on the Main tab. */}
                <div className="story-field auto-reply-field">
                  <label className="toggle-switch">
                    <input type="checkbox" checked={member.isPumpable || false}
                      onChange={(e) => updateMember(selectedMemberIndex, { isPumpable: e.target.checked })} />
                    <span className="toggle-slider"></span>
                  </label>
                  <div className="auto-reply-text">
                    <span className="auto-reply-label">Is this character a valid inflation target?</span>
                    <span className="auto-reply-hint">Enables a capacity gauge on this member's portrait and lets pumps, triggers and the story inflate them</span>
                  </div>
                </div>

                      {/* Own-inflation dispositions — only for members who are inflation targets. */}
                      <div className="form-group">
                        <label>Knowledge of Inflation</label>
                        <select value={memberAttrs(member.id).charInflateKnowledge ?? 'unaware'}
                          onChange={(e) => setMemberAttr(member.id, { charInflateKnowledge: e.target.value })}>
                          <option value="unaware">Unaware</option><option value="confused">Confused</option><option value="partial">Partial</option><option value="informed">Informed</option><option value="expert">Expert</option>
                        </select>
                      </div>
                      {member.isPumpable && (<>
                        <div className="form-group">
                          <label>Pain Tolerance</label>
                          <select value={member.painTolerance || 'normal'} onChange={(e) => updateMember(selectedMemberIndex, { painTolerance: e.target.value })}>
                            <option value="very_low">Very low — hurts early</option><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="very_high">Very high — barely feels it</option>
                          </select>
                        </div>
                        <div className="form-group">
                          <label>Volume at 100% (cc)</label>
                          <input type="number" min="0" step="100" value={member.volumeAt100 || ''} placeholder="e.g. 8500"
                            onChange={(e) => updateMember(selectedMemberIndex, { volumeAt100: Math.max(0, parseInt(e.target.value, 10) || 0) })} />
                        </div>
                        {(memberAttrs(member.id).charInflateKnowledge ?? 'unaware') !== 'unaware' && (<>
                        <div className="form-group">
                          <label>Desire to be Inflated</label>
                          <select value={memberAttrs(member.id).charInflateDesire ?? 'neutral'}
                            onChange={(e) => setMemberAttr(member.id, { charInflateDesire: e.target.value })}>
                            <option value="terrified">Terrified</option><option value="reluctant">Reluctant</option><option value="nervous">Nervous</option><option value="neutral">Neutral</option><option value="curious">Curious</option><option value="eager">Eager</option><option value="obsessed">Obsessed</option>
                          </select>
                        </div>
                        <div className="form-group">
                          <label>Desire to be Popped</label>
                          <select value={memberAttrs(member.id).charPopDesire ?? 'terrified'}
                            onChange={(e) => setMemberAttr(member.id, { charPopDesire: e.target.value })}>
                            <option value="terrified">Terrified</option><option value="dreading">Dreading</option><option value="anxious">Anxious</option><option value="resigned">Resigned</option><option value="indifferent">Indifferent</option><option value="curious">Curious</option><option value="willing">Willing</option><option value="eager">Eager</option>
                          </select>
                        </div>
                        </>)}
                      </>)}
                      {(memberAttrs(member.id).charInflateKnowledge ?? 'unaware') !== 'unaware' && (<>
                      <div className="form-group">
                        <label>Desire to Inflate Others</label>
                        <select value={memberAttrs(member.id).desireToInflateOthers ?? 'none'}
                          onChange={(e) => setMemberAttr(member.id, { desireToInflateOthers: e.target.value })}>
                          <option value="none">None</option><option value="reluctant">Reluctant</option><option value="indifferent">Indifferent</option><option value="willing">Willing</option><option value="eager">Eager</option><option value="obsessed">Obsessed</option><option value="sadistic">Sadistic</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label>Desire to Pop Others</label>
                        <select value={memberAttrs(member.id).desireToPopOthers ?? 'none'}
                          onChange={(e) => setMemberAttr(member.id, { desireToPopOthers: e.target.value })}>
                          <option value="none">None</option><option value="avoidant">Avoidant</option><option value="careless">Careless</option><option value="curious">Curious</option><option value="willing">Willing</option><option value="eager">Eager</option><option value="sadistic">Sadistic</option>
                        </select>
                      </div>
                      </>)}
                    </div>
                  </div>
                )}
              </>
            )}

            </>)}
          </div>
        )}

        {/* ---- Directions: every source of text that steers this card's writing, in one place ---- */}
        {!isInstructorMode && (() => {
          const defProf = (activeStory?.checkpointProfiles || []).find(p => p.id === activeStory?.defaultCheckpointProfileId) || (activeStory?.checkpointProfiles || [])[0];
          const setDefRules = (v) => updateStoryField('checkpointProfiles', (activeStory?.checkpointProfiles || []).map(p => (p.id === defProf?.id ? { ...p, rules: v } : p)));
          const beatsAll = (activeStory?.beatSets || []).flatMap(b => b.beats || []);
          const steerBeats = beatsAll.filter(b => String(b.steer || '').trim()).length;
          const evSteers = (activeStory?.events || []).filter(e => e.steer?.text || (e.direction?.pick && e.direction.pick !== 'off')).length;
          const libCount = (formData.constantReminders || formData.globalReminders || []).length;
          const memberVoices = members.slice(1).filter(m => m.hardInstruct).length;
          return (
            <div className="modal-body character-modal-body" style={{ display: activeTab === 'directions' ? 'block' : 'none' }}>
              <p className="section-hint" style={{ marginTop: 0 }}>Everything that steers how this card writes, in order from always-on to situational. Edit the main ones here; the rest link to where they live. 🔍 on a chat message shows exactly what was sent.</p>
              <DirRow title="Player's limits" when="every reply (the persona's soft / hard limits)" where="persona">
                <label className="inline-check">
                  <input type="checkbox" checked={!!formData.ignorePlayerLimits} onChange={(e) => set({ ignorePlayerLimits: e.target.checked })} />
                  This character ignores the player's limits
                </label>
                <p className="section-hint" style={{ margin: '4px 0 0' }}>On: the player's soft/hard limits are left out of this card's prompts (their likes, body and names still apply).</p>
              </DirRow>
              <DirRow title="Hard Instruct (voice)" when="every reply, last thing the AI reads" where="Main tab / Members tab">
                <span className="section-hint">{String(formData.hardInstruct || '').trim() ? `“${String(formData.hardInstruct).trim().slice(0, 90)}”` : 'Not set.'}</span>
              </DirRow>
              <DirRow title="Author's Note" when={`every reply, a few messages from the end`} where="only here (new cards start from Settings → Global → Default Author's Note)">
                <textarea rows={3} value={formData.authorsNote || ''} onChange={(e) => set({ authorsNote: e.target.value })} />
              </DirRow>
              {defProf && (
                <DirRow title="Scene rules" when="every reply while this scene profile is active" where="Scene tab">
                  <textarea rows={2} value={defProf.rules || ''} onChange={(e) => setDefRules(e.target.value)} placeholder="Always-on rules for this story (e.g. no one leaves the room)" />
                </DirRow>
              )}
              <DirRow title="Traits & obsessions" when="every reply (traits strength), obsessions now and then" where={isGroup ? 'Members tab (per member)' : 'Traits & Desires / Main tabs'}>
                <span className="section-hint">{Object.values(activeStory?.attributes || {}).some(v => Number(v) > 0) ? 'Trait sliders set.' : 'No trait sliders set.'} {String(formData.obsessions || '').trim() ? 'Obsessions set.' : 'No obsessions.'}</span>
              </DirRow>
              {isGroup && (
                <DirRow title="Members' voices & interactions" when="every group reply" where="Members / Interactions tabs">
                  <span className="section-hint">{memberVoices} member(s) with their own Hard Instruct · {Object.keys(formData.interactions || {}).length} with interactions set.</span>
                </DirRow>
              )}
              <DirRow title="Story direction from beats & events" when="while a beat's range holds / for N replies after an event" where="Beats & Events tab">
                <span className="section-hint">{steerBeats} beat(s) with steer text · {evSteers} event(s) with steers or direction picks.</span>
              </DirRow>
              <DirRow title="Library & dictionary entries" when="when their keywords come up (sticky / cooldown / delay optional)" where="Library tab · Dictionary page">
                <span className="section-hint">{libCount} card entr{libCount === 1 ? 'y' : 'ies'} · {(activeStory?.dictionaryGroupIds || []).length} dictionary group(s) ticked.</span>
              </DirRow>
              <DirRow title="Scene state & player profile" when="every reply" where="Main → Session Defaults · chat ⚙ · persona">
                <span className="section-hint">Outfits, restraints, nozzle, pump setup, devices in use, and the player's body / names / limits.</span>
              </DirRow>
              <DirRow title="Word swaps & removals (this card)" when="on every reply this card writes, after generation" where="here · global rules in Settings → Global → Token Switching">
                <div className="dir-rules">
                  {(formData.tokenSwitching || []).map((r, i) => (
                    <div key={r.id || i} className="dir-rule">
                      <input type="checkbox" checked={r.enabled !== false} onChange={(e) => set({ tokenSwitching: formData.tokenSwitching.map((x, j) => j === i ? { ...x, enabled: e.target.checked } : x) })} title="On" />
                      <input type="text" value={r.trigger || ''} placeholder="word(s)" onChange={(e) => set({ tokenSwitching: formData.tokenSwitching.map((x, j) => j === i ? { ...x, trigger: e.target.value } : x) })} />
                      <span>→</span>
                      <input type="text" value={r.replacements || ''} placeholder="swap for (a, b, c)" onChange={(e) => set({ tokenSwitching: formData.tokenSwitching.map((x, j) => j === i ? { ...x, replacements: e.target.value } : x) })} />
                      <select value={r.scope || 'all'} onChange={(e) => set({ tokenSwitching: formData.tokenSwitching.map((x, j) => j === i ? { ...x, scope: e.target.value } : x) })}>
                        <option value="all">everywhere</option><option value="narration">narration</option><option value="dialogue">dialogue</option>
                      </select>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => set({ tokenSwitching: formData.tokenSwitching.filter((x, j) => j !== i) })}>−</button>
                    </div>
                  ))}
                  {(formData.tokenRemovals || []).map((r, i) => (
                    <div key={r.id || i} className="dir-rule">
                      <input type="checkbox" checked={r.enabled !== false} onChange={(e) => set({ tokenRemovals: formData.tokenRemovals.map((x, j) => j === i ? { ...x, enabled: e.target.checked } : x) })} title="On" />
                      <input type="text" value={r.triggers || ''} placeholder="remove word(s)" onChange={(e) => set({ tokenRemovals: formData.tokenRemovals.map((x, j) => j === i ? { ...x, triggers: e.target.value } : x) })} />
                      <select value={r.mode || 'sentence'} onChange={(e) => set({ tokenRemovals: formData.tokenRemovals.map((x, j) => j === i ? { ...x, mode: e.target.value } : x) })}>
                        <option value="sentence">whole sentence</option><option value="phrase">just the phrase</option>
                      </select>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => set({ tokenRemovals: formData.tokenRemovals.filter((x, j) => j !== i) })}>−</button>
                    </div>
                  ))}
                  <div className="dir-rule">
                    <button type="button" className="btn btn-sm btn-secondary" onClick={() => set({ tokenSwitching: [...(formData.tokenSwitching || []), { id: `ts-${Date.now()}`, trigger: '', replacements: '', enabled: true, forms: true }] })}>+ Swap</button>
                    <button type="button" className="btn btn-sm btn-secondary" onClick={() => set({ tokenRemovals: [...(formData.tokenRemovals || []), { id: `tr-${Date.now()}`, triggers: '', mode: 'sentence', enabled: true }] })}>+ Removal</button>
                  </div>
                </div>
              </DirRow>
            </div>
          );
        })()}

        {/* ---- Scene: Session Start, Intro, Event Triggers, pump type and rules (moved out of Checkpoints) ---- */}
        {!isInstructorMode && (
          <div className="modal-body character-modal-body" style={{ display: activeTab === 'scene' ? 'block' : 'none' }}>
            <p className="section-hint" style={{ marginTop: 0 }}>How the session opens and what runs regardless of capacity. Capacity-driven story beats live in <strong>Beats &amp; Events</strong>.</p>
            {renderSessionSetup(false)}
            <h4 style={{ margin: '16px 0 4px' }}>Scripts</h4>
            {activeStory
              ? <CheckpointProfiles section="scene" story={activeStory} updateStory={updateStoryField} defaultPumpType={formData.defaultPumpType}
                  cardName={formData.name || 'card'}
                  rowProps={{ isPumpable: pumpUiActive, members, onForkClosure: forkTreeClosure, cardGames: formData.miniGames || [] }} />
              : <p className="section-hint">No story yet.</p>}
          </div>
        )}

        {/* ---- Beats & Events (redesigned checkpoint system; the old Checkpoints tab keeps working alongside) ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'beats' ? 'block' : 'none' }}>
          {activeStory ? (
            <StoryBeatsEvents
              story={activeStory}
              updateStory={updateStoryField}
              bodies={[
                { key: 'player', name: 'Player' },
                ...(isGroup
                  ? members.filter(m => m?.name).map(m => ({ key: m.id === members[0]?.id ? 'base' : m.id, name: m.name }))
                  : [{ key: 'base', name: formData.name || 'Character' }]),
              ]}
              cardName={formData.name || 'card'}
              rowProps={{ isPumpable: pumpUiActive, members, onForkClosure: forkTreeClosure, cardGames: formData.miniGames || [] }}
            />
          ) : <p className="section-hint">No story yet.</p>}
        </div>

        {/* ---- Checkpoints (shared component; instructor vs standard data kept separate via the stash) ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'checkpoints' ? 'block' : 'none' }}>
          {(() => {
            // Checkpoints are per STORY (group members no longer have their own sets).
            const ckptStory = activeStory;
            const ckptUpdate = updateStoryField;
            return (
              <>
                {ckptStory
                  ? <CheckpointProfiles section={isInstructorMode ? 'all' : 'ranges'} story={ckptStory} updateStory={ckptUpdate} defaultPumpType={formData.defaultPumpType}
                      cardName={formData.name || 'card'}
                      rowProps={{ isPumpable: pumpUiActive, members, onForkClosure: forkTreeClosure, cardGames: formData.miniGames || [] }} />
                  : <p className="section-hint">No story yet.</p>}
              </>
            );
          })()}
        </div>

        {/* ---- Library (matches the release single-char Library tab: the lorebook-format
                entry editor only; Dictionary/shared groups live on the Main tab via CardLoreSection) ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'library' ? 'block' : 'none' }}>
          {/* ---- Character Variables: default value loads on New Session; [CharVar:Name] anywhere ---- */}
          <div className="events-header">
            <h4>Character Variables</h4>
            <button type="button" className="btn btn-primary btn-sm" onClick={addCharVar}>+ Add Variable</button>
          </div>
          <p className="section-hint">Named values seeded at the start of a new session. Reference anywhere with <code>[CharVar:Name]</code> (prompts, welcome, triggers); a <strong>Set CharVar</strong> trigger changes them mid-scene. Great for tracking state across ranges (e.g. <code>defiance</code>, <code>rounds_won</code>).</p>
          <div className="charvar-list" style={{ marginBottom: 16 }}>
            {charVariables.length === 0 ? (
              <p className="empty-message">No character variables yet.</p>
            ) : charVariables.map(v => (
              <div key={v.id} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                <input type="text" value={v.name} onChange={(e) => updateCharVar(v.id, 'name', e.target.value.replace(/[^A-Za-z0-9_]/g, ''))}
                  placeholder="Name (letters/numbers/_)" style={{ flex: 1, minWidth: 0 }} title="Referenced as [CharVar:Name]" />
                <span style={{ opacity: 0.6 }}>=</span>
                <input type="text" value={v.value} onChange={(e) => updateCharVar(v.id, 'value', e.target.value)}
                  placeholder="default value" style={{ flex: 1, minWidth: 0 }} />
                <button type="button" className="btn btn-sm btn-danger" onClick={() => deleteCharVar(v.id)}>−</button>
              </div>
            ))}
          </div>

          {/* Initial Setup Variables — instructor-story session-start vars (moved from Instructor Settings). */}
          {isInstructorMode && (
            <CollapsibleSection title="Initial Setup Variables" subtitle="Custom / system values seeded once at session start" badge={(activeStory?.prereqInitVars || []).length || ''}>
              <p className="section-hint">Reference them anywhere with [CharVar:Name]. System: only <strong>capacity</strong> is settable.</p>
              {(activeStory?.prereqInitVars || []).map((v, i) => {
                const list = activeStory?.prereqInitVars || [];
                const upd = (patch) => updateStoryField('prereqInitVars', list.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
                const rm = () => updateStoryField('prereqInitVars', list.filter((_, idx) => idx !== i));
                return (
                  <div className="prereq-initvar-row" key={v.id || i}>
                    <select value={v.varType || 'custom'} onChange={(e) => upd({ varType: e.target.value })} title="Variable type">
                      <option value="custom">Custom</option>
                      <option value="system">System</option>
                    </select>
                    <input type="text" value={v.variable || ''} onChange={(e) => upd({ variable: e.target.value })} placeholder={v.varType === 'system' ? 'capacity' : 'variable'} />
                    <select value={v.operation || 'set'} onChange={(e) => upd({ operation: e.target.value })}>
                      <option value="set">Set</option><option value="inc">+</option><option value="dec">−</option><option value="mult">×</option><option value="div">÷</option>
                    </select>
                    <input type="text" value={v.value || ''} onChange={(e) => upd({ value: e.target.value })} placeholder="value" />
                    <button type="button" className="prereq-del-sm" onClick={rm} title="Remove">×</button>
                  </div>
                );
              })}
              <button type="button" className="prereq-add-sm" onClick={() => updateStoryField('prereqInitVars', [...(activeStory?.prereqInitVars || []), { id: `iv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, varType: 'custom', variable: '', operation: 'set', value: '' }])}>+ Setup Variable</button>
            </CollapsibleSection>
          )}

          {/* ---- Per-card lore entries: author globalReminders via LoreEntryEditor ---- */}
          <div className="reminders-editor">
              {!showReminderForm ? (
                <>
                  <div className="events-header">
                    <h4>Library</h4>
                    <div className="events-header-actions">
                      <input
                        type="file"
                        ref={lorebookFileInputRef}
                        onChange={handleLorebookImport}
                        accept=".json"
                        style={{ display: 'none' }}
                      />
                      <button type="button" className="btn btn-secondary btn-sm" onClick={handleLorebookImportClick} disabled={importingLorebook}>
                        {importingLorebook ? 'Importing...' : '📚 Import Lorebook'}
                      </button>
                      <button type="button" className="btn btn-primary btn-sm" onClick={handleAddReminder}>+ Add Entry</button>
                    </div>
                  </div>
                  <p className="section-hint">Everything this card knows, in one place: its own entries below, plus the global Dictionary groups and shared Library groups it pulls in. Blank keywords = always-on; add keywords to make an entry keyword-triggered.</p>
                  <details className="lore-sources" open={(activeStory?.dictionaryGroupIds || []).length > 0 || (activeStory?.libraryGroupIds || []).length > 0}>
                    <summary>📖 Dictionary &amp; shared groups this card uses</summary>
                    <CardLoreSection activeStory={activeStory} updateStoryField={updateStoryField} />
                  </details>
                  <div className="subsection-label" style={{ marginTop: 10 }}>This card's own entries</div>

                  {/* V2/V3 Import Notice */}
                  {formData.extensions?.v2v3Import && ownEntries.length > 0 && (
                    <div style={{
                      padding: '12px',
                      marginBottom: '1rem',
                      backgroundColor: 'var(--info-bg)',
                      border: '1px solid var(--info-color)',
                      borderRadius: '4px',
                      fontSize: '0.9em'
                    }}>
                      <strong>📚 Imported Lorebook</strong>
                      <p style={{ margin: '0.5rem 0 0 0', color: 'var(--text-muted)' }}>
                        These reminders were imported from the character's lorebook (character_book).
                        Keyword-triggered entries will only activate when their keywords appear in the conversation.
                      </p>
                    </div>
                  )}

                  <div className="events-list-editor">
                    {ownEntries.length === 0 ? (
                      <p className="empty-message">No Library entries yet.</p>
                    ) : (
                      ownEntries.map((reminder) => (
                        <div key={reminder.id} className={`event-item ${reminder.enabled === false ? 'disabled' : ''}`}>
                          <label className="toggle-switch">
                            <input
                              type="checkbox"
                              checked={reminder.enabled !== false}
                              onChange={(e) => handleToggleReminder(reminder.id, e.target.checked)}
                            />
                            <span className="toggle-slider"></span>
                          </label>
                          <div className="event-info">
                            <div className={`event-name ${reminder.enabled === false ? 'strikethrough' : ''}`}>
                              {reminder.name}
                              <span className={`target-badge ${reminder.target || 'character'}`}>
                                {reminder.target === 'player' ? 'Player' : 'Character'}
                              </span>
                              {reminder.constant === false && (
                                <span className="keyword-badge" title={`Triggers: ${(reminder.keys || []).join(', ')}`}>
                                  🔑 {reminder.keys?.length || 0} keys
                                </span>
                              )}
                              {(reminder.priority !== undefined && reminder.priority !== 100) && (
                                <span className="priority-badge" title="Priority">
                                  P{reminder.priority}
                                </span>
                              )}
                            </div>
                            <div className="event-meta">{(reminder.text || '').substring(0, 60)}{(reminder.text || '').length > 60 ? '...' : ''}</div>
                          </div>
                          <div className="event-actions">
                            <button type="button" className="btn btn-sm btn-secondary" onClick={() => handleEditReminder(reminder)}>Edit</button>
                            <button type="button" className="btn btn-sm btn-danger" onClick={() => handleDeleteReminder(reminder.id)}>Delete</button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <div className="event-form">
                  <h4>{editingReminderId ? 'Edit' : 'Add'} Library Entry</h4>
                  <LoreEntryEditor
                    entry={{ ...reminderForm, title: reminderForm.name, content: reminderForm.text }}
                    onChange={(c) => setReminderForm({ ...reminderForm, ...c, name: c.title, text: c.content })}
                  />
                  <div className="event-form-buttons">
                    <button type="button" className="btn btn-secondary" onClick={handleCancelReminderEdit}>Cancel</button>
                    <button type="button" className="btn btn-primary" onClick={handleSaveReminder}>{editingReminderId ? 'Update' : 'Create'}</button>
                  </div>
                </div>
              )}
          </div>
        </div>

        {/* ---- Instructor Settings (own tab; instructor mode only) ---- */}
        {isInstructorMode && (
          <div className="modal-body character-modal-body" style={{ display: activeTab === 'instructor' ? 'block' : 'none' }}>
            <div className="form-group">
              <label>Gender</label>
              <select value={formData.gender || ''} onChange={(e) => set({ gender: e.target.value })}>
                {GENDERS.map(g => <option key={g || 'none'} value={g}>{g ? g.charAt(0).toUpperCase() + g.slice(1) : '— Unspecified —'}</option>)}
              </select>
            </div>

            <div className="form-group">
              <label>Mission</label>
              <textarea rows={3} value={formData.mission || ''} onChange={(e) => set({ mission: e.target.value })}
                placeholder="The objective this instructor is driving toward. Stated plainly." />
            </div>

            <div className="form-group">
              <label>Instructor Brief</label>
              <textarea rows={8} value={formData.instructorBrief || ''} onChange={(e) => set({ instructorBrief: e.target.value })}
                placeholder="How this instructor behaves and performs — tone, pacing, techniques, hard rules. This text goes straight into the system prompt (variables like [Player] resolve)." />
              <p className="section-hint">
                Lives on THIS card (exports with it). Replaces the old shared "instructor profiles" —
                existing cards had their assigned profile's text copied here automatically.
              </p>
            </div>

            <div className="form-group">
              <label>Library Term Groups</label>
              {groups.length === 0 ? (
                <p className="section-hint">No term groups yet. Create them in the Instructor Settings page.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {groups.map(g => (
                    <label key={g.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                      <input type="checkbox" checked={(formData.instructorLibraryGroupIds || []).includes(g.id)} onChange={() => toggleInstructorGroup(g.id)} />
                      <span>{g.name} <span className="text-muted">({(g.terms || []).length} terms)</span></span>
                    </label>
                  ))}
                </div>
              )}
              <p className="section-hint">Assigned terms are injected only when the player uses them (keyword-triggered).</p>
            </div>

              {(
              <div className="form-group">
                <label>Default Pump Type</label>
                <select value={formData.defaultPumpType || 'electric'} onChange={(e) => set({ defaultPumpType: e.target.value })}>
                  <option value="electric">Auto / Electric (E-STOP)</option>
                  <option value="bulb">Manual / Bulb (PUMP)</option>
                  <option value="bike">Manual / Bike (PUMP)</option>
                </select>
                <p className="section-hint">Session default when no checkpoint profile is loaded; a profile's Pump Type overrides it.</p>
              </div>
              )}

            <div className="form-group instr-toggles">
              <label>Options</label>
              <label className="instr-toggle">
                <input type="checkbox" checked={!!formData.ignoreDictionary} onChange={(e) => set({ ignoreDictionary: e.target.checked })} />
                <span>Ignore main Dictionary <span className="instr-toggle-hint">— use card Library only</span></span>
              </label>
              <label className="instr-toggle">
                <input type="checkbox" checked={!!formData.ignoreTokenSwapping} onChange={(e) => set({ ignoreTokenSwapping: e.target.checked })} />
                <span>Ignore token swapping <span className="instr-toggle-hint">— skip global word-replacement rules</span></span>
              </label>
            </div>

          </div>
        )}

        {/* ---- Custom Buttons (shared events/buttons editor) ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'events' ? 'block' : 'none' }}>
          <div className="events-editor">
            {!showButtonForm ? (
              <>
                {/* Button Sets: swap whole sets of buttons on the fly. Isolated by card mode. */}
                <div className="checkpoint-profile-bar" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
                  <span className="section-hint">Button Set <em>({cardMode})</em>:</span>
                  <select value={formData.activeButtonSetId || ''} onChange={(e) => loadButtonSet(e.target.value)}>
                    <option value="">(current — unsaved)</option>
                    {modeButtonSets.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={saveButtonSet}>Save as Set</button>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={updateButtonSet} disabled={!activeButtonSet}>Update</button>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={renameButtonSet} disabled={!activeButtonSet}>Rename</button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={deleteButtonSet} disabled={!activeButtonSet}>Delete</button>
                </div>
                <p className="section-hint" style={{ marginTop: 0 }}>Load a set to swap this card's buttons on the fly. Sets are separate for single, group, and instructor modes; they are not tied to a version or story.</p>

                <div className="events-header">
                  <h4>Custom Buttons</h4>
                  <div className="events-header-actions">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={bakeAllButtonTrees}
                      title="Fork every button's global tree link into this card (plus its Fire Tree dependencies and referenced MiniGames), so exports keep working on installs without your library. Built-in trees stay linked.">
                      ⚒ Bake tree links
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={handleAddButton} disabled={buttons.length >= 12}>+ Add Button</button>
                    {buttons.length >= 12 && <span className="limit-warning">Maximum 12 buttons</span>}
                  </div>
                </div>
                <p className="section-hint">Create buttons here, then assign them to specific stories.</p>
                <div className="events-list-editor">
                  {buttons.length === 0 ? (
                    <p className="empty-message">No buttons yet.</p>
                  ) : (
                    buttons.map((button) => (
                      <div key={button.buttonId} className={`event-item ${button.enabled === false ? 'disabled' : ''} ${button.autoGenerated ? 'auto-generated' : ''}`}>
                        <label className="toggle-switch">
                          <input type="checkbox" checked={button.enabled !== false} onChange={(e) => handleToggleButton(button.buttonId, e.target.checked)} />
                          <span className="toggle-slider"></span>
                        </label>
                        <div className="event-info">
                          <div className={`event-name ${button.enabled === false ? 'strikethrough' : ''}`}>
                            {button.name} <span style={{ color: '#666' }}>#{button.buttonId}</span>
                            {button.autoGenerated && <span className="auto-badge">Auto</span>}
                          </div>
                          <div className="event-meta">{button.autoGenerated ? 'Linked to flow' : `${button.actions?.length || 0} action(s)`}</div>
                        </div>
                        <div className="event-actions">
                          {!button.autoGenerated ? (
                            <>
                              <button type="button" className="btn btn-sm btn-secondary" onClick={() => handleEditButton(button)}>Edit</button>
                              <button type="button" className="btn btn-sm btn-danger" onClick={() => handleDeleteButton(button.buttonId)}>Delete</button>
                            </>
                          ) : (
                            <span className="auto-managed-hint">Managed by flow</span>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="event-form">
                <h4>{editingButtonId !== null ? `Edit Button #${editingButtonId}` : `New Button #${buttonForm.buttonId}`}</h4>
                <div className="form-group">
                  <label>Button Name *</label>
                  <input type="text" value={buttonForm.name} onChange={(e) => setButtonForm({ ...buttonForm, name: e.target.value })} placeholder="e.g., 'Quick Inflate'" />
                </div>
                {/* Simple mode: a button that is just one Steps script edits it directly (same step editor
                    as events/beats/scripts). Older action types live under "Advanced". */}
                {buttonForm.actions.length === 1 && buttonForm.actions[0].type === 'run_tree' && !showButtonAdvanced ? (
                  <div className="form-group">
                    <ScopeTreeSection
                      label="Steps" hint="what this button does, in order"
                      refValue={buttonForm.actions[0].config.treeRef || (buttonForm.actions[0].config.treeId ? { treeId: buttonForm.actions[0].config.treeId } : undefined)}
                      onChange={(ref) => handleUpdateAction(0, 'treeRef', ref)}
                      onForkClosure={forkTreeClosure}
                      defaultName={`${buttonForm.name || 'Button'} Steps`}
                      source={`from button: ${buttonForm.name || 'unnamed'}`}
                      rowProps={{ isPumpable: pumpUiActive, members, profiles: activeStory?.checkpointProfiles || [], cardGames: formData.miniGames || [] }}
                    />
                    <button type="button" className="btn btn-sm btn-link" style={{ padding: 0, fontSize: 12, opacity: 0.7 }} onClick={() => setShowButtonAdvanced(true)}>Advanced: older action types…</button>
                  </div>
                ) : (
                <div className="form-group">
                  <div className="actions-header">
                    <label>Actions (execute in order)</label>
                    <button type="button" className="btn btn-sm btn-secondary" onClick={handleAddAction}>+ Add Action</button>
                  </div>
                  <div className="actions-list">
                    {buttonForm.actions.length === 0 ? (
                      <p className="empty-message">No actions yet.</p>
                    ) : (
                      buttonForm.actions.map((action, index) => (
                        <div key={index} className="action-item">
                          <div className="action-reorder">
                            <button type="button" className="btn-icon-small" onClick={() => handleMoveAction(index, 'up')} disabled={index === 0}>▲</button>
                            <button type="button" className="btn-icon-small" onClick={() => handleMoveAction(index, 'down')} disabled={index === buttonForm.actions.length - 1}>▼</button>
                          </div>
                          <div className="action-config">
                            <select value={action.type} onChange={(e) => handleUpdateAction(index, 'type', e.target.value)}>
                              <option value="message">Send Message</option>
                              <option value="turn_on">Turn On Device</option>
                              <option value="cycle">Cycle Device</option>
                              <option value="trigger_blocks">Trigger Blocks</option>
                              <option value="run_tree">Run Trigger Tree</option>
                            </select>
                            {action.type === 'message' && (
                              <>
                                {isGroup && (
                                  <select value={action.config.memberId || ''} onChange={(e) => handleUpdateAction(index, 'memberId', e.target.value)} title="Which member sends this message">
                                    <option value="">Whole group (any member)</option>
                                    {members.map((m, mi) => <option key={m.id || mi} value={m.id}>{m.name || (mi === 0 ? 'Base character' : `Character ${mi + 1}`)}</option>)}
                                  </select>
                                )}
                                <textarea value={action.config.text || ''} onChange={(e) => handleUpdateAction(index, 'text', e.target.value)} placeholder="Instruction for AI..." rows={2} />
                              </>
                            )}
                            {(action.type === 'turn_on' || action.type === 'cycle') && (
                              <select value={action.config.device || ''} onChange={(e) => handleUpdateAction(index, 'device', e.target.value)}>
                                <option value="">Select Device...</option>
                                <option value="primary_pump">Primary Pump</option>
                                {devices?.map(d => (
                                  <option key={d.ip || d.deviceId} value={d.brand === 'govee' ? `govee:${d.deviceId}` : d.brand === 'tuya' ? `tuya:${d.deviceId}` : d.childId ? `${d.ip}:${d.childId}` : d.ip}>
                                    {d.name || d.alias || d.ip || d.deviceId}
                                  </option>
                                ))}
                              </select>
                            )}
                            {action.type === 'cycle' && (
                              <div className="cycle-inputs">
                                <input type="number" value={action.config.duration || 5} onChange={(e) => handleUpdateAction(index, 'duration', parseInt(e.target.value))} placeholder="Duration (s)" min="1" />
                                <input type="number" value={action.config.interval || 2} onChange={(e) => handleUpdateAction(index, 'interval', parseInt(e.target.value))} placeholder="Interval (s)" min="1" />
                              </div>
                            )}
                            {action.type === 'run_tree' && (
                              <ScopeTreeSection
                                label="" hint="build the tree inline, or link a library tree"
                                refValue={action.config.treeRef || (action.config.treeId ? { treeId: action.config.treeId } : undefined)}
                                onChange={(ref) => handleUpdateAction(index, 'treeRef', ref)}
                                onForkClosure={forkTreeClosure}
                                defaultName={`${buttonForm.name || 'Button'} Tree`}
                                source={`from button: ${buttonForm.name || 'unnamed'}`}
                                rowProps={{ isPumpable: pumpUiActive, members, profiles: activeStory?.checkpointProfiles || [], cardGames: formData.miniGames || [] , eventNames: [...new Set((activeStory?.checkpointProfiles || []).flatMap(pr => pr?.treeRefs?.events || []).map(b => b?.name).filter(Boolean))] }}
                              />
                            )}
                            {action.type === 'trigger_blocks' && (
                              <TriggerBlockComposer value={action.config.blocks || []} onChange={(v) => handleUpdateAction(index, 'blocks', v)}
                                rowProps={{ isPumpable: pumpUiActive, members, profiles: activeStory?.checkpointProfiles || [], eventNames: [...new Set((activeStory?.checkpointProfiles || []).flatMap(pr => pr?.treeRefs?.events || []).map(b => b?.name).filter(Boolean))] }} />
                            )}
                          </div>
                          <button type="button" className="btn-icon-small" onClick={() => handleDeleteAction(index)} title="Delete">🗑️</button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
                )}
                <div className="event-form-buttons">
                  <button type="button" className="btn btn-secondary" onClick={handleCancelButtonEdit}>Cancel</button>
                  <button type="button" className="btn btn-primary" onClick={handleSaveButton}>{editingButtonId !== null ? 'Update' : 'Create'}</button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ---- MiniGames tab: bake master-list games onto the card so exports carry them ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'minigames' ? 'block' : 'none' }}>
          <div className="form-section">
            <h4>Card MiniGames</h4>
            <p className="section-hint">
              Games added here are <strong>baked into the card</strong> (and its SwellD PNG export), so Call MiniGame
              blocks keep working on installs that don't have them. Exports also auto-bake any game a card tree
              references, even if you forget to add it here. When a game exists in both places the master list wins,
              so library edits keep applying until the card travels.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0' }}>
              <select value={gamePickId} onChange={(e) => setGamePickId(e.target.value)} style={{ minWidth: 260 }}>
                <option value="">— add a game from the master list —</option>
                {masterGames.filter(g => !(formData.miniGames || []).some(x => x.id === g.id)).map(g => (
                  <option key={g.id} value={g.id}>{g.name} ({g.type})</option>
                ))}
              </select>
              <button type="button" className="btn btn-sm btn-secondary" disabled={!gamePickId} onClick={addGameToCard}>+ Add to card</button>
            </div>
            {(formData.miniGames || []).length === 0 ? (
              <p className="empty-message">No games baked into this card yet.</p>
            ) : (
              (formData.miniGames || []).map(g => {
                const master = masterGames.find(m => m.id === g.id);
                const inSync = master && JSON.stringify(master.config || {}) === JSON.stringify(g.config || {}) && master.name === g.name;
                return (
                  <div key={g.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 2px', borderBottom: '1px solid rgba(128,128,128,0.25)' }}>
                    <strong style={{ minWidth: 150 }}>{g.name}</strong>
                    <span className="section-hint" style={{ minWidth: 90 }}>{g.type}</span>
                    <span className="section-hint">{master ? (inSync ? '🔗 in library' : '🔗 in library — card copy differs') : '📦 card-only (imported)'}</span>
                    <span style={{ flex: 1 }} />
                    {master && !inSync && (
                      <button type="button" className="btn btn-sm btn-secondary" onClick={() => refreshGameFromLibrary(g.id)}
                        title="Replace the card's baked copy with the library's current version">Re-copy from library</button>
                    )}
                    {!master && (
                      <button type="button" className="btn btn-sm btn-secondary" onClick={() => addGameToLibrary(g)}
                        title="Add this card-baked game to your master MiniGames list (keeps its id, so the card's trees use the library copy)">Add to library</button>
                    )}
                    <button type="button" className="btn-icon-small" onClick={() => removeGameFromCard(g.id)} title="Remove from card">🗑️</button>
                  </div>
                );
              })
            )}
            {(formData.treeLibrary || []).length > 0 && (
              <p className="section-hint" style={{ marginTop: 14 }}>
                This card also carries {(formData.treeLibrary || []).length} baked support tree(s) from “Bake tree links”
                (Custom Buttons tab) — Fire Tree dependencies that travel with the card.
              </p>
            )}
          </div>
        </div>

        {/* ---- Media tab: the character's personal media directory (image/video/audio) ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'media' ? 'block' : 'none' }}>
          <div className="form-section">
            <h4>Character Media</h4>
            {!mediaCharId ? (
              <p className="section-hint">Save the character first — media files live in the character's personal directory on disk, so a saved card is needed before files can be attached.</p>
            ) : (
              <>
                <p className="section-hint">
                  Files here belong to THIS card (never embedded in its JSON). A card with media exports as a
                  <strong> .zip</strong> — the SwellD PNG plus image/ video/ audio/ folders — and importing that zip
                  restores the files into the new card's media directory. Double-click a file to open it in the
                  system's viewer/player. Show them in chat with <code>[Image:filename]</code> /{' '}
                  <code>[Video:filename]</code> / <code>[Audio:filename]</code> (extension optional) — the main
                  media library is checked first, then this card's files, so card media works on any install.
                </p>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0' }}>
                  {['image', 'video', 'audio'].map(t => (
                    <button key={t} type="button" className={`btn btn-sm ${mediaSubTab === t ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => { setMediaSubTab(t); setMediaClonePick(''); }}>
                      {t === 'image' ? `🖼 Images (${charMedia.image.length})` : t === 'video' ? `🎬 Video (${charMedia.video.length})` : `🎵 Audio (${charMedia.audio.length})`}
                    </button>
                  ))}
                  <span style={{ flex: 1 }} />
                  <select value={mediaView} onChange={(e) => setMediaView(e.target.value)} title="View">
                    <option value="list">List</option>
                    <option value="icons-sm">Icons — small</option>
                    <option value="icons-md">Icons — medium</option>
                    <option value="icons-lg">Icons — large</option>
                  </select>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => mediaUploadRef.current?.click()}>+ Add file(s)</button>
                  <input ref={mediaUploadRef} type="file" multiple style={{ display: 'none' }}
                    accept={mediaSubTab === 'image' ? 'image/*' : mediaSubTab === 'video' ? 'video/*' : 'audio/*'}
                    onChange={handleMediaUpload} />
                  <select value={mediaClonePick} onChange={(e) => setMediaClonePick(e.target.value)} style={{ minWidth: 220 }}>
                    <option value="">— clone from the main media library —</option>
                    {(libMedia[mediaSubTab] || []).map(m => <option key={m.id} value={m.id}>{m.name || m.tag || m.id}</option>)}
                  </select>
                  <button type="button" className="btn btn-sm btn-secondary" disabled={!mediaClonePick} onClick={handleMediaClone}>Clone in</button>
                </div>
                {(charMedia[mediaSubTab] || []).length === 0 ? (
                  <p className="empty-message">No {mediaSubTab} files on this character yet.</p>
                ) : mediaView === 'list' ? (
                  (charMedia[mediaSubTab] || []).map(item => (
                    <div key={item.name} onDoubleClick={() => handleMediaOpen(item)} title="Double-click to open"
                      style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '5px 4px', borderBottom: '1px solid rgba(128,128,128,0.25)', cursor: 'default', userSelect: 'none' }}>
                      <span>{mediaSubTab === 'image' ? '🖼' : mediaSubTab === 'video' ? '🎬' : '🎵'}</span>
                      <strong style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</strong>
                      <span className="section-hint" style={{ minWidth: 80, textAlign: 'right' }}>{item.size >= 1048576 ? `${(item.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(item.size / 1024))} KB`}</span>
                      <span className="section-hint" style={{ minWidth: 90 }}>{new Date(item.mtime).toLocaleDateString()}</span>
                      <button type="button" className="btn-icon-small" onClick={() => handleMediaDelete(item.name)} title="Delete">🗑️</button>
                    </div>
                  ))
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    {(charMedia[mediaSubTab] || []).map(item => {
                      const px = mediaView === 'icons-sm' ? 80 : mediaView === 'icons-lg' ? 220 : 140;
                      return (
                        <div key={item.name} onDoubleClick={() => handleMediaOpen(item)} title={`${item.name} — double-click to open`}
                          style={{ width: px, cursor: 'default', userSelect: 'none', position: 'relative' }}>
                          {mediaSubTab === 'image' ? (
                            <img src={`${API_BASE}${item.url}`} alt={item.name} loading="lazy"
                              style={{ width: px, height: px, objectFit: 'cover', borderRadius: 6, display: 'block', background: 'rgba(128,128,128,0.15)' }} />
                          ) : mediaSubTab === 'video' ? (
                            <video src={`${API_BASE}${item.url}`} muted preload="metadata"
                              style={{ width: px, height: px, objectFit: 'cover', borderRadius: 6, display: 'block', background: 'rgba(128,128,128,0.15)' }} />
                          ) : (
                            <div style={{ width: px, height: px, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: px / 3, borderRadius: 6, background: 'rgba(128,128,128,0.15)' }}>🎵</div>
                          )}
                          <button type="button" className="btn-icon-small" onClick={() => handleMediaDelete(item.name)} title="Delete"
                            style={{ position: 'absolute', top: 2, right: 2 }}>🗑️</button>
                          <div className="section-hint" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* ---- Attributes tab (per-character in group mode; card/story level otherwise) ---- */}
        <div className="modal-body character-modal-body" style={{ display: activeTab === 'attributes' ? 'block' : 'none' }}>
          {(() => {
            // Groups edit the SHARED card attributes here — they apply to the whole group / blended
            // reply. Per-member attributes + dispositions live in the Members tab. Single cards keep
            // attributes + dispositions at the card/story level, exactly as before.
            const getAttr = (key) => (activeStory?.attributes?.[key]) || 0;
            const setAttr = (key, v) => updateAllStories(st => ({ ...st, attributes: { ...(st.attributes || {}), [key]: v } }));
            const getDisp = (field, dflt) => (formData[field] ?? dflt);
            const setDisp = (field, v) => setFormData(prev => ({ ...prev, [field]: v }));
            return (
          <div className="session-defaults-editor">
            <h4 style={{ marginTop: 0 }}>Inflation</h4>
            {isGroup && <p className="section-hint">Shared by the whole group. Which members can be inflated, and each member's traits, desires, pain tolerance and volume, are on the <strong>Members</strong> tab.</p>}
              {/* ---- Pumpable toggle + Default Pump Type + Manual Pump Maxes ----
                  In group mode the valid-inflation-target flag is per-member (Members tab); the
                  card-level pump settings below stay shared. ---- */}
              {!isGroup && (
                <div className="story-field auto-reply-field">
                  <label className="toggle-switch">
                    <input type="checkbox" checked={formData.isPumpable || false} onChange={(e) => set({ isPumpable: e.target.checked })} />
                    <span className="toggle-slider"></span>
                  </label>
                  <div className="auto-reply-text">
                    <span className="auto-reply-label">Is this character a valid inflation target?</span>
                    <span className="auto-reply-hint">Enables a capacity gauge on this character's portrait and lets pumps, triggers and the story inflate them</span>
                  </div>
                </div>
              )}


              {/* ---- Character inflation settings (gated on the card/group pump state) ---- */}
              {pumpUiActive && (
                <div style={{ marginTop: '0.5rem' }}>
                  <div className="story-field auto-reply-field">
                    <label className="toggle-switch">
                      <input type="checkbox" checked={!!formData.charPumpsFollowStory} onChange={(e) => set({ charPumpsFollowStory: e.target.checked })} />
                      <span className="toggle-slider"></span>
                    </label>
                    <div className="auto-reply-text">
                      <span className="auto-reply-label">Character pumps follow the story</span>
                      <span className="auto-reply-hint">After each character reply, a short extra LLM check reads it and switches each pumpable character's (simulated) pump on/off to match what the story says. One small call per reply that mentions pumping.</span>
                    </div>
                  </div>
                  <div className="form-group">
                    <label>Calibration Time (seconds)</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <input
                        type="number"
                        min={5}
                        max={600}
                        value={formData.charSyncCalibrationWithPlayer ? (playerPumpCalibration || formData.characterCalibrationTime || 60) : (formData.characterCalibrationTime || 60)}
                        onChange={(e) => set({ characterCalibrationTime: Math.min(600, Math.max(5, parseInt(e.target.value) || 60)) })}
                        disabled={formData.charSyncCalibrationWithPlayer}
                        style={{ width: '100px', opacity: formData.charSyncCalibrationWithPlayer ? 0.5 : 1 }}
                      />
                      <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                        <input
                          type="checkbox"
                          checked={formData.charSyncCalibrationWithPlayer || false}
                          onChange={(e) => set({ charSyncCalibrationWithPlayer: e.target.checked })}
                        />
                        Synchronize with Player Primary Pump
                      </label>
                    </div>
                    <div className="form-hint">
                      How many seconds of simulated inflation to reach 100% capacity. This is purely visual — no real devices are triggered.
                      {formData.charSyncCalibrationWithPlayer
                        ? (playerPumpCalibration ? ` Synced to player pump: ${playerPumpCalibration}s.` : ' No primary pump configured yet.')
                        : ' Pumps, triggers and the story start and stop it.'}
                    </div>
                  </div>

                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label>Burst Threshold (%)</label>
                    <input
                      type="number"
                      min={50}
                      max={200}
                      value={formData.charBurstPercent || 100}
                      onChange={(e) => set({ charBurstPercent: Math.min(200, Math.max(50, parseInt(e.target.value) || 100)) })}
                      style={{ width: '100px' }}
                    />
                    <div className="form-hint">
                      The capacity % at which this character pops. Inflation stops automatically at this threshold.
                      Values over 100% allow over-inflation before popping.
                    </div>
                    <div className="auto-reply-field" style={{ marginTop: '0.5rem' }}>
                      <label className="toggle-switch">
                        <input
                          type="checkbox"
                          checked={formData.hideCharBurstFromDetails ?? true}
                          onChange={(e) => set({ hideCharBurstFromDetails: e.target.checked })}
                        />
                        <span className="toggle-slider"></span>
                      </label>
                      <div className="auto-reply-text">
                        <span className="auto-reply-label">Hide from Details Panel</span>
                        <span className="auto-reply-hint">Hide character Auto-Pop threshold from the info panel in chat</span>
                      </div>
                    </div>
                  </div>

                  {/* Card-level single-character inflation dispositions — hidden for groups (members
                      carry their own per-member dispositions in the Members tab). */}
                  {!isGroup && (<>
                  {(formData.charInflateKnowledge || 'unaware') === 'unaware' && (
                    <p className="section-hint" style={{ marginTop: '1rem' }}>Knowledge of Inflation is <strong>Unaware</strong> (below), so desires about being inflated/popped are hidden — they can't want what they don't know exists.</p>
                  )}
                  {(formData.charInflateKnowledge || 'unaware') !== 'unaware' && (<>
                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label>Character's Desire to be Inflated</label>
                    <select value={formData.charInflateDesire || 'neutral'} onChange={(e) => set({ charInflateDesire: e.target.value })}>
                      <option value="terrified">Terrified — desperately does not want this</option>
                      <option value="reluctant">Reluctant — would prefer not to but may comply</option>
                      <option value="nervous">Nervous — anxious but not fully opposed</option>
                      <option value="neutral">Neutral — neither wants nor resists</option>
                      <option value="curious">Curious — intrigued and willing to try</option>
                      <option value="eager">Eager — actively wants to be inflated</option>
                      <option value="obsessed">Obsessed — craves inflation intensely</option>
                    </select>
                  </div>

                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label>Desire to be Popped</label>
                    <select value={formData.charPopDesire || 'terrified'} onChange={(e) => set({ charPopDesire: e.target.value })}>
                      <option value="terrified">Terrified — will do anything to avoid popping</option>
                      <option value="dreading">Dreading — deeply fears it but feels it coming</option>
                      <option value="anxious">Anxious — worried about the possibility</option>
                      <option value="resigned">Resigned — accepts it may happen</option>
                      <option value="indifferent">Indifferent — doesn't care either way</option>
                      <option value="curious">Curious — wonders what it would feel like</option>
                      <option value="willing">Willing — okay with popping if it happens</option>
                      <option value="eager">Eager — wants to pop</option>
                    </select>
                    <div className="form-hint">Affects AI behavior when character capacity reaches 60% or higher.</div>
                  </div>
                  </>)}

                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label>Pain Tolerance</label>
                    <select value={formData.painTolerance || 'normal'} onChange={(e) => set({ painTolerance: e.target.value })}>
                      <option value="very_low">Very low — hurts early</option><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="very_high">Very high — barely feels it</option>
                    </select>
                    <div className="form-hint">How fast pain climbs with capacity ([CharPain] / the pain in their belly state).</div>
                  </div>

                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label>Volume at 100% (cc)</label>
                    <input type="number" min="0" step="100" value={formData.volumeAt100 || ''} placeholder="e.g. 8500"
                      onChange={(e) => set({ volumeAt100: Math.max(0, parseInt(e.target.value, 10) || 0) })} />
                    <div className="form-hint">Mock volume: [CharVolume] = capacity × this. Only mentioned to the model when a readable gauge is in the scene. Blank = off.</div>
                  </div>
                  </>)}

                </div>
              )}

            {isGroup && !pumpUiActive && <p className="section-hint">No member is an inflation target yet — tick “valid inflation target” for a member on the Members tab.</p>}
            {!isGroup && (<>
            <h4 style={{ marginTop: '1.5rem' }}>Nature (trait strength)</h4>
            <p className="section-hint">How strongly each trait shapes this character — always on (low / medium / high), including how much they care about the player and others (Sadistic and Psychopathic lower it, Sensual raises it). Higher values also give an occasional extra push on single replies for variety.</p>

            {[
              { key: 'dominant', label: 'Dominant', hint: 'Take control of the situation. Be assertive, commanding, and decisive.' },
              { key: 'submissive', label: 'Submissive', hint: 'Yield and defer. Be eager to please, obedient, and responsive to direction.' },
              { key: 'sadistic', label: 'Sadistic', hint: 'Be cruel, teasing, and take pleasure in discomfort.' },
              { key: 'psychopathic', label: 'Psychopathic', hint: 'Be unhinged, unpredictable, and unsettling.' },
              { key: 'sensual', label: 'Sensual', hint: 'Be caring, tender, and amorous. Focus on intimacy and connection.' },
              { key: 'sexual', label: 'Sexual', hint: 'Be overtly aroused and flirtatious. Express desire openly.' }
            ].map(({ key, label, hint }) => (
              <div className="form-group" key={key}>
                <label>{label}: {getAttr(key)}%</label>
                <p className="section-hint">{hint}</p>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={getAttr(key)}
                  onChange={(e) => setAttr(key, parseInt(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
            ))}

            {!isGroup && (<>
            <h4 style={{ marginTop: '1.5rem' }}>Inflation Disposition</h4>
            <div className="form-group">
              <label>Knowledge of Inflation</label>
              <select value={getDisp('charInflateKnowledge', 'unaware')} onChange={(e) => setDisp('charInflateKnowledge', e.target.value)}>
                <option value="unaware">Unaware — doesn't know what inflation is</option>
                      <option value="confused">Confused — notices something but doesn't understand</option>
                      <option value="partial">Partial — understands the basics but not the full picture</option>
                      <option value="informed">Informed — knows exactly what inflation is and what's happening</option>
                      <option value="expert">Expert — deeply knowledgeable, may have experience</option>
              </select>
              <p className="section-hint">Unaware hides every inflation desire — someone who doesn't know inflation exists can't want it.</p>
            </div>
            {getDisp('charInflateKnowledge', 'unaware') !== 'unaware' && (<>
            <p className="section-hint">Always active, every reply: this character's baseline attitude toward inflating and popping others.</p>

            <div className="form-group">
              <label>Desire to Inflate Others</label>
              <select
                value={getDisp('desireToInflateOthers', 'none')}
                onChange={(e) => setDisp('desireToInflateOthers', e.target.value)}
              >
                <option value="none">None — no interest in inflating others</option>
                <option value="reluctant">Reluctant — would only inflate others if forced</option>
                <option value="indifferent">Indifferent — doesn't care either way</option>
                <option value="willing">Willing — happy to inflate others if asked</option>
                <option value="eager">Eager — actively wants to inflate others</option>
                <option value="obsessed">Obsessed — driven to inflate others at every opportunity</option>
                <option value="sadistic">Sadistic — inflates others specifically to cause discomfort</option>
              </select>
            </div>

            <div className="form-group">
              <label>Desire to Pop Others</label>
              <select
                value={getDisp('desireToPopOthers', 'none')}
                onChange={(e) => setDisp('desireToPopOthers', e.target.value)}
              >
                <option value="none">None — would never intentionally pop someone</option>
                <option value="avoidant">Avoidant — actively tries to prevent popping</option>
                <option value="careless">Careless — doesn't worry about it happening</option>
                <option value="curious">Curious — wonders what would happen</option>
                <option value="willing">Willing — okay with it if it happens</option>
                <option value="eager">Eager — actively tries to push others to pop</option>
                <option value="sadistic">Sadistic — wants to make others pop and enjoys it</option>
              </select>
            </div>
            </>)}
            </>)}
            </>)}
          </div>
            );
          })()}
        </div>

        {/* ---- Staged Portraits tab (ported from old charPortraits; gated on isPumpable; not for groups) ---- */}
        {!isInstructorMode && formData.isPumpable && !isGroup && (
          <div className="modal-body character-modal-body" style={{ display: activeTab === 'charPortraits' ? 'block' : 'none' }}>
            <div className="staged-portraits-section">
              <p className="section-hint">
                Upload portraits (images or videos) for capacity ranges. Videos loop as idle animations.
                Transition videos play once when crossing into a range. Empty slots inherit from the nearest lower range.
                {!character?.id && <strong> Save the character first to enable video uploads.</strong>}
              </p>

              {/* Export/Import Buttons */}
              {character?.id && (
                <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      const folder = character._isDefault ? 'default' : 'custom';
                      window.open(`/api/export/portrait-media/chars/${folder}/${character.id}`, '_blank');
                    }}
                  >
                    Export Portraits (Zip)
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => document.getElementById('portrait-zip-import')?.click()}
                  >
                    Import Portraits (Zip)
                  </button>
                  <input
                    id="portrait-zip-import"
                    type="file"
                    accept=".zip"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      e.target.value = '';
                      const folder = character._isDefault ? 'default' : 'custom';
                      const form = new FormData();
                      form.append('file', file);
                      try {
                        const res = await fetch(`/api/import/portrait-media/chars/${folder}/${character.id}`, {
                          method: 'POST',
                          body: form,
                        });
                        const result = await res.json();
                        if (result.success) {
                          alert(`Imported ${result.filesImported} portrait files. Reload the character to see changes.`);
                        } else {
                          alert('Import failed: ' + (result.error || 'Unknown error'));
                        }
                      } catch (err) {
                        alert('Import failed: ' + err.message);
                      }
                    }}
                  />
                </div>
              )}

              {/* Batch Crop/Position */}
              <div className="portrait-crop-editor">
                <h4>Batch Crop / Position</h4>
                <p className="section-hint">These values apply to ALL portrait media uniformly.</p>
                <div className="crop-controls">
                  <label>
                    Scale: {(formData.charPortraitCrop?.scale || 1).toFixed(2)}x
                    <input type="range" min="0.5" max="2" step="0.05"
                      value={formData.charPortraitCrop?.scale || 1}
                      onChange={(e) => handleCropChange('scale', parseFloat(e.target.value))}
                    />
                  </label>
                  <label>
                    Offset X: {formData.charPortraitCrop?.offsetX || 0}px
                    <input type="range" min="-100" max="100" step="1"
                      value={formData.charPortraitCrop?.offsetX || 0}
                      onChange={(e) => handleCropChange('offsetX', parseInt(e.target.value))}
                    />
                  </label>
                  <label>
                    Offset Y: {formData.charPortraitCrop?.offsetY || 0}px
                    <input type="range" min="-100" max="100" step="1"
                      value={formData.charPortraitCrop?.offsetY || 0}
                      onChange={(e) => handleCropChange('offsetY', parseInt(e.target.value))}
                    />
                  </label>
                </div>
              </div>

              {/* F3: Auto-generate the whole set via Stable Diffusion */}
              <CollapsibleSection title="Auto-Generate (Stable Diffusion)" subtitle="one prompt template -> the full staged set, via an A1111-compatible API">
                <div className="form-group">
                  <label>SD API URL <span className="section-hint">(AUTOMATIC1111 / SD.Next --api, e.g. http://gorgoroth:7860)</span></label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input type="text" value={sdUrl} onChange={(e) => setSdUrl(e.target.value)} placeholder="http://host:7860" style={{ flex: 1 }} />
                    <button type="button" className="btn btn-sm btn-secondary" disabled={sdBusy}
                      onClick={async () => { setSdStatus('Testing…'); try { const r = await apiFetch(`${API_BASE}/api/portraits/test`, { method: 'POST', body: JSON.stringify({ url: sdUrl }) }); setSdStatus(`Connected — ${r.models?.length || 0} models.`); } catch (e) { setSdStatus(`Connection failed: ${e.message}`); } }}>Test</button>
                  </div>
                </div>
                <div className="form-group">
                  <label>Prompt template <span className="section-hint">— <code>{'{desc}'}</code> becomes each range's belly description</span></label>
                  <textarea rows={3} value={sdPrompt} onChange={(e) => setSdPrompt(e.target.value)}
                    placeholder="e.g. photo of a young woman with red hair, standing, {desc}, soft studio light" />
                </div>
                <div className="form-group">
                  <label>Negative prompt</label>
                  <input type="text" value={sdNegative} onChange={(e) => setSdNegative(e.target.value)} />
                </div>
                <label className="tree-check" title="img2img-chain each range off the previous one so the set keeps one identity (first range is txt2img)">
                  <input type="checkbox" checked={sdChainRef} onChange={(e) => setSdChainRef(e.target.checked)} /> Chain ranges for a consistent identity
                </label>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={generateStagedSet} disabled={sdBusy || !character?.id}>
                    {sdBusy ? 'Generating…' : '⚡ Generate all ranges'}
                  </button>
                  {sdStatus && <span className="section-hint">{sdStatus}</span>}
                </div>
                {!character?.id && <p className="section-hint">Save the character first — generated images are written into its media folder.</p>}
              </CollapsibleSection>

              {/* Range Grid */}
              <div className="staged-portraits-grid">
                {[...STAGED_PORTRAIT_RANGES.filter(r => !r.isPop), { id: 'burst', label: 'BURST', isPop: true }].map((range) => {
                  const media = formData.charPortraitMedia?.[range.id];
                  const legacyImg = formData.charStagedPortraits?.[range.id];
                  const idleUrl = media?.idle || legacyImg;
                  const idleType = media?.idleType || (idleUrl ? 'image' : null);
                  const transUrl = media?.trans;

                  return (
                    <div key={range.id} className={`staged-portrait-card ${range.isPop ? 'pop-range' : ''}`}>
                      <div className="staged-portrait-label">{range.label}</div>

                      {/* Idle slot */}
                      <div className="media-slot">
                        <div className="media-slot-label">Idle {idleType === 'video' ? '(video)' : idleType === 'image' ? '(image)' : ''}</div>
                        <div
                          className="staged-portrait-upload"
                          onClick={() => charMediaIdleRefs.current[range.id]?.click()}
                        >
                          {idleUrl ? (
                            idleType === 'video' ? (
                              <video src={idleUrl} className="staged-portrait-preview" muted loop autoPlay playsInline />
                            ) : (
                              <img src={idleUrl} alt={`Idle for ${range.label}`} className="staged-portrait-preview" />
                            )
                          ) : (
                            <div className="staged-portrait-placeholder">
                              <span className="upload-icon">+</span>
                            </div>
                          )}
                        </div>
                        <input
                          ref={(el) => { charMediaIdleRefs.current[range.id] = el; }}
                          type="file"
                          accept="image/*,video/mp4,video/webm"
                          onChange={(e) => handleIdleUpload(e, range.id)}
                          style={{ display: 'none' }}
                        />
                        {idleUrl && (
                          <button type="button" className="btn btn-secondary btn-sm staged-portrait-remove"
                            onClick={(e) => { e.stopPropagation(); handleRemoveIdle(range.id); }}>
                            Remove
                          </button>
                        )}
                      </div>

                      {/* Transition slot */}
                      <div className="media-slot">
                        <div className="media-slot-label">Transition {transUrl ? '(video)' : ''}</div>
                        <div
                          className="staged-portrait-upload transition-slot"
                          onClick={() => character?.id && charMediaTransRefs.current[range.id]?.click()}
                          style={{ opacity: character?.id ? 1 : 0.4 }}
                        >
                          {transUrl ? (
                            <video src={transUrl} className="staged-portrait-preview" muted playsInline />
                          ) : (
                            <div className="staged-portrait-placeholder">
                              <span className="upload-icon">+</span>
                              <span className="upload-hint">video</span>
                            </div>
                          )}
                        </div>
                        <input
                          ref={(el) => { charMediaTransRefs.current[range.id] = el; }}
                          type="file"
                          accept="video/mp4,video/webm"
                          onChange={(e) => handleTransUpload(e, range.id)}
                          style={{ display: 'none' }}
                        />
                        {transUrl && (
                          <button type="button" className="btn btn-secondary btn-sm staged-portrait-remove"
                            onClick={(e) => { e.stopPropagation(); handleRemoveTrans(range.id); }}>
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {showBackups && !isDefaultReadOnly && (
          <div className="backups-panel">
            <p className="section-hint" style={{ margin: '0 0 6px' }}>Card backups — a copy of the <strong>whole card</strong> (every tab) stored inside it. Pick one to roll the editor back to it (asks first); Save to keep the rollback.</p>
            <div className="checkpoint-profile-bar" style={{ margin: 0 }}>
            <span className="section-hint">Backup:</span>
            <select value={formData.activeVersionId || ''} onChange={(e) => loadVersion(e.target.value)}
              title="Saved full-card snapshots. Picking one asks before replacing the editor with it.">
              <option value="">(current — no backup loaded)</option>
              {versions.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            <button type="button" className="btn btn-sm btn-secondary" onClick={saveVersion} title="Store the current card as a new backup">New backup</button>
            <button type="button" className="btn btn-sm btn-secondary" onClick={updateVersion} disabled={!formData.activeVersionId} title="Overwrite the selected backup with the current card">Update</button>
            <button type="button" className="btn btn-sm btn-secondary" onClick={renameVersion} disabled={!formData.activeVersionId} title="Rename the selected backup">Rename</button>
            <button type="button" className="btn btn-sm btn-danger" onClick={() => formData.activeVersionId && deleteVersion(formData.activeVersionId)} disabled={!formData.activeVersionId} title="Delete the selected snapshot (the current form is unchanged)">Delete</button>

            </div>
          </div>
        )}

        <div className="character-modal-footer">
          {isDefaultReadOnly ? (
            <>
              <span className="section-hint" style={{ flex: 1, alignSelf: 'center' }}>🔒 Default character — read-only. Duplicate it to make an editable copy.</span>
              <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
              <button type="button" className="btn btn-primary" onClick={handleDuplicateToEdit}>Duplicate to Edit</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-secondary btn-sm" style={{ marginRight: 'auto' }} onClick={() => setShowBackups(v => !v)}
                title="Full-card save points: store a copy of the whole card and roll back to it later">💾 Backups{versions.length ? ` (${versions.length})` : ''}</button>
              <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={handleSave}>Save</button>
            </>
          )}
        </div>
      </div>

      {showCropModal && (
        <MediaCropModal
          image={uploadedImage}
          orientation="portrait"
          onSave={handleCropSave}
          onCancel={() => { setShowCropModal(false); setUploadedImage(null); cropTargetRef.current = null; }}
        />
      )}

      {/* ---- Import SwellD card → member: two-pane picker (list | portrait + description) ---- */}
      {showSwellDPicker && (() => {
        const sel = swellDList.find(c => c.id === selectedSwellDId);
        const selStory = sel?.stories?.find(s => s.id === sel.activeStoryId) || sel?.stories?.[0];
        const selDesc = sel?.description || selStory?.description || '';
        return (
          <div className="modal-overlay" onClick={() => setShowSwellDPicker(false)}>
            <div className="modal" style={{ maxWidth: 640, width: '90%' }} onClick={(e) => e.stopPropagation()}>
              <div className="character-modal-header">
                <h3>Import SwellD card as member</h3>
                <button className="modal-close" onClick={() => setShowSwellDPicker(false)}>×</button>
              </div>
              <div className="modal-body" style={{ display: 'flex', gap: 16, minHeight: 280 }}>
                <div style={{ flex: '0 0 200px', borderRight: '1px solid var(--border-color, rgba(255,255,255,0.1))', paddingRight: 12, overflowY: 'auto', maxHeight: 360 }}>
                  {swellDList.map(c => (
                    <div key={c.id}
                      onClick={() => setSelectedSwellDId(c.id)}
                      className={`tree-check ${selectedSwellDId === c.id ? 'active' : ''}`}
                      style={{ padding: '6px 8px', borderRadius: 4, cursor: 'pointer', fontWeight: selectedSwellDId === c.id ? 700 : 400, background: selectedSwellDId === c.id ? 'var(--bg-input, rgba(255,255,255,0.08))' : 'transparent' }}>
                      {c.name || '(unnamed)'}
                    </div>
                  ))}
                </div>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {sel ? (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'center' }}>
                        {sel.avatar
                          ? <img src={sel.avatar} alt={sel.name} style={{ maxHeight: 160, maxWidth: '100%', borderRadius: 8, objectFit: 'cover' }} />
                          : <div className="avatar-placeholder" style={{ height: 160, width: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8 }}>No portrait</div>}
                      </div>
                      <h4 style={{ margin: '4px 0' }}>{sel.name || '(unnamed)'}</h4>
                      <p className="section-hint" style={{ whiteSpace: 'pre-wrap', overflowY: 'auto', maxHeight: 120 }}>{selDesc || 'No description.'}</p>
                    </>
                  ) : <p className="section-hint">Select a card on the left.</p>}
                </div>
              </div>
              <div className="character-modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowSwellDPicker(false)}>Cancel</button>
                <button type="button" className="btn btn-primary" onClick={confirmSwellDImport} disabled={!sel}>Import</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

// Ensure a story carries v2 welcomeMessages[]/scenarios[] arrays, migrating legacy
// single-string welcomeMessage/scenario fields. Non-destructive: the source story is
// spread first, so only the version arrays + active ids are normalized/filled.
function migrateStoryToV2(story, character) {
  let welcomeMessages = story.welcomeMessages;
  let activeWelcomeMessageId = story.activeWelcomeMessageId;
  const wmEmpty = !Array.isArray(welcomeMessages) || welcomeMessages.length === 0 ||
    (welcomeMessages.length === 1 && !welcomeMessages[0]?.text);
  if (wmEmpty) {
    if (story.welcomeMessage) welcomeMessages = [{ id: 'wm-1', text: story.welcomeMessage, llmEnhanced: story.llmEnhanced || false }];
    else if (character?.welcomeMessages?.length > 0 && character.welcomeMessages[0]?.text) welcomeMessages = character.welcomeMessages;
    else welcomeMessages = [{ id: 'wm-1', text: '', llmEnhanced: false }];
    activeWelcomeMessageId = welcomeMessages[0]?.id || null;
  }
  let scenarios = story.scenarios;
  let activeScenarioId = story.activeScenarioId;
  const scEmpty = !Array.isArray(scenarios) || scenarios.length === 0 ||
    (scenarios.length === 1 && !scenarios[0]?.text);
  if (scEmpty) {
    if (story.scenario) scenarios = [{ id: 'sc-1', text: story.scenario }];
    else if (character?.scenarios?.length > 0 && character.scenarios[0]?.text) scenarios = character.scenarios;
    else scenarios = [{ id: 'sc-1', text: '' }];
    activeScenarioId = scenarios[0]?.id || null;
  }
  const finalWmId = welcomeMessages.find(wm => wm.id === activeWelcomeMessageId)?.id || welcomeMessages[0]?.id;
  const finalScId = scenarios.find(sc => sc.id === activeScenarioId)?.id || scenarios[0]?.id;
  return {
    ...story,
    welcomeMessages,
    activeWelcomeMessageId: finalWmId,
    scenarios,
    activeScenarioId: finalScId,
    exampleDialogues: story.exampleDialogues || [],
  };
}

// Seed a unified card from an existing character (any legacy type) or a blank one.
// CRITICAL: spread the source FIRST so no top-level field is dropped on load — the
// explicit keys below only fill DEFAULTS for absent fields. formData is then a true
// superset of the card and the load/save round-trip is loss-free.
function buildInitial(character, defaultAuthorsNote) {
  const c = character || {};
  const stories = (c.stories || [{ id: 'story-1', name: 'Story', checkpointProfiles: [] }]).map(s => migrateStoryToV2(s, c));

  // ---- One-time migration: fold the retired flat group* keys into the active story ----
  // The old group-mode editor wrote greeting/scenario/dialogue to flat groupGreeting/
  // groupScenario/groupDialog/groupStory keys the backend never read (write-only dead ends).
  // Move any content the user already typed into the story arrays the backend DOES read, then
  // drop the dead keys so cards stop carrying them. Only seeds where the story slot is empty,
  // so it never clobbers real story content.
  const activeId = c.activeStoryId || stories[0]?.id || 'story-1';
  const aIdx = Math.max(0, stories.findIndex(s => s.id === activeId));
  const aStory = stories[aIdx];
  if (aStory) {
    if (c.groupGreeting && (aStory.welcomeMessages || []).every(w => !w?.text)) {
      aStory.welcomeMessages = [{ id: `wm-${Date.now()}`, text: c.groupGreeting, llmEnhanced: false }];
      aStory.activeWelcomeMessageId = aStory.welcomeMessages[0].id;
    }
    if (c.groupScenario && (aStory.scenarios || []).every(s => !s?.text)) {
      aStory.scenarios = [{ id: `sc-${Date.now()}`, text: c.groupScenario }];
      aStory.activeScenarioId = aStory.scenarios[0].id;
    }
    if (Array.isArray(c.groupDialog) && c.groupDialog.length && !(aStory.exampleDialogues || []).length) {
      aStory.exampleDialogues = c.groupDialog.map(d => ({ user: d.user || '', character: d.character || '' }));
    }
    if (c.groupStory && (aStory.name === 'Story' || !aStory.name)) aStory.name = c.groupStory;
    // New cards: tick the built-in "Inflation Tools" dictionary group by default.
    if (!character && !Array.isArray(aStory.dictionaryGroupIds)) {
      aStory.dictionaryGroupIds = ['dict-builtin-inflation-tools'];
    }
    stories[aIdx] = aStory;
  }
  // Drop the retired flat keys from the spread so the saved card no longer carries them.
  const { groupStory: _gs, groupGreeting: _gg, groupScenario: _gsc, groupResponseTokens: _grt, groupDialog: _gd, ...rest } = c;

  return {
    ...rest,
    id: c.id,
    name: c.name || '',
    // List-only label; never sent to the AI (no prompt builder reads it).
    shortDescription: c.shortDescription || '',
    hardInstruct: c.hardInstruct || '',
    avatar: c.avatar || '',
    gender: c.gender || '',
    description: c.description || '',
    personality: c.personality || '',
    responseContext: c.responseContext || '',
    responseTokens: c.responseTokens ?? '',
    historyDepth: c.historyDepth ?? '',
    instructor: c.instructor || { enabled: false },
    multiChar: (() => {
      const mc = c.multiChar || { enabled: false, characters: [{ id: `m-${Date.now()}`, name: c.name || '' }] };
      // The BASE member (index 0) IS the base character — always mirror the card's own identity onto
      // it (name/description/personality/gender/portrait). Auto + immutable: it's edited on the Main
      // tab, never as a separate member.
      const chars = (mc.characters || []).map((m, i) => i === 0
        ? { ...m, name: c.name || '', description: c.description || '', personality: c.personality || '', gender: c.gender || '', portrait: c.avatar || '' }
        : m);
      return { ...mc, characters: chars };
    })(),
    // Author's Note migrates onto the card; legacy cards seed from the global default.
    authorsNote: c.authorsNote ?? defaultAuthorsNote ?? '',
    mission: c.mission || '',
    instructorProfileId: c.instructorProfileId || '',
    instructorDisposition: c.instructorDisposition || 'knowledgeable',
    instructorLibraryGroupIds: c.instructorLibraryGroupIds || [],
    isPumpable: c.isPumpable || false,
    defaultPumpType: c.defaultPumpType || 'electric',
    // Character inflation settings (gated on isPumpable in the UI).
    characterCalibrationTime: c.characterCalibrationTime || 60,
    charBurstPercent: c.charBurstPercent || 100,
    hideCharBurstFromDetails: c.hideCharBurstFromDetails ?? true,
    charSyncCalibrationWithPlayer: c.charSyncCalibrationWithPlayer || false,
    // Legacy: "unaware" was saved by default for every card; an operator (not inflatable) with
    // Inflate/Pop-Others desires clearly knows — load it as Informed so those fields stay visible.
    charInflateKnowledge: ((c.charInflateKnowledge || 'unaware') === 'unaware' && !c.isPumpable
      && ((c.desireToInflateOthers && c.desireToInflateOthers !== 'none') || (c.desireToPopOthers && c.desireToPopOthers !== 'none')))
      ? 'informed' : (c.charInflateKnowledge || 'unaware'),
    charInflateDesire: c.charInflateDesire || 'neutral',
    charPopDesire: c.charPopDesire || 'terrified',
    // Staged portrait media.
    charStagedPortraits: c.charStagedPortraits || {},
    charPortraitMedia: c.charPortraitMedia || {},
    charPortraitCrop: c.charPortraitCrop || { scale: 1, offsetX: 0, offsetY: 0 },
    buttons: c.buttons || c.events || [],
    buttonSets: Array.isArray(c.buttonSets) ? c.buttonSets : [],
    activeButtonSetId: c.activeButtonSetId || '',
    stories,
    activeStoryId: c.activeStoryId || stories[0]?.id || 'story-1',
    versions: c.versions || [],
    activeVersionId: c.activeVersionId || null,
    standardStash: c.standardStash || null,
    instructorStash: c.instructorStash || null,
  };
}

export default UnifiedCharacterEditor;
