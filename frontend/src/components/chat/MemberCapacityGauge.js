import React, { useState, useRef, useEffect } from 'react';

// Character/member capacity gauge — a small bar + %. With onChangeCapacity it's tappable and opens a
// vertical slider to set that character's capacity (used by the auto-pump rows — mobile header and
// desktop top strip). Without it, it's display-only (the portrait overlay chips).
function MemberCapacityGauge({ name, capacity, onChangeCapacity, popupClassName = 'member-cap-slider-popup', className = '', volumeText = null }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(0);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const adjustable = typeof onChangeCapacity === 'function';

  const toggleOpen = (e) => {
    if (!adjustable) return; // display-only: let the click fall through to the parent (e.g. mute chip)
    e.stopPropagation();
    if (!open) setValue(Math.round(capacity || 0));
    setOpen(!open);
  };

  const makeUpdater = (track, getClientY) => (ev) => {
    const rect = track.getBoundingClientRect();
    const pct = Math.round(Math.max(0, Math.min(100, ((rect.bottom - getClientY(ev)) / rect.height) * 100)));
    setValue(pct);
    onChangeCapacity(pct);
  };

  return (
    <span
      ref={ref}
      className={`multichar-member-gauge ${adjustable ? 'adjustable' : ''} ${className}`.trim()}
      title={adjustable ? `${name}'s capacity: ${Math.round(capacity || 0)}% — tap to adjust` : `${name}'s capacity: ${Math.round(capacity || 0)}%`}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 2, cursor: adjustable ? 'pointer' : 'inherit' }}
      {...(adjustable ? {
        role: 'button', tabIndex: 0,
        onClick: toggleOpen,
        onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleOpen(e); } },
      } : {})}
    >
      <span style={{ position: 'relative', display: 'inline-block', width: 28, height: 5, borderRadius: 3, background: 'rgba(255,255,255,0.25)', overflow: 'hidden' }}>
        <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${Math.min(capacity || 0, 100)}%`, background: '#e05a7a' }} />
      </span>
      <span style={{ fontSize: 10 }}>{Math.round(capacity || 0)}%</span>
      {volumeText && <span className="gauge-volume-text" style={{ fontSize: 9, opacity: 0.8 }}>{volumeText}</span>}
      {adjustable && open && (
        <span className={`char-cap-slider-popup ${popupClassName}`} onClick={(e) => e.stopPropagation()}>
          <span className="capacity-slider-label">{value}%</span>
          <div
            className="capacity-slider-track char-cap-track"
            onMouseDown={(e) => {
              e.stopPropagation();
              const update = makeUpdater(e.currentTarget, (ev) => ev.clientY);
              update(e);
              const onMove = (ev) => update(ev);
              const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
              };
              document.addEventListener('mousemove', onMove);
              document.addEventListener('mouseup', onUp);
            }}
            onTouchStart={(e) => {
              e.stopPropagation();
              const update = makeUpdater(e.currentTarget, (ev) => ev.touches[0].clientY);
              update(e);
              const onMove = (ev) => { ev.preventDefault(); update(ev); };
              const onEnd = () => {
                document.removeEventListener('touchmove', onMove);
                document.removeEventListener('touchend', onEnd);
              };
              document.addEventListener('touchmove', onMove, { passive: false });
              document.addEventListener('touchend', onEnd);
            }}
          >
            <div className="capacity-slider-fill" style={{ height: `${value}%` }} />
            <div className="capacity-slider-thumb" style={{ bottom: `${value}%` }} />
          </div>
          <span className="capacity-slider-min">0</span>
        </span>
      )}
    </span>
  );
}

export default MemberCapacityGauge;
