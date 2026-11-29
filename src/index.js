/**
 * pdalife-api — Cloudflare Worker
 * ================================
 * Clean JSON REST API over pdalife.com (Android games & apps only).
 *
 * Ported from the reference single-file Python API. All parsing is regex
 * based on the (very consistent) pdalife markup.
 *
 * Site structure (observed Nov 2026):
 *   Catalog      /android/{category}/[sort-by/{sort}/][period/{period}/][page-{n}/]
 *   Genres       games, arkady(arcade), action, fighting, horror, adventure,
 *                rpg, racing, golovolomki(puzzle), strategii(strategy),
 *                sportivnye(sports), nastolnye(board), drugie(other)
 *   App cats     programmy(apps), graphic-editors, supplements, books,
 *                telefonnaja-chast, sistemnye, internet-i-set, navigacija,
 *                ofisnye, multimedia, zgivye-oboi, themes
 *   Sorts        popular, views, new, update, price-up, price-down
 *   Periods      month, year
 *   Tags         /tag/{tag}/               e.g. /tag/android-online/
 *   Collections  /collections/android-games/, detail /{slug}-c{id}.html
 *   Search       /search/{query}/
 *   Detail       /{slug}-android-a{id}.html
 *   Download     /dwn/{hash}.html?lang=en   (Turnstile-protected interstitial:
 *                the API exposes this link, not the raw APK)
 *
 * Endpoints (all return JSON, CORS enabled):
 *   GET /api/catalog/:category?sort=&period=&page=
 *   GET /api/max-pages/:category?sort=&period=
 *   GET /api/search/:query?page=
 *   GET /api/tag/:tag?page=
 *   GET /api/feed
 *   GET /api/collections
 *   GET /api/collection/:slug          e.g. diablo-android-c727.html
 *   GET /api/app/:slug                 e.g. fishing-life-android-a36675.html
 *   GET /health
 */

const BASE_URL = "https://pdalife.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const CACHE_TTL = 600; // seconds

export const GAME_CATEGORIES = {
  games: "All games",
  arcade: "Arcade",          // /android/arkady/
  action: "Action",
  fighting: "Fighting",
  horror: "Horror",
  adventure: "Adventure",
  rpg: "RPG",
  racing: "Race",
  puzzle: "Puzzle Games",    // /android/golovolomki/
  strategy: "Strategy",      // /android/strategii/
  sports: "Sports",          // /android/sportivnye/
  board: "Board Games",      // /android/nastolnye/
  other: "Other",            // /android/drugie/
};

export const APP_CATEGORIES = {
  apps: "All apps",               // /android/programmy/
  "graphic-editors": "Graphic editors",
  supplements: "Supplements",
  books: "Books",
  telephonny: "Phone utilities",  // /android/telefonnaja-chast/
  system: "System",               // /android/sistemnye/
  internet: "Internet & network", // /android/internet-i-set/
  navigation: "Navigation",       // /android/navigacija/
  office: "Office",               // /android/ofisnye/
  multimedia: "Multimedia",
  "live-wallpapers": "Live wallpapers",  // /android/zgivye-oboi/
  themes: "Themes",
};

const SLUG_ALIASES = {
  arcade: "arkady",
  puzzle: "golovolomki",
  strategy: "strategii",
  sports: "sportivnye",
  board: "nastolnye",
  other: "drugie",
  apps: "programmy",
  telephonny: "telefonnaja-chast",
  system: "sistemnye",
  internet: "internet-i-set",
  navigation: "navigacija",
  office: "ofisnye",
  "live-wallpapers": "zgivye-oboi",
};

export const SORT_OPTIONS = ["popular", "views", "new", "update", "price-up", "price-down"];
export const PERIOD_OPTIONS = ["month", "year"];

const DETAIL_URL_RE = /^\/[a-z0-9-]+-a\d+\.html$/;
const COLLECTION_URL_RE = /^\/[a-z0-9-]+-c\d+\.html$/;
const APP_ID_RE = /-a(\d+)\.html$/;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class PDALifeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

class NotFoundError extends PDALifeError {
  constructor(message) {
    super(message, 404);
  }
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", laquo: "\u00ab",
  raquo: "\u00bb", times: "\u00d7", middot: "\u00b7", bull: "\u2022",
  copy: "\u00a9", reg: "\u00ae", trade: "\u2122", deg: "\u00b0",
  eacute: "\u00e9", egrave: "\u00e8", uuml: "\u00fc", ouml: "\u00f6",
  auml: "\u00e4", szlig: "\u00df", euro: "\u20ac", pound: "\u00a3",
  rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d",
};

export function decodeEntities(text) {
  if (!text) return "";
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) =>
      String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) =>
      NAMED_ENTITIES[name] !== undefined ? NAMED_ENTITIES[name] : m);
}

export function stripTags(fragment) {
  if (fragment === undefined || fragment === null) return "";
  return decodeEntities(fragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** First capture group of a regex match, or a default. Pattern must be a
 * string (a "s" dotAll flag is applied automatically). */
export function firstGroup(pattern, text, defaultValue = null) {
  if (!text) return defaultValue;
  const m = text.match(new RegExp(pattern, "s"));
  return m ? m[1] : defaultValue;
}

/** Fragment between the first occurrence of startMarker and the next
 * endMarker (or "" when the start marker is missing). */
function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  if (start === -1) return "";
  const end = text.indexOf(endMarker, start);
  return end === -1 ? text.slice(start) : text.slice(start, end);
}

function absoluteUrl(href) {
  return href ? new URL(href, BASE_URL + "/").toString() : null;
}

// ---------------------------------------------------------------------------
// Site access (fetch + edge caching)
// ---------------------------------------------------------------------------

async function fetchPage(pathOrUrl, useCache = true) {
  const url = new URL(pathOrUrl, BASE_URL + "/").toString();
  // caches.default exists only in the Workers runtime; plain Node (tests)
  // skips edge caching.
  const cache = useCache && typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request(url);

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached.text();
  }

  const resp = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en",
    },
    cf: { cacheTtl: 0 }, // rely on our own edge cache below
  });
  if (resp.status === 404) {
    throw new NotFoundError(`Page not found: ${url}`);
  }
  if (!resp.ok) {
    throw new PDALifeError(`HTTP ${resp.status} for ${url}`, 502);
  }
  const html = await resp.text();
  if (cache) {
    // Cache at the edge; never block the response on cache put.
    ctxWaitUntil(cache.put(cacheKey, new Response(html, {
      headers: {
        "Cache-Control": `public, max-age=${CACHE_TTL}`,
        "Content-Type": "text/html; charset=utf-8",
      },
    })));
  }
  return html;
}

// Worker-global set by the runtime for cache.put() background writes
let ctxWaitUntil = () => {};
export function setExecutionContext(ctx) {
  ctxWaitUntil = (p) => { if (ctx) ctx.waitUntil(p); };
}

// ---------------------------------------------------------------------------
// URL helpers
// ---------------------------------------------------------------------------

export function categorySlug(category) {
  const slug = SLUG_ALIASES[category] || category;
  const known = new Set([
    ...Object.values(GAME_CATEGORIES), ...Object.values(APP_CATEGORIES),
  ]);
  const rawSlugs = ["arkady", "action", "fighting", "horror", "adventure",
    "rpg", "racing", "golovolomki", "strategii", "sportivnye", "nastolnye",
    "drugie", "games", "programmy", "graphic-editors", "supplements", "books",
    "telefonnaja-chast", "sistemnye", "internet-i-set", "navigacija",
    "ofisnye", "multimedia", "zgivye-oboi", "themes"];
  if (!known.has(slug) && !rawSlugs.includes(slug)) {
    throw new PDALifeError(
      `Unknown category '${category}'. Use one of ` +
      `${JSON.stringify([...Object.keys(GAME_CATEGORIES), ...Object.keys(APP_CATEGORIES)])}`);
  }
  return slug;
}

export function normalizePath(urlOrSlug) {
  let value = String(urlOrSlug).trim();
  if (value.startsWith("http://") || value.startsWith("https://")) {
    value = new URL(value).pathname;
  }
  if (!value.startsWith("/")) value = "/" + value;
  if (!value.endsWith(".html")) value += ".html";
  return value;
}

function catalogUrl(slug, sort, period, page) {
  let path = `/android/${slug}/`;
  if (sort) {
    if (!SORT_OPTIONS.includes(sort)) {
      throw new PDALifeError(`Unknown sort '${sort}', expected one of ${SORT_OPTIONS}`);
    }
    path += `sort-by/${sort}/`;
  }
  if (period) {
    if (!PERIOD_OPTIONS.includes(period)) {
      throw new PDALifeError(`Unknown period '${period}', expected one of ${PERIOD_OPTIONS}`);
    }
    path += `period/${period}/`;
  }
  if (page > 1) path += `page-${page}/`;
  return path;
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

/** Parse <li class="catalog-item ..."> rows (catalog, search, tag, collection). */
export function parseCatalogItems(html) {
  const items = [];
  const blocks = html.matchAll(/<li class="catalog-item category-app-row js-list-item"([\s\S]*?)<\/li>/g);
  for (const b of blocks) {
    const block = b[1];
    const item = {
      id: 0, url: "", title: "", image: null, rating: null,
      version: null, is_updated: false, mod: null, genre: null,
      genre_url: null, description: null, date: null,
    };
    const idm = block.match(/data-id="(\d+)"/);
    if (idm) item.id = parseInt(idm[1], 10);

    const href = firstGroup('class="color-android" href="([^"]+)"', block) ||
      firstGroup('<a href="(/[a-z0-9-]+-a\\d+\\.html)"', block);
    if (href) item.url = absoluteUrl(href);

    const title = firstGroup('class="color-android" href="[^"]+">\\s*([\\s\\S]*?)\\s*</a>', block) ||
      firstGroup('alt="([^"]+)"', block);
    item.title = title ? decodeEntities(stripTags(title)) : "";

    item.image = firstGroup('<img[^>]+src="([^"]+)"', block);

    const rating = firstGroup('rating-circle_rating_\\d+">\\s*([\\d.]+)\\s*<', block);
    if (rating) item.rating = parseFloat(rating);

    const ver = firstGroup('category-app-row__version-text">([^<]+)', block);
    if (ver) item.version = ver.trim();

    item.is_updated = block.includes('aria-label="Updated"');

    const genre = block.match(/catalog-item__genre-button" href="([^"]+)">([^<]+)</);
    if (genre) {
      item.genre_url = genre[1];
      item.genre = decodeEntities(genre[2]);
    }

    const desc = firstGroup('catalog-item__description">\\s*([\\s\\S]*?)\\s*</p>', block);
    if (desc) item.description = stripTags(desc);

    const date = firstGroup('catalog-item__date">\\s*([\\s\\S]*?)\\s*</time>', block);
    if (date) item.date = stripTags(date);

    if (item.url && item.title) items.push(item);
  }
  return items;
}

/** Parse app cards used across feeds, collections and "similar" lists.
 * Handles the four card layouts: slim-app__item, slim-app__item +
 * feed-row-refresh, wide-app__item, os-announcement__item. */
export function parseSlimItems(fragment) {
  const items = [];
  const seen = new Set();
  const liRe = /<li class="([^"]*)"[^>]*>([\s\S]*?)<\/li>/g;
  for (const b of fragment.matchAll(liRe)) {
    const cls = b[1];
    const block = b[2];
    if (!/slim-app__item|wide-app__item|os-announcement__item/.test(cls)) continue;

    // One row may advertise several apps (os-announcement rows); collect one
    // entry per distinct URL. Several anchors share the same URL (icon +
    // title link): merge their fields.
    const blockItems = new Map();
    for (const a of block.matchAll(
        /<a\s[^>]*?href="(\/[a-z0-9-]+-(?:a|c)\d+\.html)"[^>]*>([\s\S]*?)<\/a>/g)) {
      const href = a[1];
      const inner = a[2];
      const url = absoluteUrl(href);
      let title = firstGroup('title="([^"]+)"', a[0]);
      if (!title) {
        title = firstGroup('<img[^>]+title="([^"]+)"', inner) ||
          firstGroup('<img[^>]+alt="([^"]+)"', inner);
        if (!title) {
          const text = stripTags(inner);
          title = text && text.length < 200 ? text : "";
        }
      }
      const img = firstGroup('<img[^>]+src="([^"]+)"', inner);
      if (!blockItems.has(url)) {
        blockItems.set(url, { url, title: "", image: img });
      }
      const item = blockItems.get(url);
      if (!item.title && title) item.title = decodeEntities(title);
      if (!item.image && img) item.image = img;
    }
    if (blockItems.size === 0) continue;

    // Row-level extras (feed-row-refresh layout).
    const rating = firstGroup('rating-circle_rating_\\d+">\\s*([\\d.]+)\\s*<', block);
    const ver = firstGroup('feed-row-refresh__version">([^<]+)', block);
    let mod = firstGroup('feed-row-refresh__mod">([^<]+)', block);
    if (!mod) {
      mod = firstGroup(
        'feed-row-refresh__version">[^<]+<svg[^>]*>[\\s\\S]*?</span><span>([^<]+)</span>',
        block);
    }
    const updated = block.includes('aria-label="Updated"');

    for (const [url, entry] of blockItems) {
      if (!entry.title || seen.has(url)) continue;
      const item = {
        id: 0, url, title: entry.title, image: entry.image,
        rating: rating ? parseFloat(rating) : null,
        version: ver ? ver.trim() : null,
        is_updated: updated,
        mod: mod ? stripTags(mod) : null,
        genre: null, genre_url: null, description: null, date: null,
      };
      const idm = APP_ID_RE.exec(url);
      if (idm) item.id = parseInt(idm[1], 10);
      items.push(item);
      seen.add(url);
    }
  }
  return items;
}

/** Parse the accordion of downloadable versions on a detail page. */
export function parseVersions(html) {
  const versions = [];
  const blocks = html.split('<div class="accordion-item game-download-version');
  for (const raw of blocks.slice(1)) {
    let block = raw.split('class="accordion-item game-download-version"')[0];
    const end = block.indexOf("</div></div></div>");
    if (end !== -1) block = block.slice(0, end);

    const verM = block.match(/<span><strong>(v[^<]+)<\/strong>(?:&nbsp;|\s)*([^<]*)<\/span>/);
    const version = verM ? decodeEntities(verM[1]) : "";
    let mod = verM && verM[2] ? stripTags(verM[2]) : null;
    if (!mod) {
      const label = firstGroup('game-versions__downloads-mod">([^<]+)<', block);
      mod = label ? stripTags(label) : null;
    }
    const changesM = block.match(/js-more-lines">\s*([\d.]+)\s*-\s*([\s\S]*?)<\/div>/);
    const date = changesM ? decodeEntities(changesM[1]) : null;
    const changes = changesM ? stripTags(changesM[2]) : null;
    const dwn = firstGroup('href="(/dwn/[^"]+)"', block);
    const size = firstGroup('game-versions__downloads-size">([^<]+)<', block);

    versions.push({
      version, mod, date, changes,
      download_url: dwn ? absoluteUrl(dwn) : null,
      size: size ? decodeEntities(size) : null,
    });
  }
  return versions;
}

function isAndroid(item) {
  return item.url.includes("-android-");
}

// ---------------------------------------------------------------------------
// Public API (used by the router; also exported for tests)
// ---------------------------------------------------------------------------

export async function catalog(category = "games", { sort = null, period = null,
    page = 1, androidOnly = true } = {}) {
  const slug = categorySlug(category);
  let items;
  if (slug === "games" || slug === "programmy") {
    // Overview landing pages have no flat list: aggregate the section lists.
    const html = await fetchPage(`/android/${slug}/`);
    const seen = new Set();
    items = [];
    for (const i of parseSlimItems(html)) {
      if (i.title && !seen.has(i.url)) {
        seen.add(i.url);
        items.push(i);
      }
    }
  } else {
    const html = await fetchPage(catalogUrl(slug, sort, period, page));
    items = parseCatalogItems(html);
  }
  return androidOnly ? items.filter(isAndroid) : items;
}

export async function maxPages(category, { sort = null, period = null } = {}) {
  const slug = categorySlug(category);
  if (slug === "games" || slug === "programmy") {
    throw new PDALifeError(
      "Overview categories have no pagination — use a subcategory such as 'rpg' or 'system'.");
  }
  const html = await fetchPage(catalogUrl(slug, sort, period, 1));
  const m = html.match(/js-load_more"[^>]*data-max_page="(\d+)"/);
  return m ? parseInt(m[1], 10) : 1;
}

export async function tag(tagSlug, { page = 1, androidOnly = true } = {}) {
  const clean = String(tagSlug).replace(/\/+$/, "");
  const html = await fetchPage(`/tag/${clean}/` + (page > 1 ? `page-${page}/` : ""));
  let items = parseCatalogItems(html);
  return androidOnly ? items.filter(isAndroid) : items;
}

export async function search(query, { page = 1, androidOnly = true } = {}) {
  const q = encodeURIComponent(String(query).trim());
  const html = await fetchPage(`/search/${q}/` + (page > 1 ? `page-${page}/` : ""));
  let items = parseCatalogItems(html);
  return androidOnly ? items.filter(isAndroid) : items;
}

export async function feed(androidOnly = true) {
  const html = await fetchPage("/android/games/");
  const sections = [];
  // Each section: <h2 class="main-title">[icon svg]Name</h2> ... <ul>...</ul>
  const parts = html.split('<h2 class="main-title">').slice(1);
  for (const part of parts) {
    const head = part.split("</h2>", 1)[0];
    const title = stripTags(head);
    // Bound the section at the end of its first list so later page blocks
    // (sidebar, comments) do not bleed into this section.
    const bodyStart = part.indexOf("</h2>");
    const bodyEnd = part.indexOf("</ul>", bodyStart);
    const body = bodyEnd === -1 ? part : part.slice(0, bodyEnd);
    const seeAll = firstGroup(
      '<a[^>]+href="([^"]+)"[^>]*class="[^"]*main-row__top-button', body);
    let items = parseSlimItems(body);
    if (androidOnly) items = items.filter(isAndroid);
    if (title && items.length) {
      sections.push({ title, url: seeAll ? absoluteUrl(seeAll) : null, items });
    }
  }
  return sections;
}

export async function collections() {
  const html = await fetchPage("/collections/android-games/");
  const result = [];
  // Each block: <h2 class="collection-title">Name</h2> ... apps ... see-all link.
  // Bound each block at the next collection heading.
  const positions = [...html.matchAll(/<h2 class="collection-title">([^<]+)<\/h2>/g)];
  for (let i = 0; i < positions.length; i++) {
    const m = positions[i];
    const title = decodeEntities(m[1]);
    const blockEnd = i + 1 < positions.length ? positions[i + 1].index : html.length;
    const block = html.slice(m.index + m[0].length, blockEnd);
    const urlM = block.match(/href="(\/[a-z0-9-]+-c\d+\.html)"/);
    if (urlM) {
      result.push({
        title,
        url: absoluteUrl(urlM[1]),
        preview: parseSlimItems(block).filter(isAndroid),
      });
    }
  }
  return result;
}

export async function collection(urlOrSlug) {
  const path = normalizePath(urlOrSlug);
  if (!COLLECTION_URL_RE.test(path)) {
    throw new PDALifeError(
      `Not a pdalife collection page: '${urlOrSlug}'. Expected something like /diablo-android-c727.html`);
  }
  const html = await fetchPage(path);
  return parseCatalogItems(html).filter(isAndroid);
}

export async function app(urlOrSlug) {
  const path = normalizePath(urlOrSlug);
  if (!DETAIL_URL_RE.test(path)) {
    throw new PDALifeError(
      `Not a pdalife app page: '${urlOrSlug}'. Expected something like /slug-android-a12345.html`);
  }
  const html = await fetchPage(path);

  const h1 = firstGroup('<h1 class="publication-title"[^>]*>([^<]+)<', html);
  const idm = APP_ID_RE.exec(path);
  const result = {
    id: idm ? parseInt(idm[1], 10) : 0,
    url: absoluteUrl(path),
    title: h1 ? decodeEntities(h1).trim() : "",
    version: null, updated: null, platform: null, category: null,
    developer: null, developer_url: null, score: null, votes: null,
    description: null, image: null, screenshots: [], info: {},
    google_play_url: null, google_play_price: null,
    versions: [], similar: [],
  };
  if (!result.title) {
    const og = firstGroup('property="og:title" content="([^"]+)"', html);
    result.title = og ? decodeEntities(og) : "";
  }
  result.image = firstGroup('property="og:image" content="([^"]+)"', html);

  // --- hero fields
  const osBlock = firstGroup("itemprop='operatingSystem'[^>]*>([\\s\\S]*?)</p>", html);
  result.platform = osBlock ? stripTags(osBlock) : null;
  result.category = firstGroup("itemprop='applicationCategory'>([^<]+)<", html);
  const devM = html.match(/itemtype='https:\/\/schema\.org\/Organization'>([\s\S]*?)<\/li>/);
  if (devM) {
    result.developer = decodeEntities(firstGroup('title="([^"]+)"', devM[1]));
    result.developer_url = firstGroup('href="([^"]+)"', devM[1]);
  }
  result.version = stripTags(firstGroup(
    'game-short__item game-hero-meta__version">([^<]+)<', html)) || null;
  result.updated = firstGroup(
    '<span class="game-short__item_type_updated">Updated: ([^<]+)<', html);

  // --- score & votes: <strong>7.6 <small>/ 10</small></strong> ... Votes: 17
  const scoreM = html.match(/game-hero-rating"><strong>([\d.]+)\s*<small>\/\s*10/);
  if (scoreM) result.score = parseFloat(scoreM[1]);
  const votesM = html.match(/Votes:\s*(\d+)/);
  if (votesM) result.votes = parseInt(votesM[1], 10);

  // --- description
  const descM = html.match(/itemprop='description'>([\s\S]*?)<\/div>/);
  if (descM) result.description = stripTags(descM[1]);

  // --- screenshots
  result.screenshots = [...html.matchAll(/<a class="mfp-image" href="([^"]+)"/g)]
    .map((m) => absoluteUrl(m[1]));

  // --- information facts (<dl class="game-information-facts">)
  const facts = firstGroup('class="game-information-facts">([\\s\\S]*?)</dl>', html);
  if (facts) {
    for (const m of facts.matchAll(/<dt>([^<]+)<\/dt><dd>([\s\S]*?)<\/dd>/g)) {
      result.info[stripTags(m[1])] = stripTags(m[2]);
    }
  }

  // --- Google Play link
  const gpM = html.match(
    /game-store-link[^>]*href="(https:\/\/play\.google\.com[^"]+)"([\s\S]*?)<\/a>/);
  if (gpM) {
    result.google_play_url = gpM[1];
    const price = firstGroup('game-store-link__price">([^<]+)<', gpM[2]);
    result.google_play_price = price ? decodeEntities(price) : null;
  }

  // --- versions & similar
  result.versions = parseVersions(html);
  result.similar = parseSlimItems(sliceBetween(html, "Similar on", "</ul>"))
    .filter(isAndroid);

  return result;
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function intParam(params, name, defaultValue) {
  const v = parseInt(params.get(name) || "", 10);
  return Number.isFinite(v) && v > 0 ? v : defaultValue;
}

export default {
  async fetch(request, env, ctx) {
    setExecutionContext(ctx);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const params = url.searchParams;

    try {
      // ---- health
      if (path === "/health") {
        return jsonResponse({ status: "ok", upstream: BASE_URL });
      }

      // ---- catalog
      let m = path.match(/^\/api\/catalog\/([^/]+)$/);
      if (m) {
        const items = await catalog(decodeURIComponent(m[1]), {
          sort: params.get("sort") || null,
          period: params.get("period") || null,
          page: intParam(params, "page", 1),
          androidOnly: params.get("all_platforms") !== "1",
        });
        return jsonResponse({ count: items.length, items });
      }

      // ---- max pages
      m = path.match(/^\/api\/max-pages\/([^/]+)$/);
      if (m) {
        const pages = await maxPages(decodeURIComponent(m[1]), {
          sort: params.get("sort") || null,
          period: params.get("period") || null,
        });
        return jsonResponse({ max_pages: pages });
      }

      // ---- search
      m = path.match(/^\/api\/search\/(.+)$/);
      if (m) {
        const items = await search(decodeURIComponent(m[1].replace(/\/+$/, "")), {
          page: intParam(params, "page", 1),
          androidOnly: params.get("all_platforms") !== "1",
        });
        return jsonResponse({ count: items.length, items });
      }

      // ---- tag
      m = path.match(/^\/api\/tag\/([^/]+)$/);
      if (m) {
        const items = await tag(decodeURIComponent(m[1]), {
          page: intParam(params, "page", 1),
          androidOnly: params.get("all_platforms") !== "1",
        });
        return jsonResponse({ count: items.length, items });
      }

      // ---- feed
      if (path === "/api/feed") {
        const sections = await feed(params.get("all_platforms") !== "1");
        return jsonResponse({ count: sections.length, sections });
      }

      // ---- collections
      if (path === "/api/collections") {
        const collections = await collections();
        return jsonResponse({ count: collections.length, collections });
      }

      // ---- single collection
      m = path.match(/^\/api\/collection\/(.+)$/);
      if (m) {
        const items = await collection(decodeURIComponent(m[1].replace(/\/+$/, "")));
        return jsonResponse({ count: items.length, items });
      }

      // ---- app detail
      m = path.match(/^\/api\/app\/(.+)$/);
      if (m) {
        const detail = await app(decodeURIComponent(m[1].replace(/\/+$/, "")));
        return jsonResponse(detail);
      }

      // ---- docs / index
      if (path === "/" || path === "/api") {
        return jsonResponse({
          name: "pdalife-api",
          description: "Clean JSON REST API for pdalife.com (Android only)",
          endpoints: {
            "GET /api/catalog/:category?sort=&period=&page=":
              "browse a category (keys: " +
              JSON.stringify([...Object.keys(GAME_CATEGORIES), ...Object.keys(APP_CATEGORIES)]) + ")",
            "GET /api/max-pages/:category": "total pages of a catalog listing",
            "GET /api/search/:query?page=": "search apps & games",
            "GET /api/tag/:tag?page=": "list apps under a tag (e.g. android-online)",
            "GET /api/feed": "homepage sections (New, Updated, Week best, ...)",
            "GET /api/collections": "curated collections",
            "GET /api/collection/:slug": "apps of one collection (e.g. diablo-android-c727.html)",
            "GET /api/app/:slug": "full app detail (e.g. fishing-life-android-a36675.html)",
            "GET /health": "health check",
          },
          notes: [
            "Add ?all_platforms=1 to disable the Android-only filter on listing endpoints.",
            "Download links point to the pdalife /dwn/ interstitial (Turnstile-protected).",
          ],
        });
      }

      return jsonResponse({ error: `No route for ${path}` }, 404);
    } catch (err) {
      if (err instanceof PDALifeError) {
        return jsonResponse({ error: err.message }, err.status);
      }
      return jsonResponse({ error: `Upstream failure: ${err.message}` }, 502);
    }
  },
};
