import React from 'react';
import TriggerRow from './TriggerRow';
import './CheckpointInjections.css';

const newId = (p) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// Ordered list of trigger blocks for buttons / the Fire-Trigger-Set flow node.
// Sequential block fires all its triggers in order; random fires one at random.
// Each entry is an inline trigger object { id, type, ... } authored right here with TriggerRow.
// rowProps forwards TriggerRow context (isPumpable, members, profiles, ...); callers without
// a bound character get the Trigger-Sets-editor convention: all options available.
function TriggerBlockComposer({ value, onChange, rowProps = {} }) {
  const blocks = Array.isArray(value) ? value : [];
  const rp = { isPumpable: true, reminders: [], globalReminders: [], ...rowProps };
  const updBlock = (i, patch) => onChange(blocks.map((b, idx) => (idx === i ? { ...b, ...patch } : b)));
  const addBlock = () => onChange([...blocks, { id: newId('blk'), type: 'sequential', triggers: [] }]);
  const rmBlock = (i) => onChange(blocks.filter((_, idx) => idx !== i));
  const addInline = (i) => updBlock(i, { triggers: [...(blocks[i].triggers || []), { id: newId('trg'), type: 'system_message' }] });
  const setTrig = (i, ri, next) => updBlock(i, { triggers: (blocks[i].triggers || []).map((r, idx) => (idx === ri ? next : r)) });
  const rmRef = (i, ri) => updBlock(i, { triggers: (blocks[i].triggers || []).filter((_, idx) => idx !== ri) });

  return (
    <div className="trigger-block-composer">
      {blocks.map((b, i) => (
        <div className="rte-block" key={b.id || i}>
          <div className="rte-block-head">
            <select value={b.type || 'sequential'} onChange={(e) => updBlock(i, { type: e.target.value })}>
              <option value="sequential">Sequential (all)</option>
              <option value="random">Random (one)</option>
            </select>
            <button type="button" className="ci-del" onClick={() => rmBlock(i)} title="Remove block">×</button>
          </div>
          {(b.triggers || []).map((r, ri) => {
            // Inline trigger — full TriggerRow editor (has its own remove button).
            if (r && r.type && !r.setId) {
              return (
                <div key={r.id || ri} style={{ marginBottom: 4 }}>
                  <TriggerRow trigger={r} onChange={(t) => setTrig(i, ri, t)} onRemove={() => rmRef(i, ri)} {...rp} />
                </div>
              );
            }
            return null; // leftover Trigger Set reference (sets are retired)
          })}
          <div style={{ display: 'flex', gap: 4 }}>
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => addInline(i)} title="Author a trigger right here">+ New Trigger</button>
          </div>
        </div>
      ))}
      <button type="button" className="ci-add" onClick={addBlock}>+ Block</button>
    </div>
  );
}

export default TriggerBlockComposer;
