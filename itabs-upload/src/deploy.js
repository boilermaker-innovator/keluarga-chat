// Shop page deploys for click.itabs.co.
//
//   POST /api/deploy   PIN-gated (same UPLOAD_PIN as /upload). One call puts a
//                      finished shop page live at click.itabs.co/<slug> and
//                      registers <slug> as a venue on the orders.itabs.co staff
//                      screen. Re-deploying a slug overwrites the page.
//   GET  /<slug>       the deployed page (from R2: pages/<slug>.html)
//   GET  /<slug>/test-order   one button that sends a $0 ITX- test order
//   GET  /<slug>/print        printable QR poster (A4; ?size=a5 for a counter card)
//
// Body: multipart/form-data (what the /deploy form and curl -F send) or JSON.
//   pin        the upload PIN (or header x-upload-pin)
//   slug       e.g. "troys-meats": the page address AND the venue id orders use
//   name       e.g. "Troy's Meats": shown on the staff screen
//   phone      the shop phone (the "Sorry, please call" line in the page)
//   html       the page: a file field, or text
//   staff_pin  optional, 4-12 digits: sets the staff screen PIN. Without it a
//              new venue gets a random 6-digit PIN and an existing one keeps its PIN.
//   mode       "live" (default) or "demo": which DEMO-label rule QA applies
//   qa_override      "1": publish without QA (the form's "Override & deploy" when QA is unavailable)
//   qa_run_id        with false_positives: re-submit a blocked run without a new QA call
//   false_positives  JSON [{ "index": <blocker index in that run>, "reason": "one line" }]

export const SITE = "https://click.itabs.co";
const ORDERS = "https://orders.itabs.co";
const MAX_HTML = 5 * 1024 * 1024;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Paths this Worker already uses, or might: never a shop.
const RESERVED = new Set(["upload", "deploy", "api", "images", "admin", "v", "static", "assets", "test-order", "print", "stats", "menu-in"]);

// Body fields. mode, qa_override, qa_run_id and false_positives drive the QA step (see qa.js).
const FIELDS = ["pin", "slug", "name", "phone", "staff_pin", "html", "mode", "qa_override", "qa_run_id", "false_positives"];

export const pageKey = (slug) => `pages/${slug}.html`;

export function isShopSlug(s) {
  return typeof s === "string" && s.length >= 2 && s.length <= 40 && SLUG_RE.test(s) && !RESERVED.has(s);
}

// Reads the body into plain strings. Returns { fields } or { error, status }.
export async function readDeployBody(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_HTML + 64 * 1024) return { error: "Page too big (5 MB max).", status: 413 };
  const type = (request.headers.get("content-type") || "").toLowerCase();
  const f = {};
  try {
    if (type.startsWith("multipart/form-data") || type.startsWith("application/x-www-form-urlencoded")) {
      const form = await request.formData();
      for (const k of FIELDS) {
        const v = form.get(k);
        if (v == null) continue;
        f[k] = typeof v === "string" ? v : await v.text();
      }
      // Also accept the file under any other field name (e.g. -F file=@page.html).
      if (!f.html) {
        for (const [, v] of form) if (v && typeof v !== "string") { f.html = await v.text(); break; }
      }
    } else if (type.startsWith("application/json")) {
      const body = await request.json();
      if (!body || typeof body !== "object") return { error: "Bad JSON.", status: 400 };
      for (const k of FIELDS) {
        if (body[k] != null) f[k] = typeof body[k] === "object" ? JSON.stringify(body[k]) : String(body[k]);
      }
    } else {
      return { error: "Send multipart/form-data or JSON.", status: 415 };
    }
  } catch {
    return { error: "Couldn't read the upload.", status: 400 };
  }
  return { fields: f };
}

// Checks the (already PIN-checked) fields. Returns { shop } or { error }.
export function checkShop(f) {
  const slug = (f.slug || "").trim().toLowerCase();
  const name = (f.name || "").trim().replace(/\s+/g, " ");
  const phone = (f.phone || "").trim().replace(/\s+/g, " ");
  const staffPin = (f.staff_pin || "").trim();
  const html = f.html || "";

  if (!isShopSlug(slug)) {
    return { error: "Slug must be 2-40 lowercase letters, numbers and single dashes (e.g. troys-meats), and not " + [...RESERVED].join("/") + "." };
  }
  if (!name || name.length > 80) return { error: "Shop name is required (80 characters max)." };
  if (!/^[0-9+() -]{6,20}$/.test(phone) || (phone.match(/\d/g) || []).length < 6) {
    return { error: "Shop phone is required, e.g. 08 9455 1234." };
  }
  if (staffPin && !/^\d{4,12}$/.test(staffPin)) return { error: "Staff PIN must be 4-12 digits." };
  if (!html.trim()) return { error: "No HTML file." };
  const bytes = new TextEncoder().encode(html).byteLength;
  if (bytes > MAX_HTML) return { error: "Page too big (5 MB max)." };
  if (!/<html[\s>]|<!doctype html/i.test(html.slice(0, 5000))) {
    return { error: "That doesn't look like an HTML page (no <html> or <!DOCTYPE html> near the top)." };
  }
  const mode = (f.mode || "live").trim().toLowerCase();
  if (mode !== "live" && mode !== "demo") return { error: 'Mode must be "live" or "demo".' };
  return { shop: { slug, name, phone, staffPin, html, bytes, mode } };
}

// Things that would stop orders reaching the staff screen. Warnings only:
// the page still goes live, so Jon can always see what Muse built.
export function pageWarnings(shop) {
  const { html, slug, phone } = shop;
  const w = [];
  if (!html.includes("orders.itabs.co/order")) {
    w.push("The page doesn't send orders to orders.itabs.co/order, so they won't show on the staff screen.");
  } else {
    const venues = [...html.matchAll(/["']?venue(?:Id|_id)?["']?\s*:\s*["']([^"']{1,60})["']/gi)].map((m) => m[1]);
    if (venues.length === 0) {
      w.push(`Couldn't find venue: "${slug}" in the page. Orders must send venue "${slug}" to land on the staff screen.`);
    } else if (!venues.includes(slug)) {
      w.push(`The page sends venue "${venues[0]}", not "${slug}". Its orders will be rejected or land on another screen.`);
    }
  }
  if (!html.includes("ITX-")) w.push("No ITX- order numbers found in the page.");
  const digits = phone.replace(/\D/g, "");
  const pageDigits = html.replace(/\D/g, "");
  const intl = digits.startsWith("0") ? "61" + digits.slice(1) : digits;
  if (!pageDigits.includes(digits) && !pageDigits.includes(intl)) {
    w.push(`The shop phone ${phone} doesn't appear in the page (check the "Sorry, please call" line).`);
  }
  return w;
}

// Adds or updates the venue in the orders D1. Returns { created, staffPin }.
// staffPin in the result is only set when it was just made or changed, so the
// response shows a PIN exactly once and a re-deploy never prints it again.
export async function upsertVenue(db, shop) {
  const pin = shop.staffPin || randomDigits(6);
  // INSERT OR IGNORE: a new venue gets the PIN; an existing one is left alone.
  const ins = await db.prepare("INSERT OR IGNORE INTO venues (id, name, pin_hash) VALUES (?, ?, ?)")
    .bind(shop.slug, shop.name, await hashPin(pin)).run();
  if (ins.meta && ins.meta.changes === 1) return { created: true, staffPin: pin };

  if (shop.staffPin) {
    await db.batch([
      db.prepare("UPDATE venues SET name = ?, pin_hash = ? WHERE id = ?").bind(shop.name, await hashPin(pin), shop.slug),
      db.prepare("DELETE FROM pin_fails WHERE venue = ?").bind(shop.slug),
    ]);
    return { created: false, staffPin: pin };
  }
  await db.prepare("UPDATE venues SET name = ? WHERE id = ?").bind(shop.name, shop.slug).run();
  return { created: false, staffPin: null };
}

export function deployUrls(slug) {
  return {
    live_url: `${SITE}/${slug}`,
    staff_url: `${ORDERS}/v/${slug}`,
    order_test_url: `${SITE}/${slug}/test-order`,
    print_url: `${SITE}/${slug}/print`,
  };
}

// ---- PIN hashing: the same format itabs-orders checks (pin.js there) -------

const ITERATIONS = 100000;
const toB64 = (bytes) => btoa(String.fromCharCode(...bytes));

export async function hashPin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(pin)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, key, 256);
  return "pbkdf2-sha256$" + ITERATIONS + "$" + toB64(salt) + "$" + toB64(new Uint8Array(bits));
}

function randomDigits(n) {
  // Rejection sampling so every digit is equally likely.
  let out = "";
  while (out.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) {
      if (b < 250 && out.length < n) out += String(b % 10);
    }
  }
  return out;
}

// ---- The test-order page -------------------------------------------------------

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function testOrderPage(slug, name) {
  const urls = deployUrls(slug);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Test order · ${esc(name)}</title>
<style>
 body{margin:0;font:17px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f6f5f2;color:#161616}
 main{max-width:520px;margin:0 auto;padding:24px 16px}
 h1{font-size:22px;margin:0 0 4px} p{color:#6b6b6b;margin:0 0 16px}
 button{display:block;width:100%;border:0;border-radius:12px;padding:16px;font:inherit;font-weight:600;font-size:18px;background:#e4572e;color:#fff}
 button[disabled]{opacity:.5}
 #out{margin-top:16px;min-height:1.4em} .ok{color:#1d8a4e} .bad{color:#c0392b}
 .gap{margin-top:16px}
 code{background:#eeece7;padding:2px 6px;border-radius:6px} a{color:#161616}
</style></head>
<body><main data-venue="${esc(slug)}" data-name="${esc(name)}">
<h1>Test order: ${esc(name)}</h1>
<p>Sends one $0.00 order named "TEST - please ignore" to venue <code>${esc(slug)}</code>. It shows on the
<a href="${esc(urls.staff_url)}">staff screen</a>; tap Done there to clear it.</p>
<button id="go" type="button">Send test order</button>
<div id="out" role="status" aria-live="polite"></div>
<p class="gap"><a href="${esc(urls.live_url)}">Open the shop page</a></p>
</main>
<script>
(() => {
  const main = document.querySelector("main");
  const venue = main.dataset.venue, cafe = main.dataset.name;
  const out = document.getElementById("out"), btn = document.getElementById("go");
  function orderId() {
    const d = new Date(), p = (n) => (n < 10 ? "0" : "") + n;
    const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    let r = ""; for (const b of crypto.getRandomValues(new Uint8Array(4))) r += chars[b % chars.length];
    return "ITX-" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + "-" + r;
  }
  btn.addEventListener("click", async () => {
    btn.disabled = true; out.className = ""; out.textContent = "Sending...";
    const order = {
      order_id: orderId(), created_at: new Date().toISOString(), cafe, venue, currency: "AUD",
      status: "new", source: "itabs-deploy-test",
      customer: { name: "TEST - please ignore" }, pickup: { type: "asap", time: "ASAP" },
      items: [{ name: "Test order", quantity: 1, unit_price_aud: 0, line_total_aud: 0 }],
      subtotal_aud: 0, total_aud: 0
    };
    try {
      const res = await fetch("${ORDERS}/order", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      out.className = "ok"; out.textContent = "Sent: " + data.order_id + ". Check the staff screen.";
    } catch (e) {
      out.className = "bad"; out.textContent = "Didn't go through: " + e.message;
    }
    btn.disabled = false;
  });
})();
</script></body></html>`;
}
