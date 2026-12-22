/**
 * Card Browser — search public character-card sites and fetch a card ready for the normal
 * V2/V3 importer (/api/import/character-card).
 *
 * Written against each site's own public HTTP endpoints. No third-party extension code is used
 * or loaded, nothing here is given the app's settings or API keys, and requests carry only the
 * search text the user typed. Every provider returns the same result shape:
 *   { id, name, creator, tagline, tags[], avatar, pageUrl, nsfw, stats{…} }
 * and download() returns { buffer, filename } — always a PNG with the card embedded (so the
 * portrait comes along), built here when the site only offers JSON.
 *
 * Sites change their APIs without notice: each provider fails on its own with a readable error.
 */
const https = require('https');
const sharp = require('sharp');
const AdmZip = require('adm-zip');
const { embedChunksInPNG } = require('./png-embed');

const UA = 'Mozilla/5.0 (X11; Linux x86_64) CardBrowser'; // generic: some sites refuse unfamiliar client names
const TIMEOUT_MS = 20000;
const MAX_CARD_BYTES = 60 * 1024 * 1024;
const PAGE_SIZE = 24;

async function http(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: '*/*', ...(opts.headers || {}) }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    const err = new Error(`${new URL(url).hostname} answered ${r.status}${body && body.length < 200 && !/^\s*</.test(body) ? `: ${body}` : ''}`);
    err.status = r.status;
    throw err;
  }
  return r;
}
const getJson = async (url, opts) => (await http(url, opts)).json();
async function getBuffer(url, opts) {
  const r = await http(url, opts);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_CARD_BYTES) throw new Error('That card is larger than 60MB');
  return buf;
}
// Plain HTTPS GET (no browser-style fetch metadata headers). RisuRealm's page-data endpoint refuses
// requests carrying fetch()'s cross-site headers but serves an ordinary client fine.
// Its Cloudflare also challenges (403 "Just a moment…") any connection that RESUMES a cached TLS
// session — so only the first request after a server start worked. Full handshakes every time.
const plainAgent = new https.Agent({ maxCachedSessions: 0 });
function plainGet(url, redirects = 3, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, agent: plainAgent, headers: { 'User-Agent': UA, Accept: '*/*', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: TIMEOUT_MS }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0 && method === 'GET') {
        res.resume();
        return resolve(plainGet(new URL(res.headers.location, url).href, redirects - 1, { headers }));
      }
      const parts = []; let size = 0;
      res.on('data', (d) => { size += d.length; if (size > MAX_CARD_BYTES) { req.destroy(new Error('That card is larger than 60MB')); return; } parts.push(d); });
      res.on('end', () => {
        const buf = Buffer.concat(parts);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const body = buf.toString('utf8', 0, 200);
          const err = new Error(`${new URL(url).hostname} answered ${res.statusCode}${body && !/^\s*</.test(body) ? `: ${body}` : ''}`);
          err.status = res.statusCode;
          return reject(err);
        }
        resolve(buf);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`${new URL(url).hostname} did not answer in time`)));
    req.on('error', reject);
    req.end(body || undefined);
  });
}
const plainJson = async (url, opts) => JSON.parse((await plainGet(url, 3, opts)).toString('utf8'));
const titleCase = (t) => String(t).replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
const isPng = (b) => b && b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const clip = (s, n) => { const t = String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const safeName = (s) => String(s || 'card').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 60) || 'card';

// A card that exists only as JSON → a normal card PNG: the portrait (any format) re-encoded as PNG
// with the card embedded the standard way (tEXt "chara" for V2, "ccv3" for V3).
async function cardJsonToPng(card, imageBuffer) {
  let png;
  try { png = await sharp(imageBuffer).png().toBuffer(); }
  catch (e) { png = await sharp({ create: { width: 512, height: 768, channels: 3, background: { r: 40, g: 40, b: 48 } } }).png().toBuffer(); }
  const isV3 = card?.spec === 'chara_card_v3';
  // V3 cards carry both chunks, as V3 exporters do, so V2-only readers still find the card.
  const json = JSON.stringify(card);
  return embedChunksInPNG(png, isV3 ? [{ key: 'ccv3', json }, { key: 'chara', json }] : [{ key: 'chara', json }]);
}
async function tryImage(url, allowedHosts) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !allowedHosts.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`))) return null;
    try { return await getBuffer(u.href); } catch (e) { return await plainGet(u.href); }
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- Chub
const chub = {
  id: 'chub', label: 'Chub', site: 'https://chub.ai',
  sorts: [['download_count', 'Most downloaded'], ['star_count', 'Most starred'], ['created_at', 'Newest'], ['last_activity_at', 'Recently updated'], ['default', 'Relevance']],
  common: { popular: 'download_count', newest: 'created_at' },
  async search({ q, page, sort, nsfw, tags }) {
    const p = new URLSearchParams({ search: q || '', first: String(PAGE_SIZE), page: String(page), sort: sort || 'download_count', asc: 'false',
      nsfw: String(!!nsfw), nsfl: String(!!nsfw), namespace: 'characters', include_forks: 'false' });
    if (tags.length) p.set('tags', tags.join(','));
    const d = await getJson(`https://api.chub.ai/search?${p}`);
    const nodes = d?.data?.nodes || d?.nodes || [];
    return {
      total: Number(d?.data?.count) || null,
      hasMore: nodes.length >= PAGE_SIZE,
      items: nodes.map(n => ({
        id: n.fullPath, name: n.name, creator: String(n.fullPath || '').split('/')[0],
        tagline: clip(n.tagline || n.description, 260), tags: (n.topics || []).slice(0, 12),
        avatar: n.avatar_url || '', pageUrl: `https://chub.ai/characters/${n.fullPath}`, nsfw: !!n.nsfw_image,
        stats: { downloads: n.starCount != null ? undefined : undefined, stars: n.starCount, chats: n.nChats, tokens: n.nTokens },
      })),
    };
  },
  async download({ id }) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(id)) throw new Error('Bad Chub card id');
    const buffer = await getBuffer(`https://avatars.charhub.io/avatars/${id}/chara_card_v2.png`);
    if (!isPng(buffer)) throw new Error('Chub did not return a card image');
    return { buffer, filename: `${safeName(id.split('/')[1])}.png` };
  },
};

// ---------------------------------------------------------------- Pygmalion
const pygmalion = {
  id: 'pygmalion', label: 'Pygmalion', site: 'https://pygmalion.chat',
  sorts: [['downloads', 'Most downloaded'], ['stars', 'Most starred'], ['views', 'Most viewed'], ['approved_at', 'Newest'], ['chat_count', 'Most chats']],
  common: { popular: 'downloads', newest: 'approved_at' },
  async search({ q, page, sort, nsfw, tags }) {
    const ask = (tagNames) => getJson('https://server.pygmalion.chat/galatea.v1.PublicCharacterService/CharacterSearch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q || '', orderBy: sort || 'downloads', orderDescending: true, pageSize: PAGE_SIZE, page: Math.max(0, page - 1), includeSensitive: !!nsfw,
        ...(tagNames.length ? { tagsNamesInclude: tagNames } : {}) }),
    });
    // Pygmalion's tag match is case-sensitive and its tags are Title Case ("Female", "Monster Girl").
    let d = await ask(tags.map(titleCase));
    if (tags.length && !Number(d?.totalItems) && tags.some(t => t !== titleCase(t))) d = await ask(tags);
    const list = d?.characters || [];
    const total = Number(d?.totalItems) || null;
    return {
      total, hasMore: total ? page * PAGE_SIZE < total : list.length >= PAGE_SIZE,
      items: list.map(c => ({
        id: c.id, name: c.displayName, creator: c.owner?.displayName || c.owner?.username || '',
        tagline: clip(c.description, 260), tags: (c.tags || []).slice(0, 12),
        avatar: c.avatarUrl || '', pageUrl: `https://pygmalion.chat/character/${c.id}`, nsfw: !!c.isSensitive,
        stats: { downloads: c.downloads, stars: c.stars, chats: c.chatCount, tokens: c.personalityTokenCount },
      })),
    };
  },
  async download({ id }) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Bad Pygmalion card id');
    const d = await getJson(`https://server.pygmalion.chat/api/export/character/${id}/v2`);
    const card = d?.character;
    if (!card?.data?.name) throw new Error('Pygmalion did not return a card');
    const img = await tryImage(card.data.avatar, ['pygmalion.chat']);
    return { buffer: await cardJsonToPng(card, img), filename: `${safeName(card.data.name)}.png` };
  },
};

// ---------------------------------------------------------------- RisuRealm
// The site's own page data (SvelteKit "devalue": one flat array, objects hold indexes into it).
function unflatten(flat) {
  const seen = new Map();
  const un = (i) => {
    if (typeof i !== 'number' || i < 0) return undefined; // -1 = undefined, other negatives are special values we don't need
    if (seen.has(i)) return seen.get(i);
    const v = flat[i];
    if (Array.isArray(v)) { const out = []; seen.set(i, out); for (const x of v) out.push(un(x)); return out; }
    if (v && typeof v === 'object') { const out = {}; seen.set(i, out); for (const [k, x] of Object.entries(v)) out[k] = un(x); return out; }
    return v;
  };
  return un(0);
}
const risu = {
  id: 'risu', label: 'RisuRealm', site: 'https://realm.risuai.net',
  sorts: [['', 'Recommended'], ['download', 'Most downloaded'], ['date', 'Newest'], ['trending', 'Trending']],
  common: { popular: 'download', newest: 'date' },
  async search({ q, page, sort, nsfw, tags }) {
    // RisuRealm takes tag filters inside the search text: "tag:female tag:monster-girl vampire".
    const query = [...tags.map(t => `tag:${t.replace(/\s+/g, '-')}`), q || ''].join(' ').trim();
    const p = new URLSearchParams({ q: query, page: String(page) });
    if (sort) p.set('sort', sort);
    if (nsfw) p.set('nsfw', 'true');
    const d = JSON.parse((await plainGet(`https://realm.risuai.net/__data.json?${p}`)).toString('utf8'));
    const node = (d?.nodes || []).filter(n => n && n.type === 'data').pop();
    const root = node ? unflatten(node.data) : null;
    const cards = Array.isArray(root?.cards) ? root.cards : [];
    return {
      total: null, hasMore: cards.length >= 30,
      items: cards.filter(c => c && c.id).map(c => ({
        id: c.id, name: c.name, creator: c.authorname || '',
        tagline: clip(c.desc, 260), tags: (Array.isArray(c.tags) ? c.tags : []).filter(Boolean).slice(0, 12),
        avatar: c.img ? `https://sv.risuai.xyz/resource/${c.img}` : '', pageUrl: `https://realm.risuai.net/character/${c.id}`, nsfw: false,
        stats: { downloads: c.download },
      })),
    };
  },
  async download({ id, avatar }) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Bad RisuRealm card id');
    try {
      const buffer = await plainGet(`https://realm.risuai.net/api/v1/download/png-v3/${id}?non_commercial=true`);
      if (isPng(buffer)) return { buffer, filename: `${id}.png` };
    } catch (e) { if (e.status !== 403 && e.status !== 400) throw e; }
    // Cards with bundled assets only come as a .charx archive: take card.json + its icon from it.
    const zipBuf = await plainGet(`https://realm.risuai.net/api/v1/download/charx-v3/${id}?non_commercial=true`);
    const zip = new AdmZip(zipBuf);
    const cardEntry = zip.getEntry('card.json');
    if (!cardEntry) throw new Error('RisuRealm archive has no card in it');
    const card = JSON.parse(cardEntry.getData().toString('utf8'));
    let img = null;
    const icon = (card?.data?.assets || []).find(a => a?.type === 'icon' && /^embee?ded:\/\//.test(String(a.uri || '')));
    if (icon) { const e = zip.getEntry(String(icon.uri).replace(/^embee?ded:\/\//, '')); if (e) img = e.getData(); }
    if (!img) img = await tryImage(avatar, ['risuai.xyz']);
    return { buffer: await cardJsonToPng(card, img), filename: `${safeName(card?.data?.name || id)}.png` };
  },
};

// ---------------------------------------------------------------- Wyvern
const wyvern = {
  id: 'wyvern', label: 'Wyvern', site: 'https://app.wyvern.chat',
  sorts: [['', 'Relevance'], ['popular', 'Popular'], ['newest', 'Newest']],
  common: { popular: 'popular', newest: 'newest' },
  async search({ q, page, sort, nsfw, tags }) {
    const p = new URLSearchParams({ q: q || '', limit: String(PAGE_SIZE), page: String(page) });
    if (sort) p.set('sort', sort);
    if (tags.length) p.set('tags', tags.join(','));
    if (!nsfw) p.set('rating', 'none');
    const d = await getJson(`https://api.wyvern.chat/exploreSearch/characters?${p}`);
    const list = d?.results || [];
    return {
      total: Number(d?.total) || null, hasMore: !!d?.hasMore,
      items: list.filter(c => nsfw || !c.rating || c.rating === 'none').map(c => ({
        id: c.id || c._id, name: c.name, creator: c.creator?.displayName || c.creator?.vanityUrl || '',
        tagline: clip(c.tagline || c.description, 260), tags: (c.tags || []).slice(0, 12),
        avatar: c.avatar || '', pageUrl: `https://app.wyvern.chat/characters/${c.id || c._id}`, nsfw: !!c.rating && c.rating !== 'none',
        stats: { likes: c.likes, tokens: c.token_count },
      })),
    };
  },
  async download({ id }) {
    if (!/^[\w-]{6,64}$/.test(id)) throw new Error('Bad Wyvern card id');
    const c = await getJson(`https://api.wyvern.chat/characters/${id}`);
    if (!c?.name) throw new Error('Wyvern did not return a card');
    // Wyvern has no card export — map its fields onto a standard V2 card.
    const card = {
      spec: 'chara_card_v2', spec_version: '2.0',
      data: {
        name: c.name, description: c.description || '', personality: c.personality || '', scenario: c.scenario || '',
        first_mes: c.first_mes || '', mes_example: c.mes_example || '', creator_notes: clip(c.creator_notes, 4000),
        system_prompt: c.pre_history_instructions || '', post_history_instructions: c.post_history_instructions || '',
        alternate_greetings: Array.isArray(c.alternate_greetings) ? c.alternate_greetings.filter(x => typeof x === 'string') : [],
        tags: Array.isArray(c.tags) ? c.tags : [], creator: c.creator?.displayName || '', character_version: '',
        extensions: { depth_prompt: c.character_note ? { prompt: c.character_note, depth: 4, role: 'system' } : undefined, source: `wyvern:${id}` },
      },
    };
    const img = await tryImage(c.avatar, ['imagedelivery.net', 'wyvern.chat']);
    return { buffer: await cardJsonToPng(card, img), filename: `${safeName(c.name)}.png` };
  },
};

// ---------------------------------------------------------------- DataCat
// DataCat's API wants a session token even for public browsing; the site hands an anonymous one
// to any visitor (POST /api/liberator/identify with a random "anon_" device token). We do the same,
// keep it for this server run, and get a fresh one if it's refused. Nothing of the user's is sent.
const DC = 'https://datacat.run';
let dcSession = null; // { token, device }
let dcSessionPending = null;
async function dcIdentify() {
  const device = `anon_${require('crypto').randomBytes(16).toString('hex')}_${Date.now().toString(36)}`;
  const d = await plainJson(`${DC}/api/liberator/identify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceToken: device }) });
  if (!d?.success || !d.sessionToken) throw new Error('DataCat would not start a session');
  dcSession = { token: d.sessionToken, device };
  return dcSession;
}
async function dcGet(path, retry = true) {
  if (!dcSession) { dcSessionPending = dcSessionPending || dcIdentify().finally(() => { dcSessionPending = null; }); await dcSessionPending; }
  try {
    return await plainJson(`${DC}${path}`, { headers: { 'X-Session-Token': dcSession.token, 'X-Device-Token': dcSession.device } });
  } catch (e) {
    if (retry && (e.status === 401 || e.status === 403)) { dcSession = null; return dcGet(path, false); }
    if (e.status === 429) throw new Error('DataCat is rate-limiting searches — wait a minute and try again');
    throw e;
  }
}
// Tag name → DataCat tag id (its filter takes ids). Exact slug match first, else its best match.
const dcTagCache = new Map();
async function dcTagId(name) {
  const slug = String(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (!slug) return null;
  if (dcTagCache.has(slug)) return dcTagCache.get(slug);
  const d = await dcGet(`/api/tags/faceted?${new URLSearchParams({ search: slug, limit: '25' })}`);
  const list = d?.tags || [];
  const hit = list.find(t => t.slug === slug) || list[0] || null;
  const id = hit ? hit.id : null;
  dcTagCache.set(slug, id);
  return id;
}
const datacat = {
  id: 'datacat', label: 'DataCat', site: DC,
  sorts: [['chat_count', 'Most chats'], ['score', 'Top rated'], ['messages_per_chat', 'Most messages per chat'], ['fresh', 'Newest']],
  common: { popular: 'chat_count', newest: 'fresh' },
  async search({ q, page, sort, nsfw, tags }) {
    const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE), summary: '1', skipCount: '1', downloadableOnly: '1', sort: sort || 'chat_count' });
    if (q) p.set('search', q);
    if (tags.length) {
      const ids = await Promise.all(tags.map(dcTagId));
      const missing = tags.filter((t, i) => ids[i] == null);
      if (missing.length) throw new Error(`DataCat has no tag "${missing.join('", "')}"`);
      p.set('tagIds', ids.join(','));
    }
    if (!nsfw) p.set('blockedTagIds', '2'); // DataCat's "NSFW" rating tag
    const d = await dcGet(`/api/characters/recent-public?${p}`);
    const list = d?.characters || [];
    return {
      total: null, hasMore: !!d?.hasMore,
      items: list.filter(c => nsfw || !c.isNsfw).map(c => ({
        id: c.characterId, name: c.name, creator: c.creatorName || '',
        tagline: clip(c.description, 260),
        tags: (String(c.description || '').match(/#[\p{L}\p{N}_-]+/gu) || []).map(t => t.slice(1)).slice(0, 12),
        avatar: c.avatarVariantUrls?.thumb || c.avatarDisplayUrl || c.avatar || '', pageUrl: `${DC}/characters/${c.characterId}`, nsfw: !!c.isNsfw,
        stats: { chats: c.stats?.chat, tokens: c.totalTokens },
      })),
    };
  },
  async download({ id }) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Bad DataCat card id');
    const d = await dcGet(`/api/characters/recent-public/${id}`);
    const c = d?.character;
    let card = c?.chara_card_v2_json;
    if (typeof card === 'string') { try { card = JSON.parse(card); } catch (e) { card = null; } }
    if (!card?.data?.name) throw new Error('DataCat has no downloadable card for this character');
    card = { spec: 'chara_card_v2', spec_version: '2.0', ...card };
    card.data.extensions = { ...(card.data.extensions || {}), source: `datacat:${id}` };
    const img = await tryImage(c.avatarDisplayUrl || c.avatar, ['datacat.run']) || await tryImage(card.data.avatar, ['janitorai.com']);
    return { buffer: await cardJsonToPng(card, img), filename: `${safeName(card.data.name)}.png` };
  },
};

// ---------------------------------------------------------------- Character Tavern
// Same SvelteKit page-data trick as RisuRealm (/search/cards/__data.json). The response streams
// extra lines afterwards (the tag catalogue) — only the first line is the search. Its card PNGs
// keep the card in compressed zTXt chunks, which our importer doesn't read, so download() unpacks
// the card and re-embeds it the standard way.
const zlib = require('zlib');
function readPngTextChunks(buf) {
  const out = {};
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('ascii', o + 4, o + 8);
    if (o + 12 + len > buf.length) break;
    if (type === 'tEXt' || type === 'zTXt') {
      const d = buf.subarray(o + 8, o + 8 + len);
      const z = d.indexOf(0);
      if (z > 0) {
        const key = d.toString('latin1', 0, z);
        try {
          const raw = type === 'zTXt' ? zlib.inflateSync(d.subarray(z + 2)).toString('latin1') : d.toString('latin1', z + 1);
          out[key] = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
        } catch (e) { /* not a card chunk */ }
      }
    }
    if (type === 'IEND') break;
    o += 12 + len;
  }
  return out;
}
const CT = 'https://character-tavern.com';
const ctPath = (p) => String(p).split('/').map(encodeURIComponent).join('/');
const tavern = {
  id: 'tavern', label: 'Character Tavern', site: CT,
  sorts: [['best', 'Best match'], ['popular', 'Popular'], ['most_liked', 'Most liked'], ['new_noteworthy', 'New & noteworthy'], ['hidden_gems', 'Hidden gems'], ['newest', 'Newest'], ['recently_updated', 'Recently updated']],
  common: { popular: 'popular', newest: 'newest' },
  async search({ q, page, sort, nsfw, tags }) {
    const p = new URLSearchParams({ page: String(page), sort: sort || 'best' });
    if (q) p.set('query', q);
    if (tags.length) p.set('tags', tags.map(t => t.toLowerCase()).join(','));
    if (!nsfw) p.set('exclude_tags', 'nsfw'); // its content warnings stay empty even on NSFW cards
    const text = (await plainGet(`${CT}/search/cards/__data.json?${p}`)).toString('utf8');
    const d = JSON.parse(text.split('\n')[0]);
    const nodes = (d?.nodes || []).filter(n => n && n.type === 'data');
    const root = nodes.length ? unflatten(nodes[nodes.length - 1].data) : null;
    const sr = root?.searchResults || {};
    const hits = Array.isArray(sr.hits) ? sr.hits : [];
    return {
      total: Number(sr.totalHits) || null, hasMore: Number(sr.totalPages) ? page < Number(sr.totalPages) : hits.length >= 30,
      items: hits.filter(h => h && h.path).map(h => ({
        id: h.path, name: h.name, creator: h.author || '', tagline: clip(h.tagline, 260), tags: [],
        avatar: `https://cards.character-tavern.com/${ctPath(h.path)}.png?width=256&quality=80&format=auto`,
        pageUrl: `${CT}/character/${ctPath(h.path)}`, nsfw: Array.isArray(h.contentWarnings) && h.contentWarnings.length > 0,
        stats: { tokens: h.permanentTokens },
      })),
    };
  },
  async download({ id }) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(id)) throw new Error('Bad Character Tavern card id');
    const png = await plainGet(`https://ct-cards.storage.character-tavern.com/${ctPath(id)}.png`);
    if (!isPng(png)) throw new Error('Character Tavern did not return a card image');
    const chunks = readPngTextChunks(png);
    const card = chunks.ccv3?.data?.name ? chunks.ccv3 : chunks.chara?.data?.name ? chunks.chara : null;
    if (!card) throw new Error('That Character Tavern image has no card in it');
    return { buffer: await cardJsonToPng(card, png), filename: `${safeName(card.data.name)}.png` };
  },
};

const PROVIDERS = { chub, pygmalion, risu, wyvern, datacat, tavern };

// "All sites": one search fanned out to every site. Each site's own sort can't be offered here, so
// it's a shared Popular / Newest mapped onto each site's equivalent. Results are interleaved so
// every site shows up near the top; a site that fails is reported, not fatal.
const ALL = { id: 'all', label: 'All sites', site: '', sorts: [['popular', 'Popular'], ['newest', 'Newest']] };

function parseTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || '').split(',');
  return [...new Set(list.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean))].slice(0, 5).map(t => t.slice(0, 40));
}
function listSources() {
  return [ALL, ...Object.values(PROVIDERS)].map(p => ({ id: p.id, label: p.label, site: p.site, sorts: p.sorts.map(([value, label]) => ({ value, label })) }));
}
async function searchOne(source, { q, page, sort, nsfw, tags }) {
  const p = PROVIDERS[source];
  const okSort = p.sorts.some(([v]) => v === sort) ? sort : p.sorts[0][0];
  const out = await p.search({ q, page, sort: okSort, nsfw, tags });
  return { ...out, items: out.items.filter(i => i.id && i.name).map(i => ({ ...i, source, sourceLabel: p.label })) };
}
async function search(source, { q = '', page = 1, sort = '', nsfw = false, tags = [] } = {}) {
  const opts = { q: String(q).slice(0, 120), page: Math.max(1, Math.min(500, parseInt(page, 10) || 1)), nsfw: !!nsfw, tags: parseTags(tags) };
  if (source === 'all') {
    const common = sort === 'newest' ? 'newest' : 'popular';
    const ids = Object.keys(PROVIDERS);
    const settled = await Promise.allSettled(ids.map(id => searchOne(id, { ...opts, sort: PROVIDERS[id].common[common] })));
    const lists = []; const errors = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') lists.push(r.value);
      else errors.push({ source: ids[i], label: PROVIDERS[ids[i]].label, error: r.reason?.message || 'failed' });
    });
    const items = [];
    for (let i = 0; lists.some(l => i < l.items.length); i++) lists.forEach(l => { if (l.items[i]) items.push(l.items[i]); });
    if (!lists.length) throw new Error(errors.map(e => `${e.label}: ${e.error}`).join(' · ') || 'Every site failed');
    return { source, page: opts.page, total: null, hasMore: lists.some(l => l.hasMore), items, errors };
  }
  if (!PROVIDERS[source]) throw new Error('Unknown card site');
  return { source, page: opts.page, errors: [], ...(await searchOne(source, { ...opts, sort })) };
}
async function download(source, { id, avatar } = {}) {
  const p = PROVIDERS[source];
  if (!p) throw new Error('Unknown card site');
  return p.download({ id: String(id || ''), avatar: String(avatar || '') });
}

module.exports = { listSources, search, download };
