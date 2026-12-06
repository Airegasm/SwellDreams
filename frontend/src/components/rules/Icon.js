import React from 'react';

// One consistent stroke icon set (24×24, 2px strokes, round joins) for the Rules editor.
const P = {
  target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="0.8" fill="currentColor" /></>,
  range: <><path d="M4 12h16" /><path d="M7 8v8" /><path d="M17 8v8" /></>,
  play: <path d="M8 5.5v13l10-6.5z" />,
  chat: <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />,
  dice: <><rect x="4.5" y="4.5" width="15" height="15" rx="3" /><circle cx="9" cy="9" r="1" fill="currentColor" /><circle cx="15" cy="15" r="1" fill="currentColor" /><circle cx="15" cy="9" r="1" fill="currentColor" /><circle cx="9" cy="15" r="1" fill="currentColor" /></>,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  tap: <><rect x="5" y="7" width="14" height="10" rx="3" /><path d="M9 12h6" /></>,
  bolt: <path d="M13 3 5 14h6l-1 7 8-11h-6z" />,
  check: <><circle cx="12" cy="12" r="8" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>,
  item: <><path d="M12 3 4 7v10l8 4 8-4V7z" /><path d="M4 7l8 4 8-4" /><path d="M12 11v10" /></>,
  compass: <><circle cx="12" cy="12" r="8" /><path d="m15 9-2 5-4 1 2-5z" /></>,
  question: <><circle cx="12" cy="12" r="8" /><path d="M9.8 9.5a2.3 2.3 0 0 1 4.4.8c0 1.6-2.2 2-2.2 3.4" /><circle cx="12" cy="16.6" r="0.7" fill="currentColor" /></>,
  pause: <><circle cx="12" cy="12" r="8" /><path d="M10 9v6" /><path d="M14 9v6" /></>,
  pump: <><path d="M9 4h6" /><path d="M12 4v5" /><rect x="7" y="9" width="10" height="11" rx="2" /><path d="M17 13h2a1 1 0 0 1 1 1v3" /></>,
  gauge: <><path d="M4.5 16a8 8 0 1 1 15 0" /><path d="m12 13 3.5-4" /><circle cx="12" cy="13" r="1" fill="currentColor" /></>,
  scene: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c1-4 4-6 7-6s6 2 7 6" /></>,
  person: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c1-4 4-6 7-6s6 2 7 6" /><path d="M18 4l1.5 1.5L22 3" /></>,
  plug: <><path d="M9 3v5" /><path d="M15 3v5" /><path d="M6 8h12v3a6 6 0 0 1-12 0z" /><path d="M12 17v4" /></>,
  image: <><rect x="4" y="5" width="16" height="14" rx="2" /><circle cx="9" cy="10" r="1.5" /><path d="m5 17 5-5 4 4 2-2 3 3" /></>,
  variable: <><path d="M8 5c-2 0-3 1-3 3v2l-1.5 2L5 14v2c0 2 1 3 3 3" /><path d="M16 5c2 0 3 1 3 3v2l1.5 2-1.5 2v2c0 2-1 3-3 3" /><path d="m10 10 4 4" /><path d="m14 10-4 4" /></>,
  toggle: <><rect x="3" y="7" width="18" height="10" rx="5" /><circle cx="16" cy="12" r="3" fill="currentColor" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" /></>,
  branch: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="9" r="2" /><path d="M6 7v10" /><path d="M6 13c0-3 3-4 10-4" /></>,
  repeat: <><path d="M17 3l3 3-3 3" /><path d="M4 11V9a3 3 0 0 1 3-3h13" /><path d="M7 21l-3-3 3-3" /><path d="M20 13v2a3 3 0 0 1-3 3H4" /></>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  trash: <><path d="M4 7h16" /><path d="M10 11v6" /><path d="M14 11v6" /><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" /><path d="M9 7V4h6v3" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></>,
  up: <path d="m6 15 6-6 6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  back: <path d="m15 6-6 6 6 6" />,
  close: <><path d="M6 6l12 12" /><path d="M18 6 6 18" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></>,
  more: <><circle cx="5" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="19" cy="12" r="1.2" fill="currentColor" /></>,
  dot: <circle cx="12" cy="12" r="3" fill="currentColor" />,
  timeline: <><path d="M3 12h18" /><circle cx="7" cy="12" r="2" /><circle cx="15" cy="12" r="2" /></>,
  library: <><path d="M5 4h4v16H5z" /><path d="M10 4h4v16h-4z" /><path d="m15.5 5 3.8 1-3.8 14.5-3.8-1" /></>,
};

export default function Icon({ name, size = 18, className = '', title }) {
  return (
    <svg className={`ri ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      {P[name] || P.dot}
    </svg>
  );
}
