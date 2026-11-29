# pdalife-api (Cloudflare Worker)

Clean JSON REST API for **pdalife.com** (Android games & apps only), running
on Cloudflare Workers. Zero configuration, no bindings, no secrets — the
Worker fetches and parses pdalife pages on the fly and caches them at the
edge for 10 minutes.

Ported 1:1 from the reference single-file Python API.

## Deploy

```bash
npm install          # installs wrangler
npx wrangler login   # once
npx wrangler deploy  # ships to <name>.<account>.workers.dev
```

Local development:

```bash
npx wrangler dev
# then: curl "http://localhost:8787/api/catalog/rpg"
```

## Endpoints

All endpoints return JSON with CORS enabled (`Access-Control-Allow-Origin: *`).

| Endpoint | Description |
| --- | --- |
| `GET /api/catalog/:category?sort=&period=&page=` | Browse a category |
| `GET /api/max-pages/:category?sort=&period=` | Total pages of a listing |
| `GET /api/search/:query?page=` | Search apps & games |
| `GET /api/tag/:tag?page=` | Apps under a tag slug (e.g. `android-online`) |
| `GET /api/feed` | Homepage sections (New, Rising, Updated, Week best, ...) |
| `GET /api/collections` | Curated collections + preview apps |
| `GET /api/collection/:slug` | Apps of one collection (`diablo-android-c727`) |
| `GET /api/app/:slug` | Full app detail (`fishing-life-android-a36675`) |
| `GET /api/download/:slug?version=&index=` | Resolve a downloadable file: real file name + final download page URL |
| `GET /health` | Health check |
| `GET /` | Endpoint index |

Add `?all_platforms=1` to any listing endpoint to disable the Android-only
filter.

### Catalog categories

Games: `games` (overview), `arcade`, `action`, `fighting`, `horror`,
`adventure`, `rpg`, `racing`, `puzzle`, `strategy`, `sports`, `board`,
`other`.

Apps: `apps` (overview), `graphic-editors`, `supplements`, `books`,
`telephonny` (phone utilities), `system`, `internet`, `navigation`, `office`,
`multimedia`, `live-wallpapers`, `themes`.

Sorts: `popular`, `views`, `new`, `update`, `price-up`, `price-down`.
Periods: `month`, `year`.

> The two overview categories (`games`, `apps`) have no flat list on the
> site itself — their response aggregates the overview sections instead, and
> `sort` / `period` / `page` are ignored there.

### Slugs

Listing endpoints (catalog, search, tag, collections, feed, similar) return
**slugs** instead of full URLs — e.g. `fishing-life-android-a36675` — which
you can pass straight to `/api/app/:slug`, `/api/download/:slug` or
`/api/collection/:slug`. Full URLs and `.html`-suffixed slugs are accepted
too.

### App detail fields

`id`, `slug`, `url`, `title`, `version`, `updated`, `platform`, `category`,
`developer`, `developer_url` (pdalife developer page, e.g.
`https://pdalife.com/nexelon-inc-d12467.html`), `score` (out of 10),
`votes`, `description`, `image`, `screenshots[]`, `info{}` (OS / Internet /
free space / Language), `google_play_url`, `google_play_price`, `versions[]`,
`similar[]`.

Each version carries `version`, `mod`, `date`, `changes`, `download_url`,
`size` and a `files[]` array (one entry per shipped file — apk, game cache,
... — with `label`, `mod`, `size` and its own `download_url`).

## Downloads

`versions[].download_url` points to the **final pre-file page** on
pdalife's file host `mobdisc.com`
(`https://mobdisc.com/dw{hash}/download.html?lang=en` — the same URL the
pdalife `/dwn/{hash}.html` interstitial 301-redirects to; the mapping is
derived locally, no extra round-trip).

The APK bytes themselves are gated by a **Cloudflare Turnstile** check on
mobdisc.com that is *verified server-side by Cloudflare* (POST `/get_key/`
with the token). The challenge silently refuses headless/automated
clients, so **no server-side client — including this Worker — can produce
a truly direct file URL.** What the API provides instead:

- the mobdisc.com download page URL: open it in any normal browser and the
  invisible check passes, then the download starts automatically;
- `GET /api/download/:slug` additionally resolves the **real file name**
  (e.g. `fishing-life-v0-0-307_mod.apk`), size and mod label, with optional
  `?version=v0.0.301` and `?index=` selectors;
- for original (non-mod) apps, `google_play_url` in `/api/app/:slug` is the
  fully direct source.

## Notes

- Relative dates ("41 minute ago") are returned exactly as pdalife shows
  them.
- Pages are cached at the edge for `CACHE_TTL = 600` seconds
  (configurable in `src/index.js`).
- Live integration tests: `node test/run-tests.mjs`.
