// POST /api/read-menu (PIN-gated): Claude reads a menu photo into JSON.
//
// Body (JSON): { "image_url": "https://images.itabs.co/<key>.jpg" }   a photo from /upload
//          or  { "image_base64": "<data>", "media_type": "image/jpeg" }
//
// Reply: { menu: { shop_name, phone, hours, address, sections: [...], notes }, usage: {...} }
// Prices are kept exactly as printed. Anything Claude can't read is marked
// status "unreadable" with price "Ask in store"; an item printed without a
// price is status "no_price", also "Ask in store". Nothing is filled in.
import Anthropic from "@anthropic-ai/sdk";

export const READ_MODEL = "claude-opus-5-5";
const TIMEOUT_MS = 25000;
// Claude Opus 5.5, USD per million tokens (thinking is billed as output).
const PRICE = { in: 4.0, out: 20.0 };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // the API's per-image limit
const MEDIA = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
export const ASK = "Ask in store";

const ITEM = {
  type: "object",
  properties: {
    name: { type: "string" },
    price: { type: "string" },
    description: { type: "string" },
    status: { type: "string", enum: ["ok", "unreadable", "no_price"] },
  },
  required: ["name", "price", "description", "status"],
  additionalProperties: false,
};

const SCHEMA = {
  type: "object",
  properties: {
    shop_name: { type: "string" },
    phone: { type: "string" },
    hours: { type: "string" },
    address: { type: "string" },
    sections: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          is_coffee: { type: "boolean" },
          items: { type: "array", items: ITEM },
          extras: {
            type: "array",
            items: {
              type: "object",
              properties: { name: { type: "string" }, price: { type: "string" } },
              required: ["name", "price"],
              additionalProperties: false,
            },
          },
        },
        required: ["name", "is_coffee", "items", "extras"],
        additionalProperties: false,
      },
    },
    notes: { type: "string" },
  },
  required: ["shop_name", "phone", "hours", "address", "sections", "notes"],
  additionalProperties: false,
};

const PROMPT = `You read photos of menus for small food shops and copy them into JSON, exactly as printed.

Copy, never create:
- Only include text you can actually read in the photo. Never add an item, price, size, description or section that isn't printed. Never correct, round, convert or complete a price.
- price: copy it exactly as printed, including the $ sign or its absence, decimals and size labels, e.g. "$11.90", "12.5", "(S) $4.00 (M) $6.00 (L) $10.00", "+50c". Several prices for one item go in the one price string, in the printed order.
- status "unreadable": the item is clearly there but its name or price can't be read with confidence (blurry, cut off, too small, covered). Copy whatever part of the name you can read; if none of it, use the name "unreadable". Set price to "${ASK}".
- status "no_price": the item is legible but no price is printed for it. Set price to "${ASK}".
- status "ok": name and price both read with confidence.
- description: words printed with the item (contents, what comes with it, "(6)" counts go in the name as printed). Empty string if none.

Structure:
- sections: in the order they appear (left to right, top to bottom). Use the printed heading as the name. Items with no heading go in a section named "Menu".
- is_coffee: true only for a section of espresso coffees (flat white, latte, cappuccino and the like).
- extras: add-ons printed for that section (milk types, extra shot, syrups, sizes printed as add-ons) with their prices as printed. Leave empty if none are printed. Extras printed for the whole menu go on the section they're printed next to.
- shop_name, phone, hours, address: exactly as printed if visible on the menu itself, else "". hours keeps the printed days and times on one line.
- notes: one short sentence about anything that limited the reading (glare, parts cut off, very small text), or "".

If the photo isn't a menu, return empty sections and say so in notes.`;

export class ReadMenuError extends Error {
  constructor(message, status = 502, usage = null) { super(message); this.status = status; this.usage = usage; }
}

// Turns the request body into an image block for Claude.
export async function imageFromBody(body, env) {
  if (body.image_url) {
    let u;
    try { u = new URL(String(body.image_url)); } catch { throw new ReadMenuError("image_url isn't a URL.", 400); }
    const base = new URL(env.IMAGE_BASE_URL || "https://images.itabs.co");
    if (u.origin !== base.origin) throw new ReadMenuError(`image_url must be a photo on ${base.host} (upload it at /upload first).`, 400);
    const key = decodeURIComponent(u.pathname.slice(1));
    if (!/^[a-z0-9-]+\.jpg$/.test(key)) throw new ReadMenuError("image_url isn't an uploaded photo.", 400);
    // Straight from R2: no trip out to the public URL and back.
    const obj = env.IMAGES ? await env.IMAGES.get(key) : null;
    if (!obj) throw new ReadMenuError("That photo isn't in the image store.", 404);
    const bytes = new Uint8Array(await obj.arrayBuffer());
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new ReadMenuError("Photo is over 5 MB.", 413);
    return { type: "base64", media_type: "image/jpeg", data: toBase64(bytes), bytes: bytes.byteLength };
  }
  if (body.image_base64) {
    let data = String(body.image_base64);
    let media = String(body.media_type || "image/jpeg").toLowerCase();
    const m = data.match(/^data:([a-z/+-]+);base64,/i);
    if (m) { media = m[1].toLowerCase(); data = data.slice(m[0].length); }
    data = data.replace(/\s+/g, "");
    if (!MEDIA.has(media)) throw new ReadMenuError("media_type must be image/jpeg, image/png, image/webp or image/gif.", 415);
    const bytes = Math.floor((data.length * 3) / 4);
    if (bytes > MAX_IMAGE_BYTES) throw new ReadMenuError("Photo is over 5 MB.", 413);
    if (!/^[A-Za-z0-9+/]+=*$/.test(data)) throw new ReadMenuError("image_base64 isn't base64.", 400);
    return { type: "base64", media_type: media, data, bytes };
  }
  throw new ReadMenuError("Send image_url (a photo from /upload) or image_base64.", 400);
}

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function readMenu(env, image) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined, timeout: TIMEOUT_MS, maxRetries: 0 });
  const started = Date.now();
  let response;
  try {
    response = await client.beta.messages.create({
      model: READ_MODEL,
      max_tokens: 16000,
      // Thinking is always on for Opus 5.5; low effort keeps a busy menu board inside 25s.
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      // If a safety classifier declines, the API retries on a fallback model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: PROMPT,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: image.type, media_type: image.media_type, data: image.data } },
          { type: "text", text: "Read this menu photo into the JSON format." },
        ],
      }],
    });
  } catch (e) {
    throw new ReadMenuError(describeError(e), e instanceof Anthropic.APIConnectionTimeoutError ? 504 : 502);
  }
  const usage = {
    model: response.model || READ_MODEL,
    duration_ms: Date.now() - started,
    input_tokens: response.usage?.input_tokens || 0,
    output_tokens: response.usage?.output_tokens || 0,
  };
  usage.cost_usd = Math.round(((usage.input_tokens * PRICE.in + usage.output_tokens * PRICE.out) / 1e6) * 1e6) / 1e6;
  if (response.stop_reason === "refusal") throw new ReadMenuError("Claude declined to read this photo.", 422, usage);
  if (response.stop_reason === "max_tokens") throw new ReadMenuError("The menu was too long to read in one go.", 502, usage);
  const text = response.content.find((b) => b.type === "text")?.text;
  let out;
  try { out = JSON.parse(text || ""); } catch { throw new ReadMenuError("Claude didn't return valid JSON.", 502, usage); }
  return { menu: tidy(out), usage };
}

// Enforces the rules the prompt states, so the page can rely on them.
function tidy(m) {
  const str = (v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
  const sections = [];
  for (const s of Array.isArray(m.sections) ? m.sections : []) {
    const items = [];
    for (const it of Array.isArray(s.items) ? s.items : []) {
      let status = ["ok", "unreadable", "no_price"].includes(it.status) ? it.status : "unreadable";
      let name = str(it.name);
      let price = str(it.price);
      if (!name) { name = "unreadable"; status = "unreadable"; }
      if (status === "ok" && !price) status = "no_price";
      if (status !== "ok") price = ASK;
      items.push({ name, price, description: str(it.description), status });
    }
    const extras = (Array.isArray(s.extras) ? s.extras : [])
      .map((x) => ({ name: str(x.name), price: str(x.price) }))
      .filter((x) => x.name);
    if (items.length) sections.push({ name: str(s.name) || "Menu", is_coffee: s.is_coffee === true, items, extras });
  }
  return {
    shop_name: str(m.shop_name), phone: str(m.phone), hours: str(m.hours), address: str(m.address),
    sections, notes: str(m.notes),
  };
}

function describeError(e) {
  if (e instanceof Anthropic.APIConnectionTimeoutError) return "Reading the menu timed out after 25 seconds.";
  if (e instanceof Anthropic.AuthenticationError) return "The Worker's ANTHROPIC_API_KEY was rejected.";
  if (e instanceof Anthropic.RateLimitError) return "Menu reading is rate limited right now. Try again in a minute.";
  if (e instanceof Anthropic.BadRequestError) return "The menu read was rejected: " + e.message;
  if (e instanceof Anthropic.APIError) return `Menu read API error${e.status ? " " + e.status : ""}: ${e.message}`;
  return "Menu read failed: " + (e && e.message ? e.message : String(e));
}
