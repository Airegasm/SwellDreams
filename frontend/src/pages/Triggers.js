import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { API_BASE } from '../config';
import { apiFetch } from '../utils/api';
import RulesEditor from '../components/rules/RulesEditor';
import './Settings.css';

// Rule Library — shared Story Rules. Cards link them (Story Rules tab → From the library) so one fix
// updates every card that uses them, or copy one in to make it card-specific. Same editor as cards.
function Triggers() {
  const navigate = useNavigate();
  const { characters, settings } = useApp();
  const [animationState, setAnimationState] = useState('entering');
  const isExiting = useRef(false);
  const [rules, setRules] = useState(null);
  const [status, setStatus] = useState('');
  const saveTimer = useRef(null);
  const [items, setItems] = useState([]);
  const [games, setGames] = useState([]);

  useEffect(() => { const t = setTimeout(() => setAnimationState('entered'), 50); return () => clearTimeout(t); }, []);
  useEffect(() => {
    const handleExitModal = (event) => {
      if (isExiting.current) return;
      isExiting.current = true;
      setAnimationState('exiting');
      setTimeout(() => navigate(event.detail?.path || '/'), 500);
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

  useEffect(() => {
    apiFetch(`${API_BASE}/api/rules-library`).then(d => setRules(d?.rules || [])).catch(() => setRules([]));
    apiFetch(`${API_BASE}/api/story-devices`).then(d => setItems(d?.devices || [])).catch(() => {});
    apiFetch(`${API_BASE}/api/minigames`).then(d => setGames(Array.isArray(d) ? d : (d?.games || []))).catch(() => {});
  }, []);

  const save = useCallback((next) => {
    setRules(next);
    setStatus('saving');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      apiFetch(`${API_BASE}/api/rules-library`, { method: 'PUT', body: JSON.stringify({ rules: next }) })
        .then(() => { setStatus('saved'); setTimeout(() => setStatus(''), 1800); })
        .catch(() => setStatus('error'));
    }, 600);
  }, []);

  // People for pickers: the active card's cast (library rules use player / base / "anyone" mostly).
  const card = (characters || []).find(c => c.id === settings?.activeCharacterId);
  const mm = card?.multiChar?.enabled ? (card.multiChar.characters || []) : [];
  const people = [
    { key: 'player', name: 'Player' },
    ...(mm.length > 1 ? mm.filter(m => m?.name).map((m, i) => ({ key: i === 0 ? 'base' : m.id, name: m.name })) : [{ key: 'base', name: 'Character' }]),
  ];

  return (
    <>
      <div className={`modal-sidebar-dimming ${animationState}`}>
        <div className="modal-dim-left" />
        <div className="modal-dim-right" />
      </div>
      <div className={`settings-page page modal-slide-down ${animationState}`}>
        <div className="page-header">
          <h1>Rule Library</h1>
          <span className="section-hint" style={{ marginLeft: 12 }}>
            {status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved ✓' : status === 'error' ? 'Save failed' : 'Shared rules — link them into any card'}
          </span>
          <button className="header-close-btn" onClick={handleClose} title="Back to Chat" style={{ marginLeft: 'auto' }}>&times;</button>
        </div>
        <div className="tab-content" style={{ padding: 12 }}>
          {rules === null
            ? <p className="section-hint">Loading…</p>
            : <RulesEditor rules={rules} onChange={save} people={people} title="Rule Library"
                ctx={{ items, games, devices: [], skins: [] }} />}
        </div>
      </div>
    </>
  );
}

export default Triggers;
