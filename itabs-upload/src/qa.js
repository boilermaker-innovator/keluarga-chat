// QA step for /api/deploy: Claude Haiku reads the page like a hungry customer
// and checks it against qa-rules.md before anything goes live.
//
//   runQa(env, html, mode)   -> { blockers, warnings, usage... } or throws QaError
//   logRun / nextFixAttempt  -> the qa_runs table in the itabs-orders D1
//   qaReport(db)             -> GET /api/qa-report (last 7 days)
//
// The prompt and rules are the markdown files at the root of this Worker
// (bundled as text, see wrangler.toml [[rules]]); their git SHAs come from
// src/qa-version.js, written at build time by scripts/qa-version.mjs.
import Anthropic from "@anthropic-ai/sdk";
import QA_PROMPT from "../qa-prompt.md";
import QA_RULES from "../qa-rules.md";
import { QA_PROMPT_VERSION, QA_RULES_VERSION } from "./qa-version.js";

export { QA_PROMPT_VERSION, QA_RULES_VERSION };
export const QA_MODEL = "claude-haiku-5-5";
const TIMEOUT_MS = 25000;
// Haiku 5.5, USD per million tokens. Prompts over 100K tokens use the higher card.
const PRICE = { small: { in: 0.10, out: 0.50 }, large: { in: 0.50, out: 2.50 } };
// After stripping inline images, a page past this is too big to judge in 25s
// (and past the 2c budget). QA says "unavailable" rather than reading half a page.
const MAX_QA_CHARS = 400000;

// A QA failure. usage (timing/tokens) is set when the call got as far as a reply.
export class QaError extends Error {
  constructor(message, usage = null) { super(message); this.usage = usage; }
}

// ---- Rule catalog, read from qa-rules.md ----------------------------------------

export const RULES = parseRules(QA_RULES);

function parseRules(md) {
  const blockers = [], warnings = [];
  let section = null;
  for (const line of md.split("\n")) {
    if (/^##\s+BLOCKERS/i.test(line)) section = blockers;
    else if (/^##\s+WARNINGS/i.test(line)) section = warnings;
    const m = line.match(/^-\s+([a-z0-9-]+)\s+—/);
    if (m && section) section.push(m[1]);
  }
  if (!warnings.includes("uncatalogued")) warnings.push("uncatalogued");
  return { blockers, warnings };
}

const finding = (ids) => ({
  type: "object",
  properties: {
    id: { type: "string", enum: ids },
    where: { type: "string" },
    fix: { type: "string" },
  },
  required: ["id", "where", "fix"],
  additionalProperties: false,
});

// Blocker ids are limited to the blocker catalog, so the model can't invent one.
const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    blockers: { type: "array", items: finding(RULES.blockers) },
    warnings: { type: "array", items: finding(RULES.warnings) },
  },
  required: ["blockers", "warnings"],
  additionalProperties: false,
};

// ---- The QA call --------------------------------------------------------------

export async function runQa(env, html, mode) {
  const page = forQa(html);
  if (page.length > MAX_QA_CHARS) {
    throw new QaError(`Page is too big for QA (${Math.round(page.length / 1000)}K characters after removing inline images; the limit is ${MAX_QA_CHARS / 1000}K).`);
  }
  // No retries: the whole QA step has to fit in 25 seconds.
  // ANTHROPIC_BASE_URL is only for local testing against a mock server.
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined, timeout: TIMEOUT_MS, maxRetries: 0,
  });
  const started = Date.now();
  let response;
  try {
    response = await client.messages.create({
      model: QA_MODEL,
      max_tokens: 8000,
      // Thinking on (adaptive, low effort). With it off, QA was faster (~7s) but
      // invented blockers on Koko's Kitchen (correct phone format, an image with a
      // src, "From $10.90" as a placeholder price). With it on: ~12-14s, hence 25s.
      thinking: { type: "adaptive" },
      output_config: { effort: "low", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
      system: [
        { type: "text", text: QA_PROMPT },
        { type: "text", text: "=== qa-rules.md ===\n" + QA_RULES },
      ],
      messages: [{
        role: "user",
        content: `Mode: "${mode}"\n\n<html_page>\n${page}\n</html_page>`,
      }],
    });
  } catch (e) {
    throw new QaError(describeApiError(e));
  }
  const duration_ms = Date.now() - started;
  const usage = {
    model: response.model || QA_MODEL,
    duration_ms,
    input_tokens: response.usage?.input_tokens || 0,
    output_tokens: response.usage?.output_tokens || 0,
  };
  usage.cost_usd = cost(usage.input_tokens, usage.output_tokens);

  if (response.stop_reason === "refusal") throw new QaError("QA model declined to review this page.", usage);
  if (response.stop_reason === "max_tokens") throw new QaError("QA report was cut off.", usage);
  const text = response.content.find((b) => b.type === "text")?.text;
  let out;
  try { out = JSON.parse(text || ""); } catch { throw new QaError("QA didn't return valid JSON.", usage); }

  const report = normalise(out);
  // Belt and braces for the one bug that shipped: a #link with no target.
  for (const a of deadAnchors(html)) {
    if (!report.blockers.some((b) => b.id === "dead-anchor" && b.where.includes("#" + a.target))) {
      report.blockers.push({
        id: "dead-anchor",
        where: `${a.text ? `"${a.text}" ` : ""}links to #${a.target}` +
          (a.why === "empty" ? `, which is empty in the server-rendered HTML` : `, which doesn't exist`),
        fix: a.why === "empty"
          ? `Render the content of #${a.target} in the HTML itself (not only from JavaScript), so the link lands on something.`
          : `Add id="${a.target}" to the section that link should jump to, or point the link at an id that exists.`,
        source: "check",
      });
    }
  }
  return { ...report, ...usage };
}

function describeApiError(e) {
  if (e instanceof Anthropic.APIConnectionTimeoutError) return "QA timed out after 25 seconds.";
  if (e instanceof Anthropic.AuthenticationError) return "The Worker's ANTHROPIC_API_KEY was rejected.";
  if (e instanceof Anthropic.RateLimitError) return "QA is rate limited right now.";
  if (e instanceof Anthropic.BadRequestError) return "QA request was rejected: " + e.message;
  if (e instanceof Anthropic.APIError) return `QA API error${e.status ? " " + e.status : ""}: ${e.message}`;
  return "QA call failed: " + (e && e.message ? e.message : String(e));
}

function cost(inTok, outTok) {
  const p = inTok > 100000 ? PRICE.large : PRICE.small;
  return Math.round(((inTok * p.in + outTok * p.out) / 1e6) * 1e6) / 1e6;
}

// Inline images (data: URIs) are most of a page's bytes and tell QA nothing.
function forQa(html) {
  return html.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{200,}/gi, "data:(inline image removed for QA)");
}

// Keeps only well-formed findings, puts each in the list its rule id belongs
// to, and drops exact duplicates. Never creates a blocker the rules don't name.
export function normalise(out) {
  const clean = (x) => ({
    id: String(x?.id || "uncatalogued").trim(),
    where: String(x?.where || "").trim().slice(0, 300),
    fix: String(x?.fix || "").trim().slice(0, 400),
  });
  const blockers = [], warnings = [];
  const seen = new Set();
  const add = (list, f) => {
    const k = f.id + "|" + f.where;
    if (seen.has(k)) return;
    seen.add(k);
    list.push(f);
  };
  for (const f of (Array.isArray(out?.blockers) ? out.blockers : []).map(clean)) {
    if (RULES.blockers.includes(f.id)) add(blockers, f);
    else add(warnings, RULES.warnings.includes(f.id) ? f : { ...f, id: "uncatalogued" });
  }
  for (const f of (Array.isArray(out?.warnings) ? out.warnings : []).map(clean)) {
    add(warnings, RULES.warnings.includes(f.id) ? f : { ...f, id: "uncatalogued" });
  }
  return { blockers, warnings };
}

// <a href="#x"> where nothing in the page defines x (an id/name attribute,
// or x as a quoted string a script could use), or where the element with
// id x is empty in the HTML as served (qa-rules.md v2, dead-anchor (b)).
export function deadAnchors(html) {
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']#([^"'\s]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    const target = m[1];
    if (seen.has(target) || /^(top|)$/i.test(target)) continue;
    seen.add(target);
    const esc = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const defined = new RegExp(`\\b(?:id|name)\\s*=\\s*["']${esc}["']`, "i").test(html);
    // A script that makes the target sets it as a quoted string: el.id = "menu".
    const mentions = (html.match(new RegExp(`["'\`]${esc}["'\`]`, "g")) || []).length;
    const text = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!defined && mentions === 0) {
      out.push({ target, text, why: "missing" });
      continue;
    }
    // Rule (b): the target exists but is empty before JavaScript runs.
    const empty = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\bid\\s*=\\s*["']${esc}["'][^>]*>\\s*</\\1\\s*>`, "i").test(html);
    if (empty) out.push({ target, text, why: "empty" });
  }
  return out;
}

// ---- False positives ------------------------------------------------------------

// fps: [{ index, reason }] where index points into the blocked run's blockers.
// Returns the report with those blockers moved to warnings, plus the clean list.
export function applyFalsePositives(blockers, warnings, fps) {
  const marked = new Map();
  for (const fp of Array.isArray(fps) ? fps : []) {
    const i = Number(fp?.index);
    const reason = String(fp?.reason || "").trim().slice(0, 200);
    if (Number.isInteger(i) && i >= 0 && i < blockers.length && reason) marked.set(i, reason);
  }
  const list = [...marked].map(([index, reason]) => ({ index, id: blockers[index].id, where: blockers[index].where, reason }));
  return {
    blockers: blockers.filter((_, i) => !marked.has(i)),
    warnings: [
      ...warnings,
      ...list.map((fp) => ({ ...blockers[fp.index], false_positive: true, reason: fp.reason })),
    ],
    false_positives: list,
  };
}

// ---- qa_runs --------------------------------------------------------------------

// 1 + the blocked runs for this slug since it last went live.
export async function nextFixAttempt(db, slug) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM qa_runs WHERE shop_slug = ?1 AND result = 'blocked' AND timestamp > COALESCE(
       (SELECT MAX(timestamp) FROM qa_runs WHERE shop_slug = ?1
          AND result IN ('published', 'overridden', 'false_positive_override')), '')`,
  ).bind(slug).first();
  return (row?.n || 0) + 1;
}

export async function logRun(db, r) {
  await db.prepare(
    `INSERT INTO qa_runs (id, shop_slug, timestamp, mode, blockers, warnings, result, fix_attempt,
       qa_prompt_version, qa_rules_version, qa_status, false_positives, warnings_acknowledged,
       html_sha256, model, duration_ms, input_tokens, output_tokens, cost_usd, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    r.id, r.shop_slug, r.timestamp, r.mode,
    JSON.stringify(r.blockers || []), JSON.stringify(r.warnings || []),
    r.result, r.fix_attempt || 1,
    QA_PROMPT_VERSION, QA_RULES_VERSION, r.qa_status || "ok",
    JSON.stringify(r.false_positives || []), r.warnings_acknowledged ? 1 : 0,
    r.html_sha256 || null, r.model || null, r.duration_ms ?? null,
    r.input_tokens ?? null, r.output_tokens ?? null, r.cost_usd ?? null, r.error || null,
  ).run();
}

export async function getRun(db, id) {
  const row = await db.prepare("SELECT * FROM qa_runs WHERE id = ?").bind(id).first();
  if (!row) return null;
  for (const k of ["blockers", "warnings", "false_positives"]) {
    try { row[k] = JSON.parse(row[k] || "[]"); } catch { row[k] = []; }
  }
  return row;
}

export async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- GET /api/qa-report -----------------------------------------------------------

export async function qaReport(db, days = 7) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const { results } = await db.prepare(
    "SELECT * FROM qa_runs WHERE timestamp >= ? ORDER BY timestamp",
  ).bind(since).all();
  const rows = results.map((r) => {
    for (const k of ["blockers", "warnings", "false_positives"]) {
      try { r[k] = JSON.parse(r[k] || "[]"); } catch { r[k] = []; }
    }
    return r;
  });

  const top = (counts) => [...counts].sort((a, b) => b[1].count - a[1].count).slice(0, 5)
    .map(([id, v]) => ({ id, count: v.count, ...(v.example ? { example: v.example } : {}) }));

  // Blockers as QA first found them (false-positive re-submits copy the same
  // report, so they're left out to avoid counting it twice).
  const blockerCounts = new Map();
  for (const r of rows) {
    if (r.qa_status !== "ok") continue;
    for (const b of r.blockers) {
      const v = blockerCounts.get(b.id) || { count: 0, example: b.where };
      v.count++;
      blockerCounts.set(b.id, v);
    }
  }
  // Each false positive once, from the run that went live (or the latest mark).
  const fpCounts = new Map();
  const fpSeen = new Set();
  for (const r of [...rows].reverse()) {
    for (const fp of r.false_positives) {
      const k = r.shop_slug + "|" + fp.index + "|" + fp.id + "|" + fp.where;
      if (fpSeen.has(k)) continue;
      fpSeen.add(k);
      const v = fpCounts.get(fp.id) || { count: 0, example: fp.reason };
      v.count++;
      fpCounts.set(fp.id, v);
    }
  }

  const firstTries = rows.filter((r) => r.qa_status === "ok" && r.fix_attempt === 1);
  const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
  const clean = firstTries.filter((r) => !r.blockers.length && !r.warnings.length).length;
  const noBlockers = firstTries.filter((r) => !r.blockers.length).length;

  // Attempts it took each shop to go live: the fix_attempt of its last publish.
  const lastPublish = new Map();
  for (const r of rows) {
    if (["published", "overridden", "false_positive_override"].includes(r.result)) lastPublish.set(r.shop_slug, r.fix_attempt);
  }
  const attempts = [...lastPublish.values()];

  const qaCalls = rows.filter((r) => r.input_tokens);
  const spend = qaCalls.reduce((s, r) => s + (r.cost_usd || 0), 0);

  return {
    days,
    since,
    runs: rows.length,
    shops: new Set(rows.map((r) => r.shop_slug)).size,
    top_blockers: top(blockerCounts),
    top_false_positives: top(fpCounts),
    clean_on_first_try_pct: pct(clean, firstTries.length),
    no_blockers_on_first_try_pct: pct(noBlockers, firstTries.length),
    first_tries: firstTries.length,
    avg_fix_attempts_per_shop: attempts.length ? Math.round((attempts.reduce((a, b) => a + b, 0) / attempts.length) * 100) / 100 : null,
    shops_published: attempts.length,
    results: rows.reduce((m, r) => ((m[r.result] = (m[r.result] || 0) + 1), m), {}),
    qa_calls: qaCalls.length,
    qa_spend_usd: Math.round(spend * 10000) / 10000,
    avg_cost_per_qa_usd: qaCalls.length ? Math.round((spend / qaCalls.length) * 1e6) / 1e6 : null,
    avg_qa_ms: qaCalls.length ? Math.round(qaCalls.reduce((s, r) => s + (r.duration_ms || 0), 0) / qaCalls.length) : null,
    qa_prompt_version: QA_PROMPT_VERSION,
    qa_rules_version: QA_RULES_VERSION,
  };
}
