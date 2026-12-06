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
function plainGet(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, timeout: TIMEOUT_MS }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(plainGet(new URL(res.headers.location, url).href, redirects - 1));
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
  });
}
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
    return await getBuffer(u.href);
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- Chub
const chub = {
  id: 'chub', label: 'Chub', site: 'https://chub.ai',
  sorts: [['download_count', 'Most downloaded'], ['star_count', 'Most starred'], ['created_at', 'Newest'], ['last_activity_at', 'Recently updated'], ['default', 'Relevance']],
  async search({ q, page, sort, nsfw }) {
    const p = new URLSearchParams({ search: q || '', first: String(PAGE_SIZE), page: String(page), sort: sort || 'download_count', asc: 'false',
      nsfw: String(!!nsfw), nsfl: String(!!nsfw), namespace: 'characters', include_forks: 'false' });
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
  async search({ q, page, sort, nsfw }) {
    const d = await getJson('https://server.pygmalion.chat/galatea.v1.PublicCharacterService/CharacterSearch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q || '', orderBy: sort || 'downloads', orderDescending: true, pageSize: PAGE_SIZE, page: Math.max(0, page - 1), includeSensitive: !!nsfw }),
    });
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
  async search({ q, page, sort, nsfw }) {
    const p = new URLSearchParams({ q: q || '', page: String(page) });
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
  async search({ q, page, sort, nsfw }) {
    const p = new URLSearchParams({ q: q || '', limit: String(PAGE_SIZE), page: String(page) });
    if (sort) p.set('sort', sort);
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

const PROVIDERS = { chub, pygmalion, risu, wyvern };

function listSources() {
  return Object.values(PROVIDERS).map(p => ({ id: p.id, label: p.label, site: p.site, sorts: p.sorts.map(([value, label]) => ({ value, label })) }));
}
async function search(source, { q = '', page = 1, sort = '', nsfw = false } = {}) {
  const p = PROVIDERS[source];
  if (!p) throw new Error('Unknown card site');
  const okSort = p.sorts.some(([v]) => v === sort) ? sort : p.sorts[0][0];
  const out = await p.search({ q: String(q).slice(0, 120), page: Math.max(1, Math.min(500, parseInt(page, 10) || 1)), sort: okSort, nsfw: !!nsfw });
  return { source, page: Math.max(1, parseInt(page, 10) || 1), ...out, items: out.items.filter(i => i.id && i.name).map(i => ({ ...i, source })) };
}
async function download(source, { id, avatar } = {}) {
  const p = PROVIDERS[source];
  if (!p) throw new Error('Unknown card site');
  return p.download({ id: String(id || ''), avatar: String(avatar || '') });
}

module.exports = { listSources, search, download };
