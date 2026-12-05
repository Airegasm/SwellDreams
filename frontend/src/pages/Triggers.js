import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import TreeEditor from '../components/common/TreeEditor';
import './Settings.css';

// "On this card" — every script on the active card in one place (read-only map; edit in the card editor).
function CardScriptsOverview({ card }) {
  if (!card) return <p className="section-hint" style={{ padding: 12 }}>No active character.</p>;
  const story = card.stories?.find(s => s.id === card.activeStoryId) || card.stories?.[0] || {};
  const count = (ref) => (ref?.inline?.nodes?.length || (ref?.treeId ? 1 : 0));
  const rows = [];
  for (const b of (card.buttons || [])) {
    const steps = (b.actions || []).reduce((n, a) => n + (a.type === 'run_tree' ? count(a.config?.treeRef || (a.config?.treeId ? { treeId: a.config.treeId } : null)) : 1), 0);
    rows.push({ where: 'Custom Buttons', name: b.name || `#${b.buttonId}`, detail: `${steps} step${steps === 1 ? '' : 's'}` });
  }
  for (const e of (story.events || [])) {
    const parts = [e.steer?.text ? 'steer' : '', (e.direction?.options || []).length && e.direction?.pick !== 'off' ? `direction (${e.direction.pick})` : '', count(e.actions) ? `${count(e.actions)} steps` : ''].filter(Boolean);
    rows.push({ where: 'Beats & Events → Events', name: e.name, detail: parts.join(' · ') || 'empty' });
  }
  for (const bs of (story.beatSets || [])) {
    rows.push({ where: 'Beats & Events → Beats', name: bs.name + (bs.id === story.defaultBeatSetId ? ' (default)' : ''), detail: `${(bs.beats || []).length} beats` });
  }
  for (const p of (story.checkpointProfiles || [])) {
    const tr = p.treeRefs || {};
    if (count(tr.sessionStart)) rows.push({ where: `Checkpoints → ${p.name}`, name: 'Session Start', detail: `${count(tr.sessionStart)} steps` });
    if (count(tr.intro) && tr.introEnabled !== false) rows.push({ where: `Checkpoints → ${p.name}`, name: 'Intro', detail: `${count(tr.intro)} steps` });
    if ((tr.events || []).length) rows.push({ where: `Checkpoints → ${p.name}`, name: 'Event Triggers', detail: `${tr.events.length} bindings` });
    for (const rs of (p.rangeSets || [])) {
      const scripts = Object.values(rs.treeRefs?.ranges || {}).filter(r => count(r)).length;
      const blocks = Object.values(rs.checkpointTriggers || {}).reduce((n, v) => n + (Array.isArray(v) ? v.length : ((v?.sequential || []).length + (v?.random || []).length)), 0);
      if (scripts || blocks) rows.push({ where: `Checkpoints → ${p.name} → ${rs.name}`, name: 'Range scripts / triggers', detail: `${scripts} scripts · ${blocks} trigger blocks` });
    }
  }
  return (
    <div style={{ padding: 12 }}>
      <p className="section-hint" style={{ marginTop: 0 }}>Everything that runs on <strong>{card.name}</strong> (active story). Edit them in the character editor, in the tab shown.</p>
      {!rows.length && <p className="section-hint">No scripts on this card yet.</p>}
      {rows.map((r, i) => (
        <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.06)', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, minWidth: 160 }}>{r.name}</span>
          <span className="section-hint" style={{ flex: 1 }}>{r.where}</span>
          <span style={{ fontSize: '0.8rem', opacity: 0.8 }}>{r.detail}</span>
        </div>
      ))}
    </div>
  );
}

function Triggers() {
  const navigate = useNavigate();
  const { api, characters, settings } = useApp();
  const [animationState, setAnimationState] = useState('entering');
  const isExiting = useRef(false);

  // --- Trigger Library (global nested-block trees) ---
  const [mode, setMode] = useState('library'); // 'library' (Common Triggers) | 'card' (overview)
  const [trees, setTrees] = useState([]);
  const [selectedTreeId, setSelectedTreeId] = useState(null);
  const [treeFilter, setTreeFilter] = useState('');
  const [treeSaveStatus, setTreeSaveStatus] = useState(''); // '' | 'saving' | 'saved'
  const treeSaveTimers = useRef(new Map());
  const selectedTree = trees.find(t => t.id === selectedTreeId) || null;

  // Entrance animation
  useEffect(() => {
    const timer = setTimeout(() => setAnimationState('entered'), 50);
    return () => clearTimeout(timer);
  }, []);

  // Exit-modal event (from HamburgerMenu)
  useEffect(() => {
    const handleExitModal = (event) => {
      if (isExiting.current) return;
      isExiting.current = true;
      const targetPath = event.detail?.path || '/';
      setAnimationState('exiting');
      setTimeout(() => navigate(targetPath), 500);
    };
    window.addEventListener('exit-modal', handleExitModal);
    return () => window.removeEventListener('exit-modal', handleExitModal);
  }, [navigate]);

  const handleClose = () => {
    if (isExiting.current) return;
    isExiting.current = true;
    setAnimationState('exiting');
    setTimeout(() => navigate('/'), 500);
  };

  // --- Library handlers ---
  const loadTrees = useCallback(async (selectAfter) => {
    try {
      const data = await api.getTriggerTrees();
      const arr = data?.trees || [];
      setTrees(arr);
      if (selectAfter) setSelectedTreeId(selectAfter);
      else setSelectedTreeId(prev => (prev && arr.some(t => t.id === prev) ? prev : (arr[0]?.id || null)));
    } catch (err) { console.error('Failed to load trigger trees', err); setTrees([]); }
  }, [api]);

  useEffect(() => { loadTrees(); }, [loadTrees]);

  const persistTree = useCallback((id, patch) => {
    const existing = treeSaveTimers.current.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      treeSaveTimers.current.delete(id);
      api.updateTriggerTree(id, patch).catch(err => console.error('Failed to save tree', err));
    }, 600);
    treeSaveTimers.current.set(id, timer);
  }, [api]);

  const mutateTree = (id, updater) => {
    let updated = null;
    setTrees(prev => prev.map(t => { if (t.id !== id) return t; updated = updater(t); return updated; }));
    if (updated && !updated.builtIn) persistTree(id, { name: updated.name, nodes: updated.nodes, tag: updated.tag, source: updated.source });
  };

  const handleNewTree = async () => {
    try { const created = await api.createTriggerTree('New Trigger Tree', [], '', ''); await loadTrees(created?.id); }
    catch (err) { console.error('Failed to create tree', err); }
  };

  // Explicit Save: flushes the debounced auto-save NOW and reports the result (the debounce is
  // silent, so authors had no confirmation). Built-in trees can't be modified (backend rejects) —
  // for them this saves an editable COPY instead, carrying any local edits made in the editor.
  const handleSaveTree = async () => {
    if (!selectedTree) return;
    try {
      setTreeSaveStatus('saving');
      if (selectedTree.builtIn) {
        const created = await api.createTriggerTree(`${selectedTree.name} (copy)`, selectedTree.nodes || [], selectedTree.tag || '', selectedTree.source || '');
        await loadTrees(created?.id);
      } else {
        const pending = treeSaveTimers.current.get(selectedTree.id);
        if (pending) { clearTimeout(pending); treeSaveTimers.current.delete(selectedTree.id); }
        await api.updateTriggerTree(selectedTree.id, { name: selectedTree.name, nodes: selectedTree.nodes, tag: selectedTree.tag, source: selectedTree.source });
      }
      setTreeSaveStatus('saved');
      setTimeout(() => setTreeSaveStatus(''), 2500);
    } catch (err) {
      console.error('Save failed', err);
      setTreeSaveStatus('');
      window.alert('Save failed: ' + (err.message || err));
    }
  };
  const handleDeleteTree = async (id, e) => {
    if (e) e.stopPropagation();
    if (!window.confirm('Delete this library tree?')) return;
    try { await api.deleteTriggerTree(id); if (selectedTreeId === id) setSelectedTreeId(null); await loadTrees(); }
    catch (err) { console.error('Failed to delete tree', err); }
  };

  const handleExportTree = async (id) => {
    try {
      const env = await api.exportTriggerTree(id);
      const blob = new Blob([JSON.stringify(env, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(trees.find(t => t.id === id)?.name || 'tree').replace(/[^a-z0-9]+/gi, '_')}.tree.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) { console.error('Export failed', err); }
  };
  const handleImportTree = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const env = JSON.parse(await file.text());
      const res = await api.importTriggerTree(env);
      await loadTrees(res?.rootId || undefined);
      if (res?.missingBuiltIns?.length) window.alert(`Imported (${res.added} new, ${res.reused} reused). Missing built-in trees: ${res.missingBuiltIns.join(', ')}`);
    } catch (err) { console.error('Import failed', err); window.alert('Import failed: ' + (err.message || err)); }
    e.target.value = '';
  };

  const filteredTrees = trees.filter(t => {
    if (!treeFilter.trim()) return true;
    const q = treeFilter.toLowerCase();
    return [t.name, t.tag, t.source].some(v => (v || '').toLowerCase().includes(q));
  });

  return (
    <>
      <div className={`modal-sidebar-dimming ${animationState}`}>
        <div className="modal-dim-left" />
        <div className="modal-dim-right" />
      </div>
      <div className={`settings-page page modal-slide-down ${animationState}`}>
        <div className="page-header">
          <h1>Triggers</h1>
          <div style={{ display: 'flex', gap: 4, marginLeft: 16 }}>
            <button type="button" className={`btn btn-sm ${mode === 'library' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('library')} title="Shared scripts — insert a copy anywhere (+ More → Common Triggers) or link one (Fire Tree)">⭐ Common Triggers</button>
            <button type="button" className={`btn btn-sm ${mode === 'card' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('card')} title="Everything that runs on the active card, in one list">On this card</button>
          </div>
          <button className="header-close-btn" onClick={handleClose} title="Back to Chat" style={{ marginLeft: 'auto' }}>
            &times;
          </button>
        </div>
        <div className="tab-content">
          {mode === 'card' && <CardScriptsOverview card={(characters || []).find(c => c.id === settings?.activeCharacterId)} />}
          {mode === 'library' && (
            <div className="triggers-layout">
              <div className="triggers-list-col">
                <button type="button" className="btn btn-primary" onClick={handleNewTree} style={{ width: '100%' }}>+ New Common Trigger</button>
                <label className="btn btn-sm btn-secondary" style={{ width: '100%', textAlign: 'center', cursor: 'pointer', marginTop: 4 }}>
                  Import Tree…
                  <input type="file" accept="application/json,.json" onChange={handleImportTree} style={{ display: 'none' }} />
                </label>
                <input type="text" value={treeFilter} onChange={(e) => setTreeFilter(e.target.value)} placeholder="Search Common Triggers…" style={{ width: '100%', margin: '6px 0', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border-color, #3d4147)', background: 'var(--bg-input, #1c1f24)', color: 'var(--text-primary, #e8e8e8)' }} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {filteredTrees.length === 0 && <div style={{ opacity: 0.6, fontSize: '0.85rem', padding: '8px' }}>No library trees{treeFilter ? ' match' : ' yet'}.</div>}
                  {filteredTrees.map(t => (
                    <div key={t.id} onClick={() => setSelectedTreeId(t.id)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', padding: '8px 10px', borderRadius: '6px', cursor: 'pointer', background: t.id === selectedTreeId ? 'rgba(100,149,237,0.2)' : 'var(--bg-tertiary, #2a2d31)', border: '1px solid var(--border-color, #3a3d45)' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.85rem' }}>{t.name || 'Untitled'}{t.builtIn ? ' 🔒' : ''}{t.tag ? ` · ${t.tag}` : ''}</span>
                      {!t.builtIn && <button type="button" className="btn-remove" title="Delete tree" onClick={(e) => handleDeleteTree(t.id, e)}>−</button>}
                    </div>
                  ))}
                </div>
              </div>
              <div className="triggers-editor-col">
                {!selectedTree && <div style={{ opacity: 0.6, padding: '20px', fontSize: '0.9rem' }}>Pick a Common Trigger to edit, or make a new one. Use them anywhere: + More → “Insert a copy from Common Triggers” in any script, or ⭐ on a step to save it here. To share one live version instead of a copy, use a Fire Tree step or a script's ⋯ Library menu.</div>}
                {selectedTree && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {selectedTree.builtIn && <div style={{ fontSize: '0.8rem', opacity: 0.7 }}>🔒 Built-in tree — read-only. Edits here are NOT saved; use <strong>Save as Copy</strong> to fork an editable version.</div>}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, alignItems: 'center' }}>
                      {treeSaveStatus === 'saved' && <span style={{ fontSize: '0.8rem', color: 'var(--success-color, #4caf50)' }}>Saved ✓</span>}
                      {treeSaveStatus === 'saving' && <span style={{ fontSize: '0.8rem', opacity: 0.7 }}>Saving…</span>}
                      <button type="button" className="btn btn-sm btn-primary" onClick={handleSaveTree} disabled={treeSaveStatus === 'saving'}
                        title={selectedTree.builtIn ? 'Built-ins are read-only — saves an editable copy (with your current edits)' : 'Save this tree now (edits also auto-save after a moment)'}>
                        {selectedTree.builtIn ? 'Save as Copy' : 'Save'}
                      </button>
                      <button type="button" className="btn btn-sm btn-secondary" onClick={() => handleExportTree(selectedTree.id)} title="Export this tree + its fire_tree closure">Export…</button>
                    </div>
                    <div className="form-group" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <input type="text" value={selectedTree.name || ''} disabled={selectedTree.builtIn} onChange={(e) => mutateTree(selectedTree.id, t => ({ ...t, name: e.target.value }))} placeholder="tree name" style={{ flex: 2, minWidth: 160 }} />
                      <input type="text" value={selectedTree.tag || ''} disabled={selectedTree.builtIn} onChange={(e) => mutateTree(selectedTree.id, t => ({ ...t, tag: e.target.value }))} placeholder="tag / folder" style={{ flex: 1, minWidth: 100 }} />
                      <input type="text" value={selectedTree.source || ''} disabled={selectedTree.builtIn} onChange={(e) => mutateTree(selectedTree.id, t => ({ ...t, source: e.target.value }))} placeholder="source (e.g. from card: X)" style={{ flex: 1, minWidth: 120 }} />
                    </div>
                    {/* Agnostic editor: NO card-specific rowProps (no profiles/members) — enforces portability. */}
                    <TreeEditor defaultOnce value={selectedTree.nodes || []} onChange={(nodes) => mutateTree(selectedTree.id, t => ({ ...t, nodes }))} />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default Triggers;
