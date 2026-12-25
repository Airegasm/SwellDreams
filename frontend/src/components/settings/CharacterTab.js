import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useError } from '../../context/ErrorContext';
import { API_BASE, isInstructor } from '../../config';
import { apiFetch } from '../../utils/api';
import UnifiedCharacterEditor from '../modals/UnifiedCharacterEditor';
import './SettingsTabs.css';

// Character description/meta: hard-capped to 3 rows by default with a chevron toggle to expand.
// The clamp + toggle only take effect where the meta wraps (mobile); on desktop the meta stays a
// single-line ellipsis and the toggle never appears (no vertical overflow + hidden via CSS).
function ClampedMeta({ text }) {
  const ref = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      // Measure in the clamped state: >3 wrapped rows => scrollHeight exceeds the clamped box.
      if (!expanded) setOverflowing(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [text, expanded]);
  return (
    <div className="list-item-meta meta-clamp-wrap">
      <span ref={ref} className={`meta-text ${expanded ? 'is-expanded' : ''}`}>{text}</span>
      {(overflowing || expanded) && (
        <button
          type="button"
          className="meta-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? 'Collapse description' : 'Expand description'}
          onClick={(e) => { e.stopPropagation(); setExpanded(v => !v); }}
        >
          {expanded ? '▾' : '▸'}
        </button>
      )}
    </div>
  );
}

function CharacterTab() {
  const { characters, setCharacters, settings, api, startNewSession, personas } = useApp();
  const { showError, showSuccess } = useError();
  const navigate = useNavigate();
  const location = useLocation();
  const [showEditor, setShowEditor] = useState(false);
  // The character being edited, captured at open time. Used as the round-trip backstop
  // on save (see handleSave) — spread first so any on-disk fields the editor didn't
  // surface in formData survive.
  const [editing, setEditing] = useState(null);
  const [importing, setImporting] = useState(false);
  const [showCommunity, setShowCommunity] = useState(false);
  const [communityCards, setCommunityCards] = useState(null);
  const [communityImporting, setCommunityImporting] = useState(null);
  const loadCommunityCards = async () => {
    setCommunityCards(null);
    try { setCommunityCards(await apiFetch(`${API_BASE}/api/community/cards`, { timeout: 20000 })); }
    catch (e) { setCommunityCards({ error: e.message || 'Could not reach the community repo' }); }
  };
  const [importingV2V3, setImportingV2V3] = useState(false);
  const [showImportGuidance, setShowImportGuidance] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportCharacter, setExportCharacter] = useState(null);
  const [exportFormat, setExportFormat] = useState('swelld');
  const [exportStoryMode, setExportStoryMode] = useState('all');
  const [selectedStoryIds, setSelectedStoryIds] = useState([]);
  const [exporting, setExporting] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('recent');
  const listRef = useRef(null);
  const fileInputRef = useRef(null);
  const v2v3FileInputRef = useRef(null);

  // Character Creator hand-off: open the freshly generated card in the editor once it's in the list
  // (the create response and the WS character delta can land in either order). Clear the router
  // state afterwards so a refresh/back doesn't reopen it.
  const pendingOpenId = location.state?.openCharacterId;
  useEffect(() => {
    if (!pendingOpenId) return;
    const c = characters.find(x => x.id === pendingOpenId);
    if (!c) return;
    setEditing(c);
    setShowEditor(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [pendingOpenId, characters, navigate, location.pathname]);

  const toggleFavorite = async (character) => {
    try {
      await api.updateCharacter(character.id, { ...character, isFavorite: !character.isFavorite });
    } catch (error) {
      console.error('Failed to toggle favorite:', error);
    }
  };

  // Filter and sort characters
  const sortedCharacters = [...characters]
    .filter(c => !searchQuery || c.name?.toLowerCase().includes(searchQuery.toLowerCase()))
    .sort((a, b) => {
      // Active always first
      if (a.id === settings.activeCharacterId) return -1;
      if (b.id === settings.activeCharacterId) return 1;
      // Pin immutable, ships-with-the-app cards (e.g. Inflation Assistant) near the top
      // so they're easy to find regardless of sort mode / timestamps.
      if (a.immutable && !b.immutable) return -1;
      if (b.immutable && !a.immutable) return 1;
      switch (sortBy) {
        case 'az': return (a.name || '').localeCompare(b.name || '');
        case 'za': return (b.name || '').localeCompare(a.name || '');
        case 'recent': return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
        case 'oldest': return (a.createdAt || 0) - (b.createdAt || 0);
        case 'favorites': return (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0);
        default: return 0;
      }
    });

  // New card: the unified editor itself chooses the shape (Instructor Mode tickbox,
  // Add Character for groups), so there's no up-front type selector anymore.
  const handleNew = () => {
    setEditing(null);
    setShowEditor(true);
  };

  const handleEdit = (character) => {
    setEditing(character);
    setShowEditor(true);
  };

  // Single save path for all three legacy shapes. formData (from the editor) is
  // authoritative — buildInitial spreads the source so it's a true superset — but we
  // still spread the originally-loaded character first as a backstop for any field
  // added on disk after the card was opened (preserves unknown/legacy fields).
  const handleSave = async (formData) => {
    try {
      const merged = { ...(editing || {}), ...formData };
      if (editing?.id) {
        await api.updateCharacter(editing.id, merged);
      } else {
        await api.createCharacter(merged);
      }
      setShowEditor(false);
      setEditing(null);
    } catch (error) {
      console.error('Failed to save character:', error);
      alert('Failed to save character. Please try again.');
    }
  };

  const handleDelete = async (id) => {
    if (window.confirm('Delete this character?')) {
      try {
        await api.deleteCharacter(id);
      } catch (error) {
        console.error('Failed to delete character:', error);
      }
    }
  };

  // Built-in characters back to how they shipped: one, or every changed one.
  const changedBase = characters.filter(c => c._isBase && !c._isDefault);
  const restoreBase = async (one) => {
    const list = one ? [one] : changedBase;
    if (!window.confirm(`Undo all your changes to ${list.map(c => c.name).join(', ')} and go back to the original${list.length > 1 ? 's' : ''}? Characters you made or imported are not touched.`)) return;
    try {
      const r = await apiFetch(`${API_BASE}/api/characters/restore-base`, { method: 'POST', body: JSON.stringify(one ? { id: one.id } : {}) });
      showSuccess?.(`Restored ${r.restored.join(', ')}`);
    } catch (error) { showError?.(error.message || 'Failed to restore base characters'); }
  };

  const handleSetActive = async (id) => {
    try {
      await api.updateSettings({ activeCharacterId: id });
      // Scroll to top after setting active
      if (listRef.current) {
        listRef.current.scrollTop = 0;
      }
      // Always jump to chat. The backend already restored this character's most-recent chat (or
      // cleared it for a fresh start). Only force a brand-new session when the toggle is on.
      navigate('/');
      if (settings?.globalCharacterControls?.startNewSessionOnSelect ?? false) {
        setTimeout(() => startNewSession(), 100);
      }
    } catch (error) {
      console.error('Failed to set active character:', error);
    }
  };

  const getActiveStoryName = (character) => {
    if (!character.stories || character.stories.length === 0) return 'None';
    const activeStory = character.stories.find(s => s.id === character.activeStoryId);
    return activeStory?.name || character.stories[0]?.name || 'Story 1';
  };

  const handleExport = (character) => {
    setExportCharacter(character);
    setExportFormat('swelld');
    setExportStoryMode('all');
    setSelectedStoryIds([]);
    setShowExportModal(true);
  };

  const handleExportConfirm = async () => {
    if (!exportCharacter) return;

    setExporting(true);
    try {
      const isZip = exportFormat === 'swelld-zip';
      let response;
      if (isZip) {
        // ZIP = the full SwellD PNG + the character's media folders (all stories; media is per-card).
        response = await fetch(`${API_BASE}/api/export/character/${exportCharacter.id}/zip`);
      } else {
        const body = {
          format: exportFormat,
          storyMode: exportStoryMode,
          selectedStoryIds: exportStoryMode === 'selected' ? selectedStoryIds : [],
        };
        response = await fetch(`${API_BASE}/api/export/character/${exportCharacter.id}/png`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
      }

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Export failed');
      }

      const blob = await response.blob();
      const safeName = (exportCharacter.name || 'Character').replace(/[^a-z0-9]/gi, '_');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName}.${isZip ? 'zip' : 'png'}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showSuccess?.(`Exported "${exportCharacter.name}" as ${isZip ? 'SwellD ZIP (card + media)' : exportFormat === 'v3' ? 'V3 PNG' : 'SwellD PNG'}`);
      setShowExportModal(false);
    } catch (error) {
      console.error('Failed to export character PNG:', error);
      showError?.(error.message || 'Failed to export character');
    } finally {
      setExporting(false);
    }
  };

  const handleStoryToggle = (storyId) => {
    setSelectedStoryIds(prev =>
      prev.includes(storyId)
        ? prev.filter(id => id !== storyId)
        : [...prev, storyId]
    );
  };

  const handleCopy = async (character) => {
    try {
      // Create a copy without the id (server will generate new one)
      const { id, _isDefault, _isBase, createdAt, updatedAt, ...charData } = character;
      const copyData = {
        ...charData,
        name: `${character.name} (Copy)`
      };
      await api.createCharacter(copyData);
      showSuccess?.(`Created copy of "${character.name}"`);
    } catch (error) {
      console.error('Failed to copy character:', error);
      showError?.('Failed to copy character');
    }
  };

  const handleImport = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setImporting(true);

    try {
      const fileName = file.name.toLowerCase();

      if (fileName.endsWith('.png') || fileName.endsWith('.zip') || fileName.endsWith('.swelld')) {
        // PNG/ZIP/SwellD file — send as FormData to character-card import. The server sniffs the
        // payload: a ZIP is unwrapped to its card + media (media lands in the new character's
        // personal media folders), a bare card imports as before.
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch(`${API_BASE}/api/import/character-card`, {
          method: 'POST',
          body: formData
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || 'Failed to import character card');
        }

        const result = await response.json();
        showSuccess?.(result.message || `Imported "${result.character?.name || 'character'}" successfully`);
        // Refresh character list in case WebSocket broadcast was missed
        api.getCharacters().then(chars => { if (chars) setCharacters(chars); }).catch(() => {});
      } else {
        // JSON file — existing behavior
        const text = await file.text();
        const data = JSON.parse(text);

        if (data.type !== 'swelldreams-character') {
          throw new Error('Invalid file: Expected a SwellDreams character export file.');
        }

        const result = await apiFetch(`${API_BASE}/api/import/character`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });

        showSuccess?.(`Imported "${result.character?.name || 'character'}" successfully`);
      }
    } catch (error) {
      console.error('Failed to import character:', error);
      showError?.(error.message || 'Failed to import character');
    } finally {
      setImporting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleV2V3Import = async (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;

    setImportingV2V3(true);

    const results = { success: 0, failed: 0, names: [] };

    for (const file of files) {
      try {
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch(`${API_BASE}/api/import/character-card`, {
          method: 'POST',
          body: formData
        });

        if (!response.ok) {
          let errorMsg = 'Failed to import character card';
          try {
            const error = await response.json();
            errorMsg = error.error || errorMsg;
          } catch (_) {
            // Response body wasn't JSON
          }
          throw new Error(errorMsg);
        }

        const result = await response.json();
        results.success++;
        results.names.push(result.character?.name || file.name);
      } catch (error) {
        results.failed++;
        console.error(`[V2/V3 Import] Failed to import "${file.name}":`, error);
        showError?.(`Skipped "${file.name}": ${error.message}`);
      }
    }

    // Refresh character list
    api.getCharacters().then(chars => { if (chars) setCharacters(chars); }).catch(() => {});

    if (results.success > 0) {
      const msg = results.success === 1
        ? `Imported "${results.names[0]}" successfully`
        : `Imported ${results.success} character${results.success > 1 ? 's' : ''} successfully${results.failed > 0 ? ` (${results.failed} skipped)` : ''}`;
      showSuccess?.(msg);
    }

    // Show setup guidance modal for converted characters
    if (results.success > 0) {
      setTimeout(() => {
        setShowImportGuidance(true);
      }, 500);
    }

    setImportingV2V3(false);
    if (v2v3FileInputRef.current) {
      v2v3FileInputRef.current.value = '';
    }
  };

  const handleV2V3ImportClick = () => {
    v2v3FileInputRef.current?.click();
  };

  // Check if character has any assigned flows (for embed flows option)
  const characterHasFlows = (character) => {
    if (character.assignedFlows?.length > 0) return true;
    if (character.stories) {
      for (const story of character.stories) {
        if (story.assignedFlows?.length > 0) return true;
      }
    }
    return false;
  };

  return (
    <div className="settings-tab">
      {/* Moved out of Global Character Controls: governs whether pressing "Use" starts a fresh chat. */}
      <div className="character-control-row" style={{ marginBottom: 'var(--spacing-md)' }}>
        <label className="toggle-switch">
          <input
            type="checkbox"
            checked={settings?.globalCharacterControls?.startNewSessionOnSelect ?? false}
            onChange={(e) => api.updateSettings?.({ globalCharacterControls: { ...(settings?.globalCharacterControls || {}), startNewSessionOnSelect: e.target.checked } }).catch(() => {})}
          />
          <span className="toggle-slider"></span>
        </label>
        <div className="control-label-group">
          <span className="toggle-label">"Use" Begins New Chat Session</span>
          <span className="control-hint">When ON, pressing "Use" on a character clears the chat and starts a fresh session.</span>
        </div>
      </div>

      <div className="tab-header-actions">
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleImport}
          accept=".json,.png,.zip,.swelld"
          style={{ display: 'none' }}
        />
        <input
          type="file"
          ref={v2v3FileInputRef}
          onChange={handleV2V3Import}
          accept=".json,.png"
          multiple
          style={{ display: 'none' }}
        />
        <button
          className="btn btn-primary"
          onClick={handleNew}
        >
          + New Character
        </button>
        <button
          className="btn btn-secondary"
          onClick={handleImportClick}
          disabled={importing}
          title="Import SwellDreams character from JSON or PNG file"
        >
          {importing ? 'Importing...' : 'Import'}
        </button>
        <button
          className="btn btn-secondary"
          onClick={handleV2V3ImportClick}
          disabled={importingV2V3}
          title="Import V2/V3 character card (JSON or PNG)"
        >
          {importingV2V3 ? 'Converting...' : 'Convert V2/V3'}
        </button>
        <button
          className="btn btn-secondary"
          onClick={() => { setShowCommunity(true); loadCommunityCards(); }}
          title="Browse and import cards from the community repo (Settings.cardRepo)"
        >
          🌐 Community
        </button>
        <button
          className="btn btn-secondary"
          onClick={() => restoreBase()}
          disabled={!changedBase.length}
          title={changedBase.length ? `Undo your changes to: ${changedBase.map(c => c.name).join(', ')}` : 'All built-in characters are already in their original state'}
        >
          Restore Base Chars
        </button>
      </div>

      {/* F6 v1: community card browser — git-backed repo, one-click import */}
      {showCommunity && (
        <div className="modal-overlay" onClick={() => setShowCommunity(false)}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header"><h3>Community Cards</h3>
              <button className="modal-close" onClick={() => setShowCommunity(false)}>×</button></div>
            <div className="modal-body">
              {communityCards === null ? <p>Loading…</p>
                : communityCards.error ? <p className="section-hint">{communityCards.error}</p>
                : !communityCards.cards?.length ? <p className="section-hint">No cards published yet{communityCards.note ? ` — ${communityCards.note}` : ''}. Repo: <code>{communityCards.repo}</code></p>
                : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <p className="section-hint">From <code>{communityCards.repo}</code> ({communityCards.cards.length} cards)</p>
                    {communityCards.cards.map(c => (
                      <div key={c.name} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name}</span>
                        <span className="section-hint">{(c.size / 1024 / 1024).toFixed(1)}MB</span>
                        <button className="btn btn-sm btn-primary" disabled={communityImporting === c.name}
                          onClick={async () => {
                            setCommunityImporting(c.name);
                            try {
                              await apiFetch(`${API_BASE}/api/community/import`, { method: 'POST', body: JSON.stringify({ url: c.url }), timeout: 300000 });
                              showSuccess?.(`Imported ${c.name}`);
                            } catch (e) { showError?.(e.message || 'Import failed'); }
                            finally { setCommunityImporting(null); }
                          }}>
                          {communityImporting === c.name ? 'Importing…' : 'Import'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              <p className="section-hint" style={{ marginTop: 10 }}>
                To publish: fork the repo, add your exported .png/.zip under <code>cards/</code>, open a PR.
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="list-toolbar">
        <input
          type="text"
          className="list-search"
          placeholder="Search characters..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <select className="list-sort" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
          <option value="recent">Most Recent</option>
          <option value="oldest">Oldest First</option>
          <option value="az">A → Z</option>
          <option value="za">Z → A</option>
          <option value="favorites">Favorites</option>
        </select>
      </div>

      <div className="list" ref={listRef}>
        {sortedCharacters.length === 0 ? (
          <p className="text-muted">{searchQuery ? 'No characters match your search.' : 'No characters yet. Create one to get started!'}</p>
        ) : (
          sortedCharacters.map((character) => (
            <div
              key={character.id}
              className={`list-item card-style ${settings.activeCharacterId === character.id ? 'active' : ''}`}
            >
              <div className="card-header">
                <button
                  className={`favorite-star ${character.isFavorite ? 'active' : ''}`}
                  onClick={(e) => { e.stopPropagation(); toggleFavorite(character); }}
                  title={character.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                >
                  {character.isFavorite ? '★' : '☆'}
                </button>
                {character.avatar ? (
                  <img
                    src={character.avatar}
                    alt={character.name}
                    className="card-avatar"
                  />
                ) : (
                  <div className="card-avatar-placeholder">
                    {character.name?.charAt(0)?.toUpperCase() || 'C'}
                  </div>
                )}
                <div className="card-info">
                  <div className="name-row">
                    <div className="list-item-name">
                      {character.name}
                    </div>
                    {isInstructor(character) && (
                      <span className="multi-char-badge">Instructor</span>
                    )}
                    {character.multiChar?.enabled && (<>
                      <span className="multi-char-badge">Multi-Char</span>
                      <span className="early-access-badge">Early Access Beta</span>
                    </>)}
                    {character.isPumpable && !character.multiChar?.enabled && !isInstructor(character) && (
                      <span className="pumpable-badge">Pumpable</span>
                    )}
                    {settings.activeCharacterId === character.id && (
                      <span className="active-badge">Active</span>
                    )}
                  </div>
                  <ClampedMeta
                    text={character.shortDescription
                      ? character.shortDescription
                      : isInstructor(character)
                        ? (character.mission || 'Instructor')
                        : character.multiChar?.enabled
                          ? character.multiChar.characters.map(c => c.name).filter(Boolean).join(', ')
                          : character.description}
                  />
                  {character.multiChar?.enabled && character.multiChar.characters?.length > 1 && (
                    <div className="list-item-members">
                      <span className="members-label">Members:</span> {character.multiChar.characters.map(c => c.name).filter(Boolean).join(', ')}
                    </div>
                  )}
                </div>
                <div className="use-button-column">
                  {settings.activeCharacterId !== character.id && (
                    <button
                      className="btn btn-sm btn-success"
                      onClick={() => handleSetActive(character.id)}
                    >
                      Use
                    </button>
                  )}
                </div>
                <div className="list-item-actions">
                  <button
                    className="btn btn-sm btn-secondary"
                    onClick={() => handleEdit(character)}
                  >
                    Edit
                  </button>
                  <button
                    className="btn btn-sm btn-secondary"
                    onClick={() => handleCopy(character)}
                    title="Create a copy of this character"
                  >
                    Copy
                  </button>
                  <button
                    className="btn btn-sm btn-secondary"
                    onClick={() => handleExport(character)}
                    title="Export character as PNG character card"
                  >
                    Export
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => handleDelete(character.id)}
                    disabled={character._isBase}
                    title={character._isBase ? 'Built-in characters cannot be deleted' : 'Delete character'}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <div className="card-footer">
                <div className="flow-line">
                  <span className="flow-line-label">Active Story:</span>
                  <span className="flow-line-content">
                    {getActiveStoryName(character)}
                  </span>
                  {character._isBase && (
                    <span className="default-char-notice">
                      {character._isDefault ? 'Base character' : <>Base character, changed <button type="button" className="btn btn-sm btn-secondary" onClick={() => restoreBase(character)}>Restore</button></>}
                    </span>
                  )}
                </div>
                {/* Linked persona: picked with this character; "auto-load" switches to it on select. */}
                {(() => {
                  const links = settings?.characterPersonaLinks || {};
                  const link = links[character.id] || {};
                  const setLink = (patch) => {
                    const next = { ...link, ...patch };
                    const all = { ...links };
                    if (!next.personaId) delete all[character.id]; else all[character.id] = { personaId: next.personaId, auto: next.auto !== false };
                    api.updateSettings({ characterPersonaLinks: all }).catch(() => {});
                  };
                  return (
                    <div className="flow-line char-persona-link" onClick={(e) => e.stopPropagation()}>
                      <span className="flow-line-label">Persona:</span>
                      <select value={link.personaId || ''} onChange={(e) => setLink({ personaId: e.target.value, auto: link.personaId ? link.auto : true })}
                        title="A persona that goes with this character">
                        <option value="">— whoever is selected —</option>
                        {(personas || []).map(p => <option key={p.id} value={p.id}>{p.displayName || p.name || p.id}</option>)}
                      </select>
                      {link.personaId && (
                        <label className="inline-check" title="Selecting this character also switches to this persona">
                          <input type="checkbox" checked={link.auto !== false} onChange={(e) => setLink({ auto: e.target.checked })} /> auto-load
                        </label>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          ))
        )}
      </div>

      {showEditor && (
        <UnifiedCharacterEditor
          isOpen={showEditor}
          onClose={() => { setShowEditor(false); setEditing(null); }}
          onSave={handleSave}
          character={editing}
          defaultAuthorsNote={settings.globalPrompt}
        />
      )}

      {/* Export Character Modal */}
      {showExportModal && exportCharacter && (
        <div className="modal-overlay" onClick={() => !exporting && setShowExportModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '480px' }}>
            <div className="modal-header">
              <h3>Export "{exportCharacter.name}"</h3>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Format Selection */}
              <div>
                <label style={{ fontWeight: 'bold', marginBottom: '8px', display: 'block' }}>Export Format</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="exportFormat"
                      value="swelld"
                      checked={exportFormat === 'swelld'}
                      onChange={() => setExportFormat('swelld')}
                    />
                    <span><strong>SwellD</strong> — Full SwellDreams format with logo overlay</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="exportFormat"
                      value="v3"
                      checked={exportFormat === 'v3'}
                      onChange={() => setExportFormat('v3')}
                    />
                    <span><strong>V3</strong> — SillyTavern-compatible character card</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="exportFormat"
                      value="swelld-zip"
                      checked={exportFormat === 'swelld-zip'}
                      onChange={() => setExportFormat('swelld-zip')}
                    />
                    <span><strong>SwellD ZIP</strong> — SwellD PNG plus the character's attached media (image/ video/ audio/ folders)</span>
                  </label>
                </div>
              </div>

              {/* Story Selection */}
              <div>
                <label style={{ fontWeight: 'bold', marginBottom: '8px', display: 'block' }}>Stories to Include</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="storyMode"
                      value="all"
                      checked={exportStoryMode === 'all'}
                      onChange={() => setExportStoryMode('all')}
                    />
                    <span>Include All Stories</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="storyMode"
                      value="selected"
                      checked={exportStoryMode === 'selected'}
                      onChange={() => setExportStoryMode('selected')}
                    />
                    <span>Include Selected Stories</span>
                  </label>
                </div>

                {/* Story Checklist */}
                {exportStoryMode === 'selected' && exportCharacter.stories?.length > 0 && (
                  <div style={{
                    marginTop: '8px',
                    marginLeft: '24px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    maxHeight: '150px',
                    overflowY: 'auto',
                    padding: '8px',
                    border: '1px solid var(--border-color, #333)',
                    borderRadius: '4px',
                    background: 'var(--bg-secondary, #1a1a2e)'
                  }}>
                    {exportCharacter.stories.map(story => (
                      <label key={story.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={selectedStoryIds.includes(story.id)}
                          onChange={() => handleStoryToggle(story.id)}
                        />
                        <span>
                          {story.name || 'Untitled Story'}
                          {story.id === exportCharacter.activeStoryId ? ' (Active)' : ''}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="modal-footer" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button
                className="btn btn-secondary"
                onClick={() => setShowExportModal(false)}
                disabled={exporting}
              >
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={handleExportConfirm}
                disabled={exporting || (exportStoryMode === 'selected' && selectedStoryIds.length === 0)}
              >
                {exporting ? 'Exporting...' : 'Export'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* V2/V3 Import Guidance Modal */}
      {showImportGuidance && (
        <div className="modal-overlay" onClick={() => setShowImportGuidance(false)}>
          <div className="modal import-guidance-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>V2/V3 Character Import - Important Information</h3>
            </div>
            <div className="modal-body import-guidance-content">
              <p className="guidance-intro">
                <strong>SwellDreams is built around welcome messages and scenarios that hint at, set up, or mention inflation.</strong>
              </p>

              <p className="guidance-warning">
                Your imported welcome message and scenario may not play out the same way as they do in other LLM frontends without tweaking those fields.
              </p>

              <div className="guidance-section">
                <h4>Strongly Recommended:</h4>
                <ul>
                  <li>
                    <strong>Add plenty of inflation-specific Constant Reminders</strong> in the Character Editor that mention or relate to inflation.
                  </li>
                  <li>
                    These reminders help the LLM stay on track with inflation-themed content throughout the conversation.
                  </li>
                </ul>
              </div>

              <div className="guidance-section">
                <h4>Advanced Options:</h4>
                <ul>
                  <li>
                    If you look into the <strong>Flow Engine Scripting</strong>, these issues can be almost completely circumvented.
                  </li>
                  <li>
                    Flows allow you to script complex interactions and guide the narrative precisely.
                  </li>
                </ul>
              </div>

              <div className="guidance-section">
                <h4>LLM Device Access:</h4>
                <ul>
                  <li>
                    If you are using LLM Device Access, add <strong>[pump tags]</strong> into the character's example dialogue where they describe turning on a pump.
                  </li>
                  <li>
                    Example: <code>"[pump on] Time to get bigger! *turns on the pump*"</code>
                  </li>
                  <li>
                    Tags like [pump on], [pump off], [pump cycle], etc. trigger device control but are stripped from the displayed text.
                  </li>
                </ul>
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-primary"
                onClick={() => setShowImportGuidance(false)}
              >
                OK, Got It!
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default CharacterTab;
