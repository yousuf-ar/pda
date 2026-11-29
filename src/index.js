import { parseHTML, DOMParser } from "linkedom";

const BASE = "https://pdalife.com";
const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const GAMES = "games";
const PROGRAMS = "programmy";

const GAME_GENRES = Object.freeze({
  arcade: "arkady",
  action: "action",
  fighting: "fighting",
  horror: "horror",
  adventure: "adventure",
  rpg: "rpg",
  racing: "racing",
  puzzle: "golovolomki",
  strategy: "strategii",
  sports: "sportivnye",
  simulators: "simulators1",
  board: "nastolnye",
  other: "drugie",
});

const PROGRAM_GENRES = Object.freeze({
  graphics: "graphic-editors",
  supplements: "supplements",
  books: "books",
  phone: "telefonnaja-chast",
  system: "sistemnye",
  internet: "internet-i-set",
  navigation: "navigacija",
  office: "ofisnye",
  multimedia: "multimedia",
  other: "drugie2",
  "live-wallpaper": "zgivye-oboi",
  themes: "themes",
});

const SORTS = Object.freeze([
  "popular",
  "views",
  "new",
  "update",
  "price-up",
  "price-down",
  "free",
  "discounted",
  "expected",
]);

const PERIODS = Object.freeze(["month", "year"]);
const APP_ID_RE = /-a(\d+)\.html(?:[?#].*)?$/i;
const JS_REDIRECT_RE = /location(?:\.href)?\s*=\s*["']([^"']+)["']/i;

// Worker isolates may be reused across requests. This cache is isolate-local,
// not durable storage; a cold isolate starts with an empty cache.
const RESPONSE_CACHE = new Map();
const MAX_CACHE_ENTRIES = 500;

class PDALifeError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "PDALifeError";
    this.status = status;
  }
}

class NotFoundError extends PDALifeError {
  constructor(message) {
    super(message, 404);
    this.name = "NotFoundError";
  }
}

class ParseError extends PDALifeError {
  constructor(message) {
    super(message, 502);
    this.name = "ParseError";
  }
}

class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = "InputError";
    this.status = 400;
  }
}

function abs(href) {
  if (!href) return null;
  try {
    return new URL(href, `${BASE}/`).href;
  } catch {
    return null;
  }
}

function text(node, fallback = null) {
  if (!node) return fallback;
  const value = (node.textContent || "").replace(/\s+/g, " ").trim();
  return value || fallback;
}

function num(value) {
  if (value == null || value === "") return null;
  const match = String(value).match(/\d+(?:[.,]\d+)?/);
  return match ? Number(match[0].replace(",", ".")) : null;
}

function int(value) {
  if (value == null || value === "") return null;
  const match = String(value).replace(/\s/g, "").match(/\d+/);
  return match ? Number.parseInt(match[0], 10) : null;
}

function selectOne(root, selector) {
  return root?.querySelector(selector) || null;
}

function selectAll(root, selector) {
  return [...(root?.querySelectorAll(selector) || [])];
}

function htmlDocument(html) {
  return parseHTML(html).document;
}

function xmlDocument(xml) {
  return new DOMParser().parseFromString(xml, "text/xml");
}

function assertPDALifeURL(value, label = "URL") {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new InputError(`${label} is not a valid URL`);
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || !(host === "pdalife.com" || host.endsWith(".pdalife.com"))) {
    throw new InputError(`${label} must be an HTTPS pdalife.com URL`);
  }
  return parsed.href;
}

function appIdFromURL(url) {
  const match = String(url).match(APP_ID_RE);
  return match ? Number(match[1]) : 0;
}

function requiredParam(params, key) {
  const value = params.get(key);
  if (value == null || !value.trim()) {
    throw new InputError(`Missing ${key} parameter`);
  }
  return value.trim();
}

function integerParam(params, key, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = params.get(key);
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new InputError(`${key} must be an integer from ${min} to ${max}`);
  }
  return value;
}

class PDALife {
  constructor(options = {}) {
    this.language = options.language || "en";
    this.timeout = options.timeout ?? 20_000;
    this.cacheTTL = options.cacheTTL ?? 120;
    this.retries = options.retries ?? 3;
  }

  async fetch(pathOrURL, options = {}) {
    const url = new URL(pathOrURL, `${BASE}/`).href;
    assertPDALifeURL(url, "Request URL");

    const {
      referer = null,
      cache = true,
      method = "GET",
      body = undefined,
      headers: extraHeaders = {},
    } = options;

    const cacheKey = `${this.language}:${url}`;
    if (cache && method === "GET") {
      const hit = RESPONSE_CACHE.get(cacheKey);
      if (hit && Date.now() - hit.timestamp < this.cacheTTL * 1000) {
        // Refresh insertion order to approximate an LRU cache.
        RESPONSE_CACHE.delete(cacheKey);
        RESPONSE_CACHE.set(cacheKey, hit);
        return hit.body;
      }
      if (hit) RESPONSE_CACHE.delete(cacheKey);
    }

    const headers = new Headers({
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      "Accept-Language": `${this.language},en;q=0.7`,
    });
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
    if (referer) headers.set("Referer", assertPDALifeURL(referer, "Referer"));

    let lastError;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort("Request timed out"), this.timeout);

      try {
        const response = await fetch(url, {
          method,
          headers,
          body,
          redirect: "follow",
          signal: controller.signal,
        });

        if (response.status === 404) throw new NotFoundError(`404 for ${url}`);
        if (response.status === 403) {
          throw new PDALifeError(`403 for ${url} (the site refused the request)`, 403);
        }

        if ([429, 500, 502, 503, 504].includes(response.status) && attempt < this.retries) {
          await response.body?.cancel();
          await new Promise(resolve => setTimeout(resolve, 600 * (2 ** attempt)));
          continue;
        }
        if (!response.ok) {
          throw new PDALifeError(`HTTP ${response.status} for ${url}`, response.status);
        }

        const result = await response.text();
        if (cache && method === "GET") {
          RESPONSE_CACHE.set(cacheKey, { timestamp: Date.now(), body: result });
          while (RESPONSE_CACHE.size > MAX_CACHE_ENTRIES) {
            const oldestKey = RESPONSE_CACHE.keys().next().value;
            RESPONSE_CACHE.delete(oldestKey);
          }
        }
        return result;
      } catch (error) {
        lastError = error;
        if (error instanceof PDALifeError) {
          const retryable = [429, 500, 502, 503, 504].includes(error.status);
          if (!retryable || attempt >= this.retries) throw error;
        } else if (attempt >= this.retries) {
          break;
        }

        if (attempt < this.retries) {
          await new Promise(resolve => setTimeout(resolve, 600 * (2 ** attempt)));
        }
      } finally {
        clearTimeout(timer);
      }
    }

    throw new PDALifeError(`Request failed: ${lastError?.message || url}`);
  }

  async soup(path, options = {}) {
    return htmlDocument(await this.fetch(path, options));
  }

  categories() {
    return {
      games: { ...GAME_GENRES },
      programs: { ...PROGRAM_GENRES },
    };
  }

  categoryPath(category) {
    if (category === GAMES || category === PROGRAMS) {
      return `/android/${category}/`;
    }
    const merged = { ...GAME_GENRES, ...PROGRAM_GENRES };
    const key = String(category).trim().toLowerCase();
    return `/android/${merged[key] || key}/`;
  }

  listingPath(category = GAMES, { sort = "new", period = null, page = 1 } = {}) {
    if (!SORTS.includes(sort)) {
      throw new InputError(`sort must be one of: ${SORTS.join(", ")}`);
    }
    if (period && !PERIODS.includes(period)) {
      throw new InputError(`period must be one of: ${PERIODS.join(", ")} or null`);
    }
    if (!Number.isSafeInteger(page) || page < 1) {
      throw new InputError("page must be a positive integer");
    }

    let path = `${this.categoryPath(category).replace(/\/$/, "")}/sort-by/${sort}/`;
    if (period) path += `period/${period}/`;
    if (page > 1) path += `page-${page}/`;
    return path;
  }

  async listApps(category = GAMES, options = {}) {
    const page = options.page ?? 1;
    const path = this.listingPath(category, { ...options, page });
    return this.parseListing(await this.soup(path), path, page);
  }

  async *iterApps(category = GAMES, options = {}) {
    const {
      sort = "new",
      period = null,
      startPage = 1,
      maxPages = Infinity,
    } = options;
    if (!Number.isSafeInteger(startPage) || startPage < 1) {
      throw new InputError("startPage must be a positive integer");
    }
    if (!(maxPages === Infinity || (Number.isSafeInteger(maxPages) && maxPages >= 1))) {
      throw new InputError("maxPages must be a positive integer");
    }

    let page = startPage;
    while (true) {
      const result = await this.listApps(category, { sort, period, page });
      for (const app of result.apps) yield app;
      if (page >= result.max_page || page - startPage + 1 >= maxPages) return;
      page++;
    }
  }

  async search(query, { page = 1 } = {}) {
    const cleanQuery = String(query ?? "").trim();
    if (!cleanQuery) throw new InputError("query is empty");
    if (!Number.isSafeInteger(page) || page < 1) {
      throw new InputError("page must be a positive integer");
    }
    let path = `/search/${encodeURIComponent(cleanQuery)}/`;
    if (page > 1) path += `page-${page}/`;
    return this.parseListing(await this.soup(path), path, page);
  }

  async latest({ page = 1 } = {}) {
    return this.listApps(GAMES, { sort: "new", page });
  }

  async rss() {
    const xml = await this.fetch("/rss/android/");
    const doc = xmlDocument(xml);
    return selectAll(doc, "item").map(item => ({
      title: text(selectOne(item, "title"), ""),
      link: text(selectOne(item, "link"), ""),
      description: text(selectOne(item, "description"), ""),
      pub_date: text(selectOne(item, "pubDate"), ""),
    }));
  }

  appURL(app) {
    const value = String(app);
    if (/^\d+$/.test(value)) return `${BASE}/app/${value}`;
    if (/^https?:\/\//i.test(value)) return assertPDALifeURL(value, "App URL");
    if (value.endsWith(".html")) return abs(value);
    throw new InputError("Pass an app ID or a pdalife.com URL ending in .html");
  }

  async getApp(app) {
    let url = this.appURL(app);
    if (url.endsWith(`/app/${String(app)}`)) {
      const hits = (await this.search(String(app))).apps;
      if (!hits.length) throw new NotFoundError(`No app for ID ${app}`);
      url = hits[0].url;
    }
    return this.parseDetail(await this.soup(url), url);
  }

  async resolveDownload(link, app) {
    const downloadURL = assertPDALifeURL(link?.url, "Download URL");
    const referer = typeof app === "object" && app?.url ? app.url : this.appURL(app);
    try {
      const page = await this.fetch(downloadURL, { referer, cache: false });
      const soup = htmlDocument(page);

      for (const selector of [
        "a#download[href]",
        "a[href$='.apk']",
        "a[href$='.zip']",
        "a[href$='.obb']",
      ]) {
        const node = selectOne(soup, selector);
        const href = node?.getAttribute("href");
        if (href) return abs(href) || downloadURL;
      }

      const meta = selectOne(soup, 'meta[http-equiv="refresh"]');
      if (meta) {
        const content = meta.getAttribute("content") || "";
        const match = content.match(/url\s*=\s*["']?([^"';]+)/i);
        if (match) return abs(match[1].trim()) || downloadURL;
      }

      const match = page.match(JS_REDIRECT_RE);
      if (match) return abs(match[1]) || downloadURL;
      return downloadURL;
    } catch (error) {
      if (error instanceof InputError) throw error;
      return downloadURL;
    }
  }

  parseListing(soup, path, page) {
    const apps = selectAll(soup, "ul.catalog-list li.catalog-item").map(row => this.parseRow(row));
    const more = selectOne(soup, ".js-load_more");
    const maxPage = int(more?.getAttribute("data-max_page")) ?? page;
    return {
      apps,
      page,
      max_page: Math.max(maxPage, page),
      path,
    };
  }

  parseRow(row) {
    const link =
      selectOne(row, ".catalog-item__title a[href]") ||
      selectOne(row, ".catalog-item__poster a[href]");
    if (!link) throw new ParseError("Listing row without a link");

    const href = link.getAttribute("href");
    const title =
      text(selectOne(row, ".catalog-item__title"), "") || text(link, "");
    const poster = selectOne(row, ".catalog-item__poster img");

    let platform = "android";
    if (selectOne(row, ".color-ios")) platform = "ios";
    else if (selectOne(row, ".color-psp")) platform = "psp";

    const prices = selectAll(row, ".catalog-item__prices .slim-app__price-bubble");
    return {
      id: int(row.getAttribute("data-id")) ?? 0,
      title: title.trim(),
      url: abs(href) || href,
      poster: abs(poster?.getAttribute("src")),
      version: text(selectOne(row, ".category-app-row__version-text")),
      rating: num(text(selectOne(row, ".rating-circle"))),
      genre: text(selectOne(row, ".catalog-item__genre-button")),
      description: text(selectOne(row, ".catalog-item__description")),
      added: text(selectOne(row, ".catalog-item__date")),
      updated: selectOne(row, ".category-app-row__updated") !== null,
      price: prices.length ? text(prices[prices.length - 1]) : null,
      platform,
    };
  }

  parseDetail(soup, url) {
    const titleNode = selectOne(soup, "h1.publication-title");
    if (!titleNode) throw new ParseError(`Not an app page: ${url}`);

    const facts = {};
    for (const row of selectAll(soup, "dl.game-information-facts div")) {
      const key = text(selectOne(row, "dt"), "").toLowerCase().replace(/:$/, "");
      facts[key] = text(selectOne(row, "dd"), "");
    }

    const downloads = [];
    for (const block of selectAll(soup, "div.game-download-version")) {
      const kindTitle = text(selectOne(block, ".accordion-title"), "Original");
      const version = text(selectOne(block, ".accordion-title strong"));

      for (const item of selectAll(block, ".game-versions__downloads-list li")) {
        const anchor = selectOne(item, "a[href]");
        if (!anchor) continue;
        const href = anchor.getAttribute("href");
        downloads.push({
          url: abs(href) || href,
          version,
          label: text(selectOne(item, ".game-versions__downloads-label"), "Download apk") || "Download apk",
          size: text(selectOne(item, ".game-versions__downloads-size")),
          kind: kindTitle.replace(version || "", "").trim() || "Original",
          version_id: int(item.getAttribute("data-version_id")),
        });
      }
    }

    const similar = [];
    for (const item of selectAll(soup, ".game-related-refresh .slim-app__item a.slim-app__link[href]")) {
      const href = item.getAttribute("href");
      if (!href) continue;
      const img = selectOne(item, "img[src]");
      similar.push({
        id: appIdFromURL(href),
        title: text(item, ""),
        url: abs(href) || href,
        poster: abs(img?.getAttribute("src")),
        version: null,
        rating: null,
        genre: null,
        description: null,
        added: null,
        updated: false,
        price: null,
        platform: "android",
      });
    }

    const votesText = text(selectOne(soup, ".game-hero-votes-full"), "");
    const ratingText = text(selectOne(soup, ".game-hero-rating strong"), "");
    const store = selectOne(soup, "a.game-store-link[href]");
    const developer = selectOne(soup, ".game-short__item_type_dev a");
    const poster = selectOne(soup, ".game__poster-picture");
    const shortVersion = text(selectOne(soup, ".game-short__item_type_version"), "");

    return {
      id: int(selectOne(soup, "[data-app_id]")?.getAttribute("data-app_id")) ?? appIdFromURL(url),
      title: text(titleNode, ""),
      url,
      version:
        text(selectOne(soup, ".game-hero-meta__version")) ||
        (shortVersion.split(" Updated")[0].trim() || null),
      updated: text(selectOne(soup, ".game-hero-meta__updated .game-short__control")),
      category: text(selectOne(soup, "[itemprop='applicationCategory']")),
      developer: text(developer),
      developer_url: abs(developer?.getAttribute("href")),
      os: facts.os || null,
      internet: facts.internet || null,
      free_space: facts["requires free space"] || null,
      languages: facts.language || null,
      rating: num(ratingText.split("/")[0]),
      votes: int(votesText),
      price: text(selectOne(soup, ".game-store-link__price")),
      play_store_url: store?.getAttribute("href") || null,
      description: text(selectOne(soup, "#game-description"), ""),
      poster: abs(poster?.getAttribute("src")),
      screenshots: selectAll(soup, "a.mfp-image[href]")
        .map(anchor => abs(anchor.getAttribute("href")))
        .filter(Boolean),
      tags: selectAll(soup, "a.game-tag")
        .map(anchor => text(anchor))
        .filter(Boolean)
        .map(tag => tag.replace(/^#|#$/g, "")),
      downloads,
      similar,
    };
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Cache-Control": "no-store",
    },
  });
}

function handleError(error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return json({
    error: error?.name || "Error",
    message: error?.message || "Unknown error",
  }, status);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const api = new PDALife({
      language: env.LANGUAGE || "en",
      cacheTTL: Number(env.CACHE_TTL ?? 120),
      timeout: Number(env.REQUEST_TIMEOUT ?? 20_000),
      retries: Number(env.MAX_RETRIES ?? 3),
    });

    try {
      if (path === "/") {
        return json({
          name: "PDALife API",
          version: "1.0.0",
          source: BASE,
          endpoints: {
            categories: "/categories",
            list: "/list?category=games&sort=new&page=1",
            search: "/search?q=minecraft&page=1",
            latest: "/latest?page=1",
            app: "/app?id=12345",
            rss: "/rss",
            resolve: "/resolve?url=DOWNLOAD_URL&app=APP_URL",
          },
        });
      }

      if (path === "/categories") return json(api.categories());

      if (path === "/list") {
        const category = url.searchParams.get("category") || GAMES;
        const sort = url.searchParams.get("sort") || "new";
        const period = url.searchParams.get("period") || null;
        const page = integerParam(url.searchParams, "page", 1);
        return json(await api.listApps(category, { sort, period, page }));
      }

      if (path === "/search") {
        const query = requiredParam(url.searchParams, "q");
        const page = integerParam(url.searchParams, "page", 1);
        return json(await api.search(query, { page }));
      }

      if (path === "/latest") {
        const page = integerParam(url.searchParams, "page", 1);
        return json(await api.latest({ page }));
      }

      if (path === "/app") {
        const app = url.searchParams.get("id") || url.searchParams.get("url");
        if (!app) throw new InputError("Missing id or url parameter");
        return json(await api.getApp(app));
      }

      if (path === "/rss") return json(await api.rss());

      if (path === "/resolve") {
        const downloadURL = requiredParam(url.searchParams, "url");
        const app = requiredParam(url.searchParams, "app");
        const resolved = await api.resolveDownload({ url: downloadURL }, app);
        return json({ original: downloadURL, resolved });
      }

      return json({ error: "Endpoint not found" }, 404);
    } catch (error) {
      return handleError(error);
    }
  },
};

export { PDALife, PDALifeError, NotFoundError, ParseError, InputError };
