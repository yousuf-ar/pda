# PDALife Cloudflare Worker

A JavaScript Cloudflare Workers conversion of the supplied `pdalife.py` client.
It parses PDALife's server-rendered HTML using LinkeDOM and exposes JSON endpoints.

## Install and run

```bash
npm install
npm run dev
```

Deploy:

```bash
npm run deploy
```

## Endpoints

| Endpoint | Purpose | Example |
|---|---|---|
| `GET /` | API information | `/` |
| `GET /categories` | Game and program genre maps | `/categories` |
| `GET /list` | One catalog page | `/list?category=games&sort=new&page=1` |
| `GET /search` | Full-text search | `/search?q=minecraft&page=1` |
| `GET /latest` | Newest Android games | `/latest?page=1` |
| `GET /app` | Full app details | `/app?id=12345` |
| `GET /rss` | Android RSS items | `/rss` |
| `GET /resolve` | Resolve a site's download redirect | `/resolve?url=...&app=...` |

### Listing parameters

- `category`: `games`, `programmy`, or a genre key such as `arcade`, `rpg`, `graphics`.
- `sort`: `popular`, `views`, `new`, `update`, `price-up`, `price-down`, `free`, `discounted`, `expected`.
- `period`: optional `month` or `year`.
- `page`: 1-based page number.

### App lookup

`/app?id=12345` accepts a numeric app ID. `/app?url=https://pdalife.com/example-a12345.html` accepts a PDALife app URL.

### Download resolution

`/resolve` requires both `url` (the download button URL from the app detail response) and `app` (the app URL or ID used as the same-site referer).

## Notes

- The response cache is in-memory and isolate-local. It is not durable and may be cleared when Cloudflare replaces an isolate.
- `CACHE_TTL`, `MAX_RETRIES`, `REQUEST_TIMEOUT`, and `LANGUAGE` are configurable in `wrangler.toml`.
- Requests to PDALife are restricted to HTTPS `pdalife.com` subdomains. This prevents the public `/app` and `/resolve` endpoints from becoming arbitrary URL fetchers.
- The HTML selectors are carried over from the supplied Python implementation. They have not been independently verified against every current PDALife page template.
- A site-side 403, CAPTCHA, or anti-bot challenge cannot be bypassed by this client.
