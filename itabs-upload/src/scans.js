// Scan counting for the "Menu in, ordering page out" QR codes.
//
//   GET /s/<shop>?src=menu|sticker|tap   counts one scan, then 302s to click.itabs.co/<shop>
//   GET /stats                           PIN-gated page: scans per shop (stats.html)
//   GET /api/stats[?shop=<slug>]         PIN-gated JSON behind /stats
//
// The D1 table is `scans` in itabs-orders (migrations/0002_scans.sql). A row is
// (shop, src, day) and nothing else: no IP, no user agent, no time of day.

export const SOURCES = ["menu", "sticker", "tap"];

export function scanSource(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return SOURCES.includes(s) ? s : "other";
}

// The redirect goes out at once. The insert runs after it (ctx.waitUntil), and
// a failed insert is only logged: the customer never waits on, or sees, the DB.
export function scanRedirect(slug, src, day, env, ctx, site) {
  const insert = (async () => {
    try {
      await env.ORDERS_DB.prepare("INSERT INTO scans (shop, src, day) VALUES (?, ?, ?)").bind(slug, src, day).run();
    } catch (e) {
      console.error("scan insert failed", slug, src, e && e.message);
    }
  })();
  if (ctx && ctx.waitUntil) ctx.waitUntil(insert);
  return new Response(null, {
    status: 302,
    headers: {
      location: `${site}/${slug}`,
      "cache-control": "no-store", // every scan reaches the Worker, so every scan counts
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex",
    },
  });
}

function shiftDay(day, n) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// "This week" is the last 7 days including today (Perth), so the number a shop
// owner hears on a Tuesday isn't reset to nearly nothing on Monday.
export async function shopStats(db, shop, today) {
  const weekStart = shiftDay(today, -6);
  const { results } = await db.prepare(
    "SELECT src, COUNT(*) AS total, SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END) AS week, MIN(day) AS first_day " +
    "FROM scans WHERE shop = ? GROUP BY src",
  ).bind(weekStart, shop).all();
  const zero = () => ({ menu: 0, sticker: 0, tap: 0, other: 0 });
  const out = { shop, today, week_start: weekStart, week: 0, total: 0, week_by_src: zero(), total_by_src: zero(), first_day: null };
  for (const r of results || []) {
    const src = scanSource(r.src);
    out.week_by_src[src] += Number(r.week) || 0;
    out.total_by_src[src] += Number(r.total) || 0;
    out.week += Number(r.week) || 0;
    out.total += Number(r.total) || 0;
    if (r.first_day && (!out.first_day || r.first_day < out.first_day)) out.first_day = r.first_day;
  }
  return out;
}

export async function scannedShops(db) {
  const { results } = await db.prepare(
    "SELECT shop, COUNT(*) AS total, MAX(day) AS last_day FROM scans GROUP BY shop ORDER BY last_day DESC, shop",
  ).all();
  return (results || []).map((r) => ({ shop: r.shop, total: Number(r.total) || 0, last_day: r.last_day }));
}
