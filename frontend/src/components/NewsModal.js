import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';

// Shown once per browser after an update. Change NEWS_ID for the next announcement.
const NEWS_ID = '2026-12-local-ai';
const KEY = 'swelldreams_news_seen';

function NewsModal() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(KEY) !== NEWS_ID; } catch (e) { return false; } });
  if (!open) return null;
  const close = (to) => { try { localStorage.setItem(KEY, NEWS_ID); } catch (e) { /* private mode */ } setOpen(false); if (to) navigate(to, { state: { localAi: true } }); };
  return (
    <div className="modal-overlay" onClick={() => close()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="news-title" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header"><h3 id="news-title">SwellDreams can now run its own AI</h3><button type="button" className="modal-close" aria-label="Close" onClick={() => close()}>×</button></div>
        <div className="modal-body">
          <p>You no longer need a separate AI server or an online service. SwellDreams can download a model and run it on this computer, and your chats stay here.</p>
          <p>It's optional. A graphics card with at least 12 GB is best, and the models are 11 to 35 GB. SwellDreams shows which ones suit your computer before you download anything.</p>
          <p><strong>Also new:</strong></p>
          <ul style={{ paddingLeft: 20 }}>
            <li>Six built-in campaigns to play through</li>
            <li>Twelve new characters, including three groups, and six new personas</li>
            <li>Built-in characters can be edited, and restored whenever you like</li>
          </ul>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={() => close()}>Not now</button>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => close('/settings/model')}>Set up the AI</button>
        </div>
      </div>
    </div>
  );
}
export default NewsModal;
