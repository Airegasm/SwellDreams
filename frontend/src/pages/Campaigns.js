import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import ZonesTab from '../components/campaigns/ZonesTab';
import WorldTab from '../components/campaigns/WorldTab';
import '../components/campaigns/Zones.css';
import './Settings.css';

// Campaigns: Zones (MUD-style places to play) and World (global slots + items they draw from).
const TABS = [
  { id: 'zones', label: 'Zones' },
  { id: 'world', label: 'World' },
];

function Campaigns() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const activeTab = tab === 'world' ? 'world' : 'zones';
  const [animationState, setAnimationState] = useState('entering');
  const isExiting = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setAnimationState('entered'), 50);
    return () => clearTimeout(timer);
  }, []);

  const exitTo = React.useCallback((path) => {
    if (isExiting.current) return;
    isExiting.current = true;
    setAnimationState('exiting');
    setTimeout(() => navigate(path), 500);
  }, [navigate]);

  // Listen for exit-modal event from HamburgerMenu
  useEffect(() => {
    const onExit = (event) => exitTo(event.detail?.path || '/');
    window.addEventListener('exit-modal', onExit);
    return () => window.removeEventListener('exit-modal', onExit);
  }, [exitTo]);

  return (
    <>
      <div className={`modal-sidebar-dimming ${animationState}`}>
        <div className="modal-dim-left" />
        <div className="modal-dim-right" />
      </div>
      <div className={`settings-page page modal-slide-down ${animationState}`}>
        <div className="page-header">
          <h1>Campaigns - Stories That Remember</h1>
          <button className="header-close-btn" onClick={() => exitTo('/')} title="Back to Chat">
            &times;
          </button>
        </div>
        <div className="tabs">
          {TABS.map((t) => (
            <button key={t.id} className={`tab ${activeTab === t.id ? 'active' : ''}`} onClick={() => navigate(`/campaigns/${t.id}`)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="tab-content">
          {activeTab === 'world' ? <WorldTab /> : <ZonesTab />}
        </div>
      </div>
    </>
  );
}

export default Campaigns;
