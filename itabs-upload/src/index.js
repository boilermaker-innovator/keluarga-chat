// itabs-upload Worker. See ../wrangler.toml for what lives where.
import page from "./upload.html";
import mamasPage from "./mamas.html";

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
    // Shop pages (public ordering pages for iTabs venues).
    if (url.pathname === "/mamas" && request.method === "GET") return shopPage(mamasPage);
    if (url.pathname === "/mamas/") return Response.redirect(`${url.origin}/mamas`, 301);

    if (url.pathname === "/api/check-pin" && request.method === "POST") {
      const bad = await checkPin(request, env);
      return bad || json({ ok: true });
    }
    if (url.pathname === "/api/upload" && request.method === "POST") {
      const bad = await checkPin(request, env);
      if (bad) return bad;
      return upload(request, env);
    }
    return json({ error: "Not found" }, 404);
  },
};

async function checkPin(request, env) {
  if (!env.UPLOAD_PIN) return json({ error: "Upload PIN isn't set on the server yet." }, 503);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const given = request.headers.get("x-upload-pin") || "";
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
