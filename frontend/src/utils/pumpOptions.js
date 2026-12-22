import React from 'react';

// Pump devices, fluids and outfit presets shared by the scene editors, the chat's Pump setup and
// Story Rules steps. (Mirrors backend PUMP_DEVICES / PUMP_FLUIDS.)
export const OUTFIT_PRESETS = ['nude', 'underwear only', 'a towel', 'a hospital gown', 'a swimsuit'];
export const OutfitDatalist = () => (
  <datalist id="outfit-presets">{OUTFIT_PRESETS.map(o => <option key={o} value={o} />)}</datalist>
);

export const PUMP_DEVICE_OPTIONS = [
  { value: 'electric_fixed', label: 'Electric air pump — on/off', desc: 'Air. One switch, one constant rate.' },
  { value: 'electric', label: 'Electric air pump — speed dial', desc: 'Air. On/off switch plus a speed dial.' },
  { value: 'bulb', label: 'Hand bulb (air, 40cc/squeeze)', desc: 'Air. A rubber squeeze bulb — each squeeze is a small puff.' },
  { value: 'bike', label: 'Bike / floor pump (air, 200cc/stroke)', desc: 'Air. A T-handle floor pump — each stroke is a big gust.' },
  { value: 'helium_tank', label: 'Helium tank (gas, valve)', desc: 'Gas. A pressurised cylinder with a regulator valve; floaty, tight.' },
  { value: 'enema_bag', label: 'Enema bag (liquid, gravity)', desc: 'Liquid. A hanging bag with a roller clamp; pick the fluid.' },
  { value: 'fluid_pump', label: 'Electric fluid pump (liquid)', desc: 'Liquid. A motorised pump with START/STOP and speed; pick the fluid.' },
  { value: 'shower_hose', label: 'Shower hose (warm water, tap)', desc: 'Liquid. A shower hose on the tap; warm running water.' },
];
// Fluid for liquid pumps (enema bag / fluid pump). Mirrors backend PUMP_FLUIDS.
export const FLUID_PUMP_DEVICES = ['enema_bag', 'fluid_pump'];

// The World's pump items are the ONE device list (Campaigns → World). The arrays above are only
// the fallback until it loads; they're refilled in place, so every picker that maps over them
// (Scene tab, Story Rules, pump setup) shows the World list on its next render.
export async function refreshPumpDevices() {
  try {
    const { apiFetch } = await import('./api');
    const { API_BASE } = await import('../config');
    const w = await apiFetch(`${API_BASE}/api/world`);
    const pumps = (w?.items || []).filter(i => i.pump);
    if (!pumps.length) return;
    const opts = pumps.map(i => ({
      value: i.id,
      label: i.pumpKind === 'manual' ? `${i.name} (${i.ccPerUse}cc each)` : i.name,
      desc: i.description || '',
    }));
    PUMP_DEVICE_OPTIONS.splice(0, PUMP_DEVICE_OPTIONS.length, ...opts);
    FLUID_PUMP_DEVICES.splice(0, FLUID_PUMP_DEVICES.length, ...pumps.filter(i => i.medium === 'liquid').map(i => i.id));
  } catch (e) { /* keep the built-in list */ }
}
if (typeof window !== 'undefined') setTimeout(refreshPumpDevices, 0);
export const PUMP_FLUID_OPTIONS = [
  { value: 'water', label: 'Water' },
  { value: 'saline', label: 'Saline' },
  { value: 'glycerin', label: 'Glycerin' },
  { value: 'chili_oil', label: 'Chili oil' },
  { value: 'milk', label: 'Milk' },
  { value: 'carbonated', label: 'Carbonated water' },
];
