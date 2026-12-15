// itabs-send Worker: send.itabs.co, the "Send to Claude" page.
//
//   GET  /                 the page (PIN-gated in the browser)
//   POST /api/check-pin    -> itabs-upload (same UPLOAD_PIN, same wrong-PIN limit)
//   POST /api/upload       -> itabs-upload (JPEG -> R2 -> images.itabs.co/<key>.jpg)
//   POST /api/send         { brief, imageUrls[] } -> Gmail "claude: ..." email to self
//   GET  /api/health       { gmail: true|false }, no PIN, says nothing secret
//   GET  /setup            one-time Gmail connect (PIN-gated), shows the refresh token
//   GET  /oauth/callback   Google sends the browser back here during /setup
//
// The email has to come FROM jgwynne7@gmail.com: the hourly scheduled task only
// reads `from:jgwynne7@gmail.com ... is:unread`. So it goes out through the
// Gmail API as Jon, not through a third-party sender on itabs.co.

import page from "./send.html";
import setupPage from "./setup.html";
import manifest from "./manifest.webmanifest";
import icon192 from "./icons/icon-192.png";
import icon512 from "./icons/icon-512.png";
import appleIcon from "./icons/apple-touch-icon.png";

export interface Env {
  UPLOADER: Fetcher;            // service binding to itabs-upload (PIN check + R2 upload)
  RECIPIENT: string;            // jgwynne7@gmail.com
  IMAGE_BASE_URL: string;       // https://images.itabs.co
  GMAIL_CLIENT_ID?: string;     // Google OAuth client (secret)
  GMAIL_CLIENT_SECRET?: string; // Google OAuth client (secret)
  GMAIL_REFRESH_TOKEN?: string; // from /setup (secret)
}

const MAX_BRIEF = 20_000;
const MAX_IMAGES = 10;
const SUBJECT_CHARS = 60;
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    if (method === "GET" || method === "HEAD") {
      switch (pathname) {
        case "/": return html(page);
        case "/setup": return html(setupPage);
        case "/manifest.webmanifest":
          return new Response(manifest, { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" } });
        case "/icon-192.png": return png(icon192);
        case "/icon-512.png": return png(icon512);
        case "/apple-touch-icon.png":
        case "/apple-touch-icon-precomposed.png": return png(appleIcon);
        case "/favicon.ico": return png(icon192);
        case "/api/health": return json({ ok: true, gmail: gmailReady(env) });
        case "/oauth/callback": return oauthCallback(url, env);
      }
    }

    if (method === "POST") {
      // Same endpoints, same PIN and same rate limit as click.itabs.co/upload.
      if (pathname === "/api/check-pin" || pathname === "/api/upload") {
        return env.UPLOADER.fetch(new Request(`https://click.itabs.co${pathname}`, request));
      }
      if (pathname === "/api/send") return send(request, env);
      if (pathname === "/api/oauth-url") return oauthUrl(request, env);
    }

    return json({ error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;

// ---------- PIN ----------

// Asks itabs-upload, so there is one PIN (UPLOAD_PIN) and one wrong-PIN limit.
async function checkPin(request: Request, env: Env): Promise<Response | null> {
  const headers = new Headers();
  headers.set("x-upload-pin", request.headers.get("x-upload-pin") || "");
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("cf-connecting-ip", ip);
  const r = await env.UPLOADER.fetch("https://click.itabs.co/api/check-pin", { method: "POST", headers });
  if (r.ok) return null;
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  return json({ error: data.error || "PIN check failed." }, r.status);
}

// ---------- /api/send ----------

async function send(request: Request, env: Env): Promise<Response> {
  const bad = await checkPin(request, env);
  if (bad) return bad;
  if (!gmailReady(env)) {
    return json({ error: "Gmail isn't connected yet. Open send.itabs.co/setup once to connect it." }, 503);
  }

  let body: { brief?: unknown; imageUrls?: unknown };
  try { body = await request.json(); } catch { return json({ error: "Body must be JSON." }, 400); }

  const brief = typeof body.brief === "string" ? body.brief.replace(/\r\n?/g, "\n").trim() : "";
  if (brief.length > MAX_BRIEF) return json({ error: `Brief is too long (${MAX_BRIEF.toLocaleString()} characters max).` }, 400);

  const raw = Array.isArray(body.imageUrls) ? body.imageUrls : [];
  if (raw.length > MAX_IMAGES) return json({ error: `Too many photos (${MAX_IMAGES} max).` }, 400);
  const base = (env.IMAGE_BASE_URL || "https://images.itabs.co").replace(/\/$/, "");
  const imageUrls: string[] = [];
  for (const u of raw) {
    // Only links the uploader made: https://images.itabs.co/<key>.jpg
    if (typeof u !== "string" || !u.startsWith(base + "/") || !/^[a-z0-9-]+\.jpg$/.test(u.slice(base.length + 1))) {
      return json({ error: "Photo links must be images.itabs.co uploads." }, 400);
    }
    imageUrls.push(u);
  }
  if (!brief && imageUrls.length === 0) return json({ error: "Type a brief or add a photo first." }, 400);

  const subject = makeSubject(brief);
  const text = imageUrls.length ? `${brief}\n\n${imageUrls.join("\n")}\n` : `${brief}\n`;

  try {
    const token = await accessToken(env);
    const id = await gmailSend(token, env.RECIPIENT, subject, text);
    console.log("sent", id, subject.length, imageUrls.length);
    return json({ ok: true, id, subject });
  } catch (e) {
    console.error("gmail send failed", e);
    return json({ error: e instanceof Error ? e.message : "Couldn't send the email." }, 502);
  }
}

// "claude: <first 60 chars of the first line>", or "claude: quick brief".
// A brief that starts "build: ..." or "research: ..." keeps that prefix, so the
// hourly task routes it the same as a hand-typed "claude: build: ..." email.
export function makeSubject(brief: string): string {
  const first = (brief.split("\n").find((l) => l.trim()) || "").replace(/\s+/g, " ").trim();
  const head = [...first].slice(0, SUBJECT_CHARS).join("").trim();
  return `claude: ${head.length >= 3 ? head : "quick brief"}`;
}

// ---------- Gmail API ----------

function gmailReady(env: Env): boolean {
  return !!(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN);
}

async function accessToken(env: Env): Promise<string> {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GMAIL_CLIENT_ID!,
      client_secret: env.GMAIL_CLIENT_SECRET!,
      refresh_token: env.GMAIL_REFRESH_TOKEN!,
      grant_type: "refresh_token",
    }),
  });
  const data = (await r.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!r.ok || !data.access_token) {
    if (data.error === "invalid_grant") {
      throw new Error("Gmail access has expired or was revoked. Open send.itabs.co/setup to reconnect.");
    }
    throw new Error(`Google sign-in failed (${data.error || r.status}).`);
  }
  return data.access_token;
}

async function gmailSend(token: string, to: string, subject: string, text: string): Promise<string> {
  const mime = [
    `To: ${to}`,
    `From: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "X-Sent-Via: send.itabs.co",
    "",
    wrap76(b64(utf8(text))),
  ].join("\r\n");

  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: b64url(utf8(mime)) }),
  });
  const data = (await r.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!r.ok || !data.id) throw new Error(`Gmail refused the email (${data.error?.message || r.status}).`);
  return data.id;
}

// RFC 2047, so emoji and accents survive in the subject.
function encodeHeader(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  return `=?UTF-8?B?${b64(utf8(s))}?=`;
}

// ---------- one-time Gmail connect (/setup) ----------

// The setup page posts the PIN here and gets the Google consent link back.
async function oauthUrl(request: Request, env: Env): Promise<Response> {
  const bad = await checkPin(request, env);
  if (bad) return bad;
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) {
    return json({ error: "Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET on the Worker first (see the README)." }, 503);
  }
  const origin = new URL(request.url).origin;
  const state = await signState(env.GMAIL_CLIENT_SECRET);
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({
    client_id: env.GMAIL_CLIENT_ID,
    redirect_uri: `${origin}/oauth/callback`,
    response_type: "code",
    scope: GMAIL_SCOPE,
    access_type: "offline",
    prompt: "consent",          // always hand back a refresh token
    login_hint: env.RECIPIENT,
    state,
  }).toString();
  return json({ url: u.toString() });
}

async function oauthCallback(url: URL, env: Env): Promise<Response> {
  const err = url.searchParams.get("error");
  if (err) return note("Google said no", `Google returned: ${err}. Go back to /setup and try again.`);
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) return note("Not set up", "GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET are missing.");
  if (!code || !(await checkState(state, env.GMAIL_CLIENT_SECRET))) {
    return note("Link expired", "This sign-in link is old or wasn't started from /setup. Start again at /setup.");
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
      redirect_uri: `${url.origin}/oauth/callback`,
      grant_type: "authorization_code",
    }),
  });
  const data = (await r.json().catch(() => ({}))) as { refresh_token?: string; scope?: string; error?: string };
  if (!r.ok || !data.refresh_token) {
    return note("No refresh token", `Google didn't return one (${data.error || r.status}). Remove the app at myaccount.google.com/permissions and run /setup again.`);
  }
  const token = escapeHtml(data.refresh_token);
  return new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Gmail connected</title>
<style>body{margin:0;background:#0e0e0f;color:#f2f2f2;font:17px/1.5 -apple-system,system-ui,sans-serif;padding:24px 18px}main{max-width:560px;margin:0 auto}textarea{width:100%;box-sizing:border-box;min-height:120px;background:#1b1b1e;color:#f2f2f2;border:1px solid #333;border-radius:12px;padding:12px;font:14px ui-monospace,Menlo,monospace}button{margin-top:12px;width:100%;padding:16px;border:0;border-radius:12px;background:#e4572e;color:#fff;font:600 18px system-ui}code{background:#1b1b1e;padding:2px 6px;border-radius:6px}p{color:#bbb}</style></head>
<body><main><h1>Gmail connected ✓</h1>
<p>Copy this refresh token and save it as the Worker secret <code>GMAIL_REFRESH_TOKEN</code> (Cloudflare dashboard → Workers → itabs-send → Settings → Variables and Secrets, or <code>npx wrangler secret put GMAIL_REFRESH_TOKEN</code>). It isn't stored anywhere else and won't be shown again.</p>
<textarea id="t" readonly>${token}</textarea>
<button onclick="navigator.clipboard.writeText(document.getElementById('t').value).then(()=>this.textContent='Copied ✓')">Copy token</button>
<p>Scope granted: <code>${escapeHtml(data.scope || "")}</code></p></main></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer" } },
  );
}

// state = "<expiry>.<nonce>.<hmac>", signed with the client secret, valid 15 minutes.
async function signState(secret: string): Promise<string> {
  const payload = `${Date.now() + 15 * 60_000}.${b64url(crypto.getRandomValues(new Uint8Array(12)))}`;
  return `${payload}.${await hmac(secret, payload)}`;
}

async function checkState(state: string, secret: string): Promise<boolean> {
  const i = state.lastIndexOf(".");
  if (i < 0) return false;
  const payload = state.slice(0, i);
  if (!(Number(payload.split(".")[0]) > Date.now())) return false;
  const want = utf8(await hmac(secret, payload));
  const got = utf8(state.slice(i + 1));
  return want.byteLength === got.byteLength && crypto.subtle.timingSafeEqual(want, got);
}

async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(msg))));
}

// ---------- helpers ----------

function utf8(s: string): Uint8Array { return new TextEncoder().encode(s); }

function b64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function wrap76(s: string): string { return s.replace(/.{1,76}/g, "$&\r\n").trimEnd(); }

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function html(body: string): Response {
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      "x-robots-tag": "noindex",
      "referrer-policy": "no-referrer",
    },
  });
}

function note(title: string, msg: string): Response {
  return html(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><body style="background:#0e0e0f;color:#f2f2f2;font:17px/1.5 system-ui;padding:24px"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(msg)}</p><p><a style="color:#e4572e" href="/setup">Back to setup</a></p>`);
}

function png(bytes: ArrayBuffer): Response {
  return new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
