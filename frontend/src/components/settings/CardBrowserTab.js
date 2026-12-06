import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { useError } from '../../context/ErrorContext';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import './CardBrowserTab.css';

// Browse — search public character-card sites and import a card straight into the library. The
// backend does the searching and downloading (services/card-browser.js); an imported card goes
// through the same V2/V3 importer as a file you pick by hand.
const fmt = (n) => (typeof n === 'number' ? (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n)) : n ? String(n) : '');

function CardBrowserTab() {
  const { api, setCharacters } = useApp();
  const { showSuccess, showError } = useError();
  const [sources, setSources] = useState([]);
  const [source, setSource] = useState('chub');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('');
  const [nsfw, setNsfw] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null); // { items, hasMore, total }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState({}); // key → 'busy' | 'done'
  const reqRef = useRef(0);

  useEffect(() => {
    apiFetch(`${API_BASE}/api/card-browser/sources`).then(d => setSources(d?.sources || [])).catch(() => setSources([]));
  }, []);
  const src = sources.find(s => s.id === source);

  const run = useCallback(async (opts = {}) => {
    const o = { source, q, sort, nsfw, page: 1, ...opts };
    const mine = ++reqRef.current;
    setLoading(true); setError('');
    try {
      const p = new URLSearchParams({ source: o.source, q: o.q, sort: o.sort, nsfw: String(o.nsfw), page: String(o.page) });
      const d = await apiFetch(`${API_BASE}/api/card-browser/search?${p}`, { timeout: 45000 });
      if (mine !== reqRef.current) return; // a newer search replaced this one
      setResult(d); setPage(o.page);
    } catch (e) {
      if (mine !== reqRef.current) return;
      setResult(null); setError(e?.message || 'Search failed');
    } finally { if (mine === reqRef.current) setLoading(false); }
  }, [source, q, sort, nsfw]);

  // First load and whenever the site / sort / filter changes: show that site's top cards.
  useEffect(() => { if (sources.length) run({ page: 1 }); }, [sources.length, source, sort, nsfw]);

  const doImport = async (item) => {
    const key = `${item.source}:${item.id}`;
    setImporting(m => ({ ...m, [key]: 'busy' }));
    try {
      const d = await apiFetch(`${API_BASE}/api/card-browser/import`, { method: 'POST', body: JSON.stringify({ source: item.source, id: item.id, avatar: item.avatar }), timeout: 180000 });
      setImporting(m => ({ ...m, [key]: 'done' }));
      showSuccess?.(d?.message || `Imported "${d?.character?.name || item.name}"`);
      api.getCharacters().then(chars => { if (chars) setCharacters(chars); }).catch(() => {});
    } catch (e) {
      setImporting(m => { const n = { ...m }; delete n[key]; return n; });
      showError?.(e?.message || `Could not import "${item.name}"`);
    }
  };

  return (
    <div className="cb">
      <div className="cb-sources">
        {sources.map(s => (
          <button key={s.id} type="button" className={`btn btn-sm ${s.id === source ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => { setSource(s.id); setSort(''); setResult(null); }}>{s.label}</button>
        ))}
      </div>
      <form className="cb-bar" onSubmit={(e) => { e.preventDefault(); run({ page: 1 }); }}>
        <input type="text" value={q} placeholder={`Search ${src?.label || 'cards'}…`} onChange={(e) => setQ(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value)} title="Sort">
          {(src?.sorts || []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <label className="cb-check"><input type="checkbox" checked={nsfw} onChange={(e) => setNsfw(e.target.checked)} /> Include NSFW</label>
        <button type="submit" className="btn btn-primary btn-sm" disabled={loading}>{loading ? 'Searching…' : 'Search'}</button>
      </form>
      <p className="section-hint cb-hint">
        Cards come from {src ? <a href={src.site} target="_blank" rel="noopener noreferrer">{src.label}</a> : 'the selected site'} and import through the normal V2/V3 card import. They were written for other apps, so check a card over before playing.
      </p>

      {error && <div className="cb-error">Couldn't search {src?.label || 'that site'}: {error}</div>}
      {!error && result && !result.items.length && !loading && <div className="cb-empty">No cards found.</div>}

      <div className="cb-grid">
        {(result?.items || []).map(item => {
          const key = `${item.source}:${item.id}`;
          const st = importing[key];
          const stats = [
            item.stats?.downloads ? `⬇ ${fmt(item.stats.downloads)}` : '', item.stats?.stars ? `★ ${fmt(item.stats.stars)}` : '',
            item.stats?.likes ? `♥ ${fmt(item.stats.likes)}` : '', item.stats?.chats ? `💬 ${fmt(item.stats.chats)}` : '',
            item.stats?.tokens ? `${fmt(item.stats.tokens)} tokens` : '',
          ].filter(Boolean).join(' · ');
          return (
            <div key={key} className="cb-card">
              <div className="cb-img">
                {item.avatar ? <img src={item.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
              </div>
              <div className="cb-body">
                <div className="cb-name" title={item.name}>{item.name}</div>
                {item.creator && <div className="cb-by">by {item.creator}</div>}
                {item.tagline && <div className="cb-tagline">{item.tagline}</div>}
                {item.tags?.length > 0 && <div className="cb-tags">{item.tags.slice(0, 6).map(t => <span key={t}>{t}</span>)}</div>}
                {stats && <div className="cb-stats">{stats}</div>}
                <div className="cb-actions">
                  <button type="button" className="btn btn-primary btn-sm" disabled={!!st} onClick={() => doImport(item)}>
                    {st === 'busy' ? 'Importing…' : st === 'done' ? '✓ Imported' : 'Import'}
                  </button>
                  <a className="btn btn-secondary btn-sm" href={item.pageUrl} target="_blank" rel="noopener noreferrer">View page</a>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {result && (page > 1 || result.hasMore) && (
        <div className="cb-pager">
          <button type="button" className="btn btn-secondary btn-sm" disabled={loading || page <= 1} onClick={() => run({ page: page - 1 })}>← Previous</button>
          <span>Page {page}{result.total ? ` · ${result.total.toLocaleString()} cards` : ''}</span>
          <button type="button" className="btn btn-secondary btn-sm" disabled={loading || !result.hasMore} onClick={() => run({ page: page + 1 })}>Next →</button>
        </div>
      )}
    </div>
  );
}

export default CardBrowserTab;
