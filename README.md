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
| `GET /api/collection/:slug` | Apps of one collection (`diablo-android-c727.html`) |
| `GET /api/app/:slug` | Full app detail (`fishing-life-android-a36675.html`) |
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

### App detail fields

`id`, `title`, `url`, `version`, `updated`, `platform`, `category`,
`developer`, `developer_url`, `score` (out of 10), `votes`, `description`,
`image`, `screenshots[]`, `info{}` (OS / Internet / free space / Language),
`google_play_url`, `google_play_price`, `versions[]` (version, mod, date,
changes, `download_url`, size), `similar[]`.

## Notes

- Download links point to pdalife's `/dwn/...` interstitial page, which is
  protected by Cloudflare Turnstile — the raw APK URL is not accessible
  without solving the challenge, so the API exposes the interstitial link.
- Relative dates ("41 minute ago") are returned exactly as pdalife shows
  them.
- Pages are cached at the edge for `CACHE_TTL = 600` seconds
  (configurable in `src/index.js`).
