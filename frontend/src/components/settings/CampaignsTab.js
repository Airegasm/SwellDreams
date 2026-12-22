import React, { useState } from 'react';
import ZonesTab from '../campaigns/ZonesTab';
import WorldTab from '../campaigns/WorldTab';
import '../campaigns/Zones.css';

// Campaigns: Zones (MUD-style places to play) and World (global slots + items they draw from).
const TABS = [['zones', 'Zones'], ['world', 'World']];

function CampaignsTab() {
  const [tab, setTab] = useState(() => (localStorage.getItem('campaignsSubTab') === 'world' ? 'world' : 'zones'));
  const pick = (t) => { setTab(t); localStorage.setItem('campaignsSubTab', t); };
  return (
    <div>
      <div className="zn-tabs">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" className={`zn-tab ${tab === id ? 'active' : ''}`} onClick={() => pick(id)}>{label}</button>
        ))}
      </div>
      {tab === 'world' ? <WorldTab /> : <ZonesTab />}
    </div>
  );
}

export default CampaignsTab;
