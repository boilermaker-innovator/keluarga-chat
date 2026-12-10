// itabs-upload Worker. See ../wrangler.toml for what lives where.
import page from "./upload.html";
import mamasPage from "./mamas.html";
import deployForm from "./deploy.html";
import {
  readDeployBody, checkShop, pageWarnings, upsertVenue, deployUrls,
  isShopSlug, pageKey, testOrderPage,
} from "./deploy.js";
import { shopDetails, printPage } from "./print.js";

const MAX_BYTES = 10 * 1024 * 1024; // the page sends ≤2000px JPEGs, well under this
const TZ = "Australia/Perth";

export default {
  async fetch(request, env) {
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
    const shop = url.pathname.match(/^\/([a-z0-9-]{2,40})(\/|\/test-order|\/print)?$/);
    if (shop && isShopSlug(shop[1]) && (request.method === "GET" || request.method === "HEAD")) {
      if (shop[2] === "/") return Response.redirect(`${url.origin}/${shop[1]}`, 301);
      if (shop[2] === "/test-order") return testOrder(shop[1], env);
      if (shop[2] === "/print") return printPoster(shop[1], url, env);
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

  // Venue first: if D1 fails, nothing has gone live.
  let venue;
  try {
    venue = await upsertVenue(env.ORDERS_DB, shop);
  } catch (e) {
    console.error("venue upsert failed", e);
    return json({ error: "Couldn't register the venue on the staff screen. Nothing was changed on the page." }, 502);
  }
  const existed = await env.IMAGES.head(pageKey(shop.slug));
  const deployedAt = new Date().toISOString();
  await env.IMAGES.put(pageKey(shop.slug), shop.html, {
    httpMetadata: { contentType: "text/html; charset=utf-8" },
    customMetadata: { name: shop.name, phone: shop.phone, deployed_at: deployedAt },
  });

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
  };
  if (venue.staffPin) out.staff_pin = venue.staffPin;
  console.log("deployed", shop.slug, out.page, out.venue, shop.bytes);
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
