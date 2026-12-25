import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { useError } from '../../context/ErrorContext';
import { apiFetch } from '../../utils/api';
import { API_BASE } from '../../config';
import './CardBrowserTab.css';

// Browse — search public character-card sites and import a card straight into the library. The
// backend does the searching and downloading (services/card-browser.js); an imported card goes
// through the same V2/V3 importer as a file you pick by hand. "All sites" searches every site at
// once; tags filter by each site's own tag names (comma-separated for several).
const fmt = (n) => (typeof n === 'number' ? (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n)) : n ? String(n) : '');
const splitTags = (s) => [...new Set(String(s || '').split(',').map(t => t.replace(/^#/, '').trim()).filter(Boolean))];

function CardBrowserTab() {
  const { api, setCharacters } = useApp();
  const { showSuccess, showError } = useError();
  const [sources, setSources] = useState([]);
  const [source, setSource] = useState('all');
  const [q, setQ] = useState('');
  const [tagText, setTagText] = useState(''); // what's typed in the Tags box
  const [tags, setTags] = useState([]);       // the tag filter actually applied
  const [sort, setSort] = useState('');
  const [nsfw, setNsfw] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null); // { items, hasMore, total, errors }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState({}); // key → 'busy' | 'done'
  const reqRef = useRef(0);

  useEffect(() => {
    apiFetch(`${API_BASE}/api/card-browser/sources`).then(d => setSources(d?.sources || [])).catch(() => setSources([]));
  }, []);
  const src = sources.find(s => s.id === source);
  const isAll = source === 'all';

  const run = useCallback(async (opts = {}) => {
    const o = { source, q, sort, nsfw, tags, page: 1, ...opts };
    const mine = ++reqRef.current;
    setLoading(true); setError('');
    try {
      const p = new URLSearchParams({ source: o.source, q: o.q, sort: o.sort, nsfw: String(o.nsfw), page: String(o.page), tags: o.tags.join(',') });
      const d = await apiFetch(`${API_BASE}/api/card-browser/search?${p}`, { timeout: 60000 });
      if (mine !== reqRef.current) return; // a newer search replaced this one
      setResult(d); setPage(o.page);
    } catch (e) {
      if (mine !== reqRef.current) return;
      setResult(null); setError(e?.message || 'Search failed');
    } finally { if (mine === reqRef.current) setLoading(false); }
  }, [source, q, sort, nsfw, tags]);

  // First load and whenever the site / sort / filter / tags change: show that site's top cards.
  useEffect(() => { if (sources.length) run({ page: 1 }); }, [sources.length, source, sort, nsfw, tags]);

  const submit = (e) => {
    e.preventDefault();
    const next = splitTags(tagText);
    if (next.join(',') !== tags.join(',')) setTags(next); // the effect above runs the search
    else run({ page: 1 });
  };
  const applyTags = (list) => { setTags(list); setTagText(list.join(', ')); };
  const addTag = (t) => { if (!tags.some(x => x.toLowerCase() === t.toLowerCase())) applyTags([...tags, t]); };
  const removeTag = (t) => applyTags(tags.filter(x => x !== t));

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

  const siteErrors = result?.errors || [];

  return (
    <div className="cb">
      <div className="cb-sources">
        {sources.map(s => (
          <button key={s.id} type="button" className={`btn btn-sm ${s.id === source ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => { setSource(s.id); setSort(''); setResult(null); }}>{s.label}</button>
        ))}
      </div>
      <form className="cb-bar" onSubmit={submit}>
        <input type="text" value={q} placeholder={`Search ${src?.label || 'cards'}…`} onChange={(e) => setQ(e.target.value)} />
        <input type="text" className="cb-tag-input" value={tagText} placeholder="Tags (comma-separated)" onChange={(e) => setTagText(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value)} title="Sort">
          {(src?.sorts || []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <label className="cb-check"><input type="checkbox" checked={nsfw} onChange={(e) => setNsfw(e.target.checked)} /> Include NSFW</label>
        <button type="submit" className="btn btn-primary btn-sm" disabled={loading}>{loading ? 'Searching…' : 'Search'}</button>
      </form>
      {tags.length > 0 && (
        <div className="cb-active-tags">
          <span>Tagged:</span>
          {tags.map(t => <button key={t} type="button" className="cb-tag-chip" onClick={() => removeTag(t)} title="Remove this tag">{t} ✕</button>)}
          <button type="button" className="cb-tag-clear" onClick={() => applyTags([])}>Clear tags</button>
        </div>
      )}
      <p className="section-hint cb-hint">
        {isAll
          ? 'Searching every site at once. '
          : <>Cards come from {src ? <a href={src.site} target="_blank" rel="noopener noreferrer">{src.label}</a> : 'the selected site'}. </>}
        Tags must match each site's own tag names, and each site names tags differently. Click a tag on any card to filter by it.
        Cards import through the normal V2/V3 card import. They were written for other apps, so check a card over before playing.
      </p>

      {error && <div className="cb-error">Couldn't search {src?.label || 'that site'}: {error}</div>}
      {!error && siteErrors.length > 0 && (
        <div className="cb-warn">{siteErrors.map(e => <div key={e.source}>{e.label}: {e.error}</div>)}</div>
      )}
      {!error && result?.hidden > 0 && <p className="section-hint cb-hint">{result.hidden} card{result.hidden === 1 ? '' : 's'} hidden on this page: tagged or described as under 18.</p>}
      {!error && result && !result.items.length && !loading && <div className="cb-empty">No cards found{tags.length ? ' with that tag' : ''}.</div>}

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
                {(item.creator || isAll) && (
                  <div className="cb-by">
                    {isAll && <span className="cb-site">{item.sourceLabel || item.source}</span>}
                    {item.creator && <>by {item.creator}</>}
                  </div>
                )}
                {item.tagline && <div className="cb-tagline">{item.tagline}</div>}
                {item.tags?.length > 0 && (
                  <div className="cb-tags">
                    {item.tags.slice(0, 6).map(t => <button key={t} type="button" onClick={() => addTag(t)} title={`Show cards tagged "${t}"`}>{t}</button>)}
                  </div>
                )}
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
