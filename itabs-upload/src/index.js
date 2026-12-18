// itabs-upload Worker. See ../wrangler.toml for what lives where.
import page from "./upload.html";
import mamasPage from "./mamas.html";
import deployForm from "./deploy.html";
import {
  readDeployBody, checkShop, pageWarnings, upsertVenue, deployUrls,
  isShopSlug, pageKey, testOrderPage, SITE,
} from "./deploy.js";
import { shopDetails, printPage } from "./print.js";
import menuInPage from "./menu-in.html";
import statsPage from "./stats.html";
import { scanSource, scanRedirect, shopStats, scannedShops } from "./scans.js";
import { readMenu, imageFromBody, ReadMenuError, READ_MODEL } from "./read-menu.js";
import { menuPhotoFor, tapPage } from "./tap.js";
import {
  runQa, QaError, QA_MODEL, applyFalsePositives, nextFixAttempt, logRun, getRun, sha256, qaReport,
  QA_PROMPT_VERSION, QA_RULES_VERSION,
} from "./qa.js";

const MAX_BYTES = 10 * 1024 * 1024; // the page sends ≤2000px JPEGs, well under this
const TZ = "Australia/Perth";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // images.itabs.co fallback: serve straight from R2 if this Worker is ever
    // put on that hostname instead of the bucket's own custom domain.
    if (url.hostname.startsWith("images.")) return serveImage(url, env);

    if (url.pathname === "/" ) return Response.redirect(`${url.origin}/upload`, 302);
    if (url.pathname === "/upload" && request.method === "GET") {
      return new Response(page, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-robots-tag": "noindex",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (url.pathname === "/deploy" && request.method === "GET") {
      return new Response(deployForm, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-robots-tag": "noindex",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (url.pathname === "/api/deploy" && request.method === "POST") return deploy(request, env);

    // ---- Menu in, ordering page out -------------------------------------------
    // Tracked QR links: count one scan (no personal data), then straight to the shop.
    const scan = url.pathname.match(/^\/s\/([a-z0-9-]{2,40})\/?$/);
    if (scan && isShopSlug(scan[1]) && request.method === "GET") {
      const src = scanSource(url.searchParams.get("src"));
      if (!env.ORDERS_DB) return Response.redirect(`${SITE}/${scan[1]}`, 302);
      return scanRedirect(scan[1], src, today(), env, ctx, SITE);
    }
    if (url.pathname === "/menu-in" && request.method === "GET") return toolPage(menuInPage);
    if (url.pathname === "/stats" && request.method === "GET") return toolPage(statsPage);
    if (url.pathname === "/api/stats" && request.method === "GET") return stats(request, url, env);
    if (url.pathname === "/api/read-menu" && request.method === "POST") return readMenuRoute(request, env);
    if (url.pathname === "/api/qa-report" && request.method === "GET") {
      const bad = await checkPin(request, env, url.searchParams.get("pin") || "");
      if (bad) return bad;
      if (!env.ORDERS_DB) return json({ error: "Orders database (D1) isn't connected." }, 503);
      try {
        return json(await qaReport(env.ORDERS_DB, 7));
      } catch (e) {
        console.error("qa report failed", e);
        return json({ error: "Couldn't read qa_runs. Has migrations/0001_qa_runs.sql been applied?" }, 502);
      }
    }

    if (url.pathname === "/api/check-pin" && request.method === "POST") {
      const bad = await checkPin(request, env);
      return bad || json({ ok: true });
    }
    if (url.pathname === "/api/upload" && request.method === "POST") {
      const bad = await checkPin(request, env);
      if (bad) return bad;
      return upload(request, env);
    }

    // Shop pages (public ordering pages for iTabs venues): /<slug> from R2,
    // put there by /api/deploy. /mamas falls back to the copy bundled here.
    const shop = url.pathname.match(/^\/([a-z0-9-]{2,40})(\/|\/test-order|\/print|\/menu)?$/);
    if (shop && isShopSlug(shop[1]) && (request.method === "GET" || request.method === "HEAD")) {
      if (shop[2] === "/") return Response.redirect(`${url.origin}/${shop[1]}`, 301);
      if (shop[2] === "/test-order") return testOrder(shop[1], env);
      if (shop[2] === "/print") return printPoster(shop[1], url, env);
      if (shop[2] === "/menu") return tapMenu(shop[1], env);
      const deployed = await serveShop(shop[1], request, env);
      if (deployed) return deployed;
      if (shop[1] === "mamas") return shopPage(mamasPage);
    }
    return json({ error: "Not found" }, 404);
  },
};

async function checkPin(request, env, fromBody = "") {
  if (!env.UPLOAD_PIN) return json({ error: "Upload PIN isn't set on the server yet." }, 503);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const given = request.headers.get("x-upload-pin") || fromBody || "";
  if (await sameText(given, env.UPLOAD_PIN)) return null;
  if (env.PIN_LIMITER) {
    const { success } = await env.PIN_LIMITER.limit({ key: ip });
    if (!success) return json({ error: "Too many wrong PINs. Wait a minute and try again." }, 429);
  }
  return json({ error: "Wrong PIN." }, 401);
}

async function sameText(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

async function upload(request, env) {
  if (!env.IMAGES) return json({ error: "Image storage (R2) isn't connected yet." }, 503);
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BYTES) return json({ error: "File too big (10 MB max)." }, 413);

  const body = await request.arrayBuffer();
  if (body.byteLength === 0) return json({ error: "Empty file." }, 400);
  if (body.byteLength > MAX_BYTES) return json({ error: "File too big (10 MB max)." }, 413);
  const b = new Uint8Array(body, 0, 3);
  if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) {
    return json({ error: "Only JPEG uploads are accepted." }, 415);
  }

  const slug = makeSlug(request.headers.get("x-slug") || "");
  let key;
  for (let i = 0; i < 3; i++) {
    key = `${today()}-${slug}-${randomId(6)}.jpg`;
    if (!(await env.IMAGES.head(key))) break;
  }
  await env.IMAGES.put(key, body, {
    httpMetadata: {
      contentType: "image/jpeg",
      cacheControl: "public, max-age=31536000, immutable",
    },
  });
  const base = (env.IMAGE_BASE_URL || "https://images.itabs.co").replace(/\/$/, "");
  return json({ url: `${base}/${key}`, key, bytes: body.byteLength });
}

async function serveImage(url, env) {
  if (!env.IMAGES) return new Response("Not found", { status: 404 });
  const key = decodeURIComponent(url.pathname.slice(1));
  if (!/^[a-z0-9-]+\.jpg$/.test(key)) return new Response("Not found", { status: 404 });
  const obj = await env.IMAGES.get(key);
  if (!obj) return new Response("Not found", { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  return new Response(obj.body, { headers });
}

function makeSlug(raw) {
  let s = decodeURIComponentSafe(raw)
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/, "")          // drop a file extension
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  // Camera-roll names like "img-4821" say nothing; call them "photo".
  if (!s || /^(img|image|dsc|pxl|photo)?-?\d*(-\d+)*$/.test(s)) s = "photo";
  return s;
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function today() {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function randomId(n) {
  const chars = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (x) => chars[x % chars.length]).join("");
}

// POST /api/deploy: see deploy.js for the fields.
//
// After the fields check out and before anything is written, the page goes
// through QA (qa.js):
//   blockers         -> 422, nothing pushed, report + qa_run_id back to the form
//   warnings only    -> published, report shown with the links
//   clean            -> published as before
//   QA call failed   -> 503 { error: "QA unavailable" }; re-send with qa_override=1 to publish anyway
//   no ANTHROPIC_API_KEY secret -> published without QA, with a warning saying so
// Every attempt is a row in qa_runs.
async function deploy(request, env) {
  if (!env.IMAGES) return json({ error: "Page storage (R2) isn't connected." }, 503);
  if (!env.ORDERS_DB) return json({ error: "Orders database (D1) isn't connected." }, 503);
  const read = await readDeployBody(request);
  // A body we can't read still counts as a PIN attempt, so it can't dodge the limit.
  const bad = await checkPin(request, env, read.fields ? read.fields.pin : "");
  if (bad) return bad;
  if (read.error) return json({ error: read.error }, read.status);

  const checked = checkShop(read.fields);
  if (checked.error) return json({ error: checked.error }, 400);
  const shop = checked.shop;
  const f = read.fields;
  const db = env.ORDERS_DB;

  const run = {
    id: crypto.randomUUID(),
    shop_slug: shop.slug,
    timestamp: new Date().toISOString(),
    mode: shop.mode,
    html_sha256: await sha256(shop.html),
  };
  const qaOut = (extra = {}) => ({
    run_id: run.id, mode: shop.mode, blockers: run.blockers || [], warnings: run.warnings || [],
    fix_attempt: run.fix_attempt, model: run.model || null, duration_ms: run.duration_ms ?? null,
    input_tokens: run.input_tokens ?? null, output_tokens: run.output_tokens ?? null, cost_usd: run.cost_usd ?? null,
    prompt_version: QA_PROMPT_VERSION, rules_version: QA_RULES_VERSION, ...extra,
  });
  // Logging never stops a deploy, but a missing table is loud in the Worker logs.
  const log = async (r) => { try { await logRun(db, r); } catch (e) { console.error("qa_runs insert failed", e); } };
  let attempt = 1;
  try { attempt = await nextFixAttempt(db, shop.slug); } catch (e) { console.error("qa_runs read failed", e); }

  // 1. Re-submit of a blocked run with some blockers marked as false positives.
  if (f.qa_run_id) {
    let fps;
    try { fps = JSON.parse(f.false_positives || "[]"); } catch { return json({ error: "false_positives must be JSON." }, 400); }
    let prev;
    try { prev = await getRun(db, f.qa_run_id); } catch (e) { console.error(e); }
    if (!prev || prev.shop_slug !== shop.slug || prev.result !== "blocked") {
      return json({ error: "That QA report wasn't found for this shop. Deploy again to re-run QA." }, 409);
    }
    if (prev.html_sha256 !== run.html_sha256) {
      return json({ error: "The page changed since that QA report. Deploy again to re-run QA on the new page." }, 409);
    }
    if (Date.now() - Date.parse(prev.timestamp) > 24 * 3600 * 1000) {
      return json({ error: "That QA report is over a day old. Deploy again to re-run QA." }, 409);
    }
    const after = applyFalsePositives(prev.blockers, prev.warnings, fps);
    // Each mark is logged on the blocked run straight away, published or not.
    try {
      await db.prepare("UPDATE qa_runs SET false_positives = ? WHERE id = ?").bind(JSON.stringify(after.false_positives), prev.id).run();
    } catch (e) { console.error("qa_runs fp update failed", e); }
    Object.assign(run, { id: prev.id, mode: prev.mode, blockers: after.blockers, warnings: after.warnings, fix_attempt: prev.fix_attempt });
    if (after.blockers.length) {
      return json({ error: "QA found blockers. Nothing was published.", qa_blocked: true, qa: qaOut({ false_positives: after.false_positives, reused: true }) }, 422);
    }
    Object.assign(run, {
      id: crypto.randomUUID(), result: "false_positive_override", qa_status: "reused",
      false_positives: after.false_positives, warnings_acknowledged: true, model: prev.model,
    });
    return publishShop(env, shop, run, log, qaOut({ false_positives: after.false_positives, reused: true }));
  }

  // 2. "Override & deploy" after QA was unavailable.
  if (f.qa_override === "1" || f.qa_override === "true") {
    Object.assign(run, { result: "overridden", qa_status: "override", fix_attempt: attempt });
    return publishShop(env, shop, run, log, qaOut({ skipped: true, notice: "Published without QA (override)." }));
  }

  // 3. No key yet: QA is off, the deploy works as it did before QA existed.
  if (!env.ANTHROPIC_API_KEY) {
    Object.assign(run, { result: "published", qa_status: "skipped_no_key", fix_attempt: attempt });
    return publishShop(env, shop, run, log, qaOut({
      skipped: true,
      notice: "QA is OFF: the ANTHROPIC_API_KEY secret isn't set on the itabs-upload Worker, so this page was published without a QA check.",
    }));
  }

  // 4. QA.
  run.fix_attempt = attempt;
  let qa;
  try {
    qa = await runQa(env, shop.html, shop.mode);
  } catch (e) {
    const msg = e instanceof QaError ? e.message : "QA failed: " + (e && e.message);
    if (!(e instanceof QaError)) console.error("qa crashed", e);
    Object.assign(run, { result: "qa_unavailable", qa_status: "unavailable", error: msg, model: QA_MODEL, ...(e && e.usage) });
    await log(run);
    console.log("qa unavailable", shop.slug, msg);
    return json({ error: "QA unavailable", qa_unavailable: true, detail: msg, qa: qaOut() }, 503);
  }
  Object.assign(run, {
    blockers: qa.blockers, warnings: qa.warnings, model: qa.model, duration_ms: qa.duration_ms,
    input_tokens: qa.input_tokens, output_tokens: qa.output_tokens, cost_usd: qa.cost_usd, qa_status: "ok",
  });
  console.log("qa", shop.slug, shop.mode, `${qa.blockers.length} blockers, ${qa.warnings.length} warnings`,
    `${qa.duration_ms}ms`, `${qa.input_tokens}+${qa.output_tokens} tok`, `$${qa.cost_usd}`);

  if (qa.blockers.length) {
    run.result = "blocked";
    await log(run);
    return json({ error: "QA found blockers. Nothing was published.", qa_blocked: true, qa: qaOut() }, 422);
  }
  Object.assign(run, { result: "published", warnings_acknowledged: qa.warnings.length > 0 });
  return publishShop(env, shop, run, log, qaOut());
}

// The deploy as it was before QA: venue in D1, then the page in R2.
async function publishShop(env, shop, run, log, qa) {
  // Venue first: if D1 fails, nothing has gone live.
  let venue;
  try {
    venue = await upsertVenue(env.ORDERS_DB, shop);
  } catch (e) {
    console.error("venue upsert failed", e);
    return json({ error: "Couldn't register the venue on the staff screen. Nothing was changed on the page.", qa }, 502);
  }
  const existed = await env.IMAGES.head(pageKey(shop.slug));
  const deployedAt = new Date().toISOString();
  await env.IMAGES.put(pageKey(shop.slug), shop.html, {
    httpMetadata: { contentType: "text/html; charset=utf-8" },
    customMetadata: { name: shop.name, phone: shop.phone, deployed_at: deployedAt },
  });
  await log(run);

  const out = {
    ...deployUrls(shop.slug),
    slug: shop.slug,
    name: shop.name,
    phone: shop.phone,
    page: existed ? "updated" : "created",
    venue: venue.created ? "created" : "updated",
    bytes: shop.bytes,
    deployed_at: deployedAt,
    warnings: pageWarnings(shop),
    qa,
  };
  if (venue.staffPin) out.staff_pin = venue.staffPin;
  console.log("deployed", shop.slug, out.page, out.venue, shop.bytes, run.result);
  return json(out, existed ? 200 : 201);
}

async function serveShop(slug, request, env) {
  if (!env.IMAGES) return null;
  const obj = await env.IMAGES.get(pageKey(slug), { onlyIf: request.headers });
  if (!obj) return null;
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    // Always revalidate, so a re-deploy shows up on the next load.
    "cache-control": "no-cache",
    "etag": obj.httpEtag,
    "x-robots-tag": "noindex",
  });
  // onlyIf matched the browser's ETag: nothing changed since its last load.
  if (!("body" in obj)) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : obj.body, { headers });
}

async function testOrder(slug, env) {
  const obj = env.IMAGES ? await env.IMAGES.head(pageKey(slug)) : null;
  if (!obj) return json({ error: "No deployed page at /" + slug }, 404);
  return new Response(testOrderPage(slug, obj.customMetadata.name || slug), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

// GET /<slug>/print[?size=a5]: the QR poster. Public, like the shop page.
async function printPoster(slug, url, env) {
  const shop = await shopDetails(slug, env);
  if (!shop) return json({ error: "No shop registered at /" + slug }, 404);
  const size = url.searchParams.get("size") === "a5" ? "a5" : "a4";
  return new Response(printPage(slug, shop, size), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-robots-tag": "noindex" },
  });
}

function shopPage(html) {
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-robots-tag": "noindex",
    },
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

// ---- Menu in, ordering page out ----------------------------------------------------

function toolPage(html) {
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      "referrer-policy": "no-referrer",
    },
  });
}

// GET /api/stats            -> { shops: [{ shop, total, last_day }] }
// GET /api/stats?shop=slug  -> scans this week, total, split by source
async function stats(request, url, env) {
  const bad = await checkPin(request, env);
  if (bad) return bad;
  if (!env.ORDERS_DB) return json({ error: "Orders database (D1) isn't connected." }, 503);
  const shop = (url.searchParams.get("shop") || "").trim().toLowerCase();
  try {
    if (!shop) return json({ shops: await scannedShops(env.ORDERS_DB) });
    if (!isShopSlug(shop)) return json({ error: "That isn't a shop slug." }, 400);
    const out = await shopStats(env.ORDERS_DB, shop, today());
    const page = env.IMAGES ? await env.IMAGES.head(pageKey(shop)) : null;
    out.name = (page && page.customMetadata && page.customMetadata.name) || null;
    return json(out);
  } catch (e) {
    console.error("stats failed", e);
    return json({ error: "Couldn't read scans. Has migrations/0002_scans.sql been applied?" }, 502);
  }
}

// POST /api/read-menu: see read-menu.js.
async function readMenuRoute(request, env) {
  const bad = await checkPin(request, env);
  if (bad) return bad;
  if (!env.ANTHROPIC_API_KEY) return json({ error: "ANTHROPIC_API_KEY isn't set on the Worker." }, 503);
  if (Number(request.headers.get("content-length") || 0) > 8 * 1024 * 1024) return json({ error: "Photo too big (5 MB max)." }, 413);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON: { image_url } or { image_base64, media_type }." }, 400); }
  if (!body || typeof body !== "object") return json({ error: "Bad JSON." }, 400);
  try {
    const image = await imageFromBody(body, env);
    const { menu, usage } = await readMenu(env, image);
    const items = menu.sections.reduce((n, s) => n + s.items.length, 0);
    const flagged = menu.sections.reduce((n, s) => n + s.items.filter((i) => i.status !== "ok").length, 0);
    console.log("read-menu", `${items} items, ${flagged} flagged`, `${usage.duration_ms}ms`,
      `${usage.input_tokens}+${usage.output_tokens} tok`, `$${usage.cost_usd}`, usage.model);
    return json({ menu, usage, image_bytes: image.bytes });
  } catch (e) {
    if (e instanceof ReadMenuError) {
      console.log("read-menu failed", e.status, e.message);
      return json({ error: e.message, usage: e.usage || { model: READ_MODEL } }, e.status);
    }
    console.error("read-menu crashed", e);
    return json({ error: "Menu read failed: " + (e && e.message) }, 500);
  }
}

// GET /<slug>/menu: tap-anywhere menu picture (tap.js). Public, like the shop page.
async function tapMenu(slug, env) {
  const shop = await menuPhotoFor(slug, env);
  if (!shop) return json({ error: "No menu picture for /" + slug }, 404);
  return new Response(tapPage(slug, shop), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-robots-tag": "noindex" },
  });
}
