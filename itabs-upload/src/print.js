// QR poster for a shop: click.itabs.co/<slug>/print (A4 poster) and
// click.itabs.co/<slug>/print?size=a5 (A5 counter card). Public, no PIN.
//
// Details come from the deployed page's R2 metadata (name, phone, set by
// /api/deploy). A venue that's only in the orders D1 (never deployed here)
// still gets a poster with its D1 name and no phone line.
// The QR is drawn here as SVG, so the poster needs no scripts to print.

import qrcode from "qrcode-generator";
import { SITE, pageKey } from "./deploy.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Returns { name, phone, deployed } or null if the shop isn't known at all.
export async function shopDetails(slug, env) {
  const obj = env.IMAGES ? await env.IMAGES.head(pageKey(slug)) : null;
  if (obj && obj.customMetadata && obj.customMetadata.name) {
    return { name: obj.customMetadata.name, phone: obj.customMetadata.phone || "", deployed: true };
  }
  if (env.ORDERS_DB) {
    const row = await env.ORDERS_DB.prepare("SELECT name FROM venues WHERE id = ?").bind(slug).first();
    if (row) return { name: row.name, phone: "", deployed: !!obj };
  }
  return null;
}

// One <path> of 1x1 squares, with a 4-module quiet zone, in a scalable viewBox.
export function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount(), q = 4, size = n + q * 2;
  let d = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  }
  return `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code: ${esc(text)}"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

// Name size (mm) by length, so long names still fit on one or two lines.
function nameSize(name, a5) {
  const n = name.length;
  const mm = n <= 12 ? 24 : n <= 18 ? 19 : n <= 26 ? 15 : n <= 36 ? 12 : 10;
  return a5 ? Math.round(mm * 0.7 * 10) / 10 : mm;
}

export function printPage(slug, shop, size) {
  const a5 = size === "a5";
  const url = `${SITE}/${slug}`;
  const s = a5
    ? { w: 148, h: 210, pad: 10, qr: 88, head: 7.5, phone: 7, small: 3.6, gap: 6 }
    : { w: 210, h: 297, pad: 16, qr: 128, head: 10.5, phone: 10, small: 4.4, gap: 9 };
  const phone = shop.phone
    ? `<div class="phone">Or call <b>${esc(shop.phone)}</b></div>`
    : "";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(shop.name)} · QR ${a5 ? "counter card (A5)" : "poster (A4)"}</title>
<style>
  @page { size: ${a5 ? "A5" : "A4"} portrait; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #e9e7e2; color: #111;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .bar { position: sticky; top: 0; z-index: 2; display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
    padding: 10px 12px; background: #161616; color: #fff; font-size: 15px; }
  .bar a, .bar button { color: #fff; background: #333; border: 0; border-radius: 9px; padding: 10px 14px;
    font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
  .bar a[aria-current=page] { background: #fff; color: #161616; }
  .bar .go { background: #e4572e; margin-left: auto; }
  .stage { padding: 16px; display: flex; justify-content: center; }
  .fit { transform-origin: top left; }
  .sheet { width: ${s.w}mm; height: ${s.h}mm; background: #fff; overflow: hidden;
    padding: ${s.pad}mm; display: flex; flex-direction: column; align-items: center; text-align: center;
    box-shadow: 0 2px 14px rgba(0,0,0,.18); }
  .name { font-size: ${nameSize(shop.name, a5)}mm; line-height: 1.05; font-weight: 800; letter-spacing: -0.02em;
    margin: ${a5 ? 4 : 8}mm 0 0; max-width: 100%; overflow-wrap: anywhere; }
  .head { font-size: ${s.head}mm; font-weight: 700; margin-top: ${s.gap}mm; }
  .head span { color: #e4572e; }
  .qr { display: block; width: ${s.qr}mm; height: ${s.qr}mm; margin-top: ${s.gap * 0.6}mm; }
  .link { font-size: ${s.small}mm; color: #555; margin-top: 1mm; }
  .phone { font-size: ${s.phone}mm; margin-top: ${s.gap * 0.8}mm; }
  .grow { flex: 1; }
  .powered { font-size: ${s.small * 0.85}mm; color: #777; letter-spacing: .04em; }
  .powered b { color: #e4572e; }
  @media print {
    html, body { background: #fff; }
    .bar { display: none; }
    .stage { padding: 0; display: block; }
    .fit { transform: none !important; width: auto !important; height: auto !important; }
    .sheet { box-shadow: none; break-inside: avoid; page-break-after: avoid; }
  }
</style></head>
<body>
<nav class="bar">
  <a href="?size=a4"${a5 ? "" : ' aria-current="page"'}>A4 poster</a>
  <a href="?size=a5"${a5 ? ' aria-current="page"' : ""}>A5 counter card</a>
  <button class="go" id="print" type="button">Print</button>
</nav>
<div class="stage"><div class="fit" id="fit"><div class="sheet" id="sheet">
  <div class="name">${esc(shop.name)}</div>
  <div class="head">Order ahead <span>—</span> scan here</div>
  ${qrSvg(url)}
  <div class="link">${esc(url.replace(/^https:\/\//, ""))}</div>
  ${phone}
  <div class="grow"></div>
  <div class="powered">Powered by <b>iTabs</b></div>
</div></div></div>
<script>
(() => {
  document.getElementById("print").addEventListener("click", () => window.print());
  // On a phone the sheet is wider than the screen: shrink the preview to fit.
  const fit = document.getElementById("fit"), sheet = document.getElementById("sheet");
  function size() {
    const avail = document.documentElement.clientWidth - 32;
    const k = Math.min(1, avail / sheet.offsetWidth);
    fit.style.transform = "scale(" + k + ")";
    fit.style.width = sheet.offsetWidth * k + "px";
    fit.style.height = sheet.offsetHeight * k + "px";
  }
  size();
  addEventListener("resize", size);
})();
</script>
</body></html>`;
}
