/**
 * Live integration test for the pdalife Worker logic (run with Node 18+).
 * Usage: node test/run-tests.mjs
 */
import {
  catalog, maxPages, tag, search, feed, collections, collection, app,
  resolveDownload, categorySlug, normalizePath, decodeEntities, PDALifeError,
} from "../src/index.js";

let pass = 0, fail = 0;
function ok(name, cond, extra = "") {
  console.log((cond ? "PASS" : "FAIL"), name, extra);
  cond ? pass++ : fail++;
}

// --- unit: helpers
ok("decodeEntities", decodeEntities("Tom &amp; Jerry &#39;plain&#x27;") === "Tom & Jerry 'plain'");

// --- category slug
ok("categorySlug arcade->arkady", categorySlug("arcade") === "arkady");
let threw = false;
try { categorySlug("bogus"); } catch { threw = true; }
ok("categorySlug bogus throws", threw && true);

// --- normalizePath
ok("normalizePath full URL", normalizePath("https://pdalife.com/x-android-a1.html") === "/x-android-a1.html");
ok("normalizePath slug", normalizePath("x-android-a1") === "/x-android-a1.html");

// --- live: catalog subcategory
const c1 = await catalog("rpg");
ok("catalog rpg", c1.length > 0 && c1.every((i) => i.slug.includes("-android-") &&
   /^[a-z0-9-]+$/.test(i.slug) && !i.slug.includes(".html")),
   `(${c1.length} items)`);

// --- live: sort + pagination
const c2 = await catalog("arcade", { sort: "new", page: 2 });
ok("catalog arcade sort+page", c2.length > 0, `(${c2.length} items)`);

// --- live: period
const c3 = await catalog("arcade", { sort: "popular", period: "month" });
ok("catalog arcade period", c3.length > 0);

// --- live: overviews
const apps = await catalog("apps");
ok("catalog apps overview", apps.length > 20, `(${apps.length} items)`);
const games = await catalog("games");
ok("catalog games overview", games.length > 20, `(${games.length} items)`);

// --- live: search returns slugs usable with /api/app/:slug
const s = await search("fishing");
ok("search", s.length > 0 && s.every((i) => /^[a-z0-9-]+$/.test(i.slug)),
   `(${s.length} items, first slug: ${s[0] && s[0].slug})`);

// --- live: tag
const t = await tag("android-online");
ok("tag", t.length > 0, `(${t.length} items)`);

// --- live: max pages
const mp = await maxPages("arcade");
ok("max_pages", mp > 100, `(=${mp})`);
threw = false;
try { await maxPages("games"); } catch (e) { threw = e instanceof PDALifeError; }
ok("max_pages overview throws", threw);

// --- live: feed
const secs = await feed();
ok("feed sections >= 8", secs.length >= 8, `(${secs.map((x) => x.title).join(", ")})`);
const upd = secs.find((x) => x.title === "Updated");
ok("updated rows have version", upd && upd.items[0].version !== null);

// --- live: collections
const colls = await collections();
ok("collections", colls.length >= 5 && colls[0].slug.includes("-c"), `(${colls.length})`);
const cItems = await collection(colls[0].slug);
ok("collection detail", cItems.length > 0 && cItems.every((i) => i.slug.includes("-android-")),
   `(${cItems.length} items of "${colls[0].title}")`);

// --- live: app detail (full URL input)
const a = await app("https://pdalife.com/fishing-life-android-a36675.html");
ok("app detail fields",
   a.title === "Fishing Life" && a.version === "v0.0.307" && a.score === 7.6 &&
   a.developer === "Nexelon inc." && Object.keys(a.info).length === 4 &&
   a.screenshots.length === 8 && a.versions.length >= 3 &&
   !!a.google_play_url,
   `(score=${a.score}, votes=${a.votes}, versions=${a.versions.length})`);
ok("app developer_url", a.developer_url === "https://pdalife.com/nexelon-inc-d12467.html",
   `(${a.developer_url})`);
ok("app download_url -> mobdisc",
   a.versions[0].download_url === "https://mobdisc.com/dw363a2c70/download.html?lang=en" &&
   a.versions[0].files.length >= 1 && a.versions[0].files[0].size !== null,
   `(${a.versions[0].download_url})`);
ok("app similar", a.similar.length > 0, `(${a.similar.length})`);

// --- live: app detail (slug input, mod game)
const a2 = await app("terraria-android-a5914");
ok("app detail slug + mod", a2.title.startsWith("Terraria") && a2.versions[0].mod !== null,
   `(mod=${a2.versions[0].mod}, size=${a2.versions[0].size})`);

// --- live: search result slug feeds app()
if (s.length && s[0].slug.includes("-android-")) {
  const a3 = await app(s[0].slug);
  ok("search slug -> app detail", !!a3.title && !!a3.url, `(${a3.title})`);
}

// --- live: download resolver
const d = await resolveDownload("fishing-life-android-a36675");
ok("resolveDownload", d.download_url.includes("mobdisc.com/dw") &&
   d.requires_verification === true && d.file !== null && d.file.endsWith(".apk"),
   `(file=${d.file}, size=${d.size})`);
const d2 = await resolveDownload("fishing-life-android-a36675", { version: "v0.0.301" });
ok("resolveDownload by version", d2.version === "v0.0.301" && d2.download_url.includes("mobdisc.com/dwob634d37"),
   `(${d2.download_url})`);
let vNotFound = false;
try { await resolveDownload("fishing-life-android-a36675", { version: "v9.9.9" }); }
catch (e) { vNotFound = e instanceof PDALifeError && e.status === 404; }
ok("resolveDownload unknown version 404", vNotFound);

// --- 404 handling
let notFound = false;
try { await app("/nope-android-a1.html"); } catch (e) {
  notFound = e instanceof PDALifeError && e.status === 404;
}
ok("404 NotFoundError", notFound);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
