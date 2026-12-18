// GET /<slug>/menu: the tap-anywhere menu picture for a page built by /menu-in.
//
// It's made from the deployed shop page itself: /menu-in puts
//   <meta name="itabs-menu-photo" content="https://images.itabs.co/....jpg">
// in every page it builds. A page without that tag (any other shop) has no /menu.
// Tapping anywhere on the picture goes to the tracked link /s/<slug>?src=tap.
import { SITE, pageKey } from "./deploy.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export async function menuPhotoFor(slug, env) {
  if (!env.IMAGES) return null;
  const obj = await env.IMAGES.get(pageKey(slug));
  if (!obj) return null;
  const html = await obj.text();
  const m = html.match(/<meta\s+name=["']itabs-menu-photo["']\s+content=["']([^"']+)["']/i);
  if (!m) return null;
  const base = new URL(env.IMAGE_BASE_URL || "https://images.itabs.co").origin;
  let photo;
  try { photo = new URL(m[1].replace(/&amp;/g, "&")); } catch { return null; }
  if (photo.origin !== base) return null;
  return { photo: photo.href, name: (obj.customMetadata && obj.customMetadata.name) || slug };
}

export function tapPage(slug, shop) {
  const go = `${SITE}/s/${slug}?src=tap`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${esc(shop.name)} menu</title>
<meta property="og:title" content="${esc(shop.name)} menu">
<meta property="og:description" content="Tap the menu to open it on your phone.">
<meta property="og:image" content="${esc(shop.photo)}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@500;700&display=swap" rel="stylesheet">
<style>
 *{box-sizing:border-box}
 html,body{margin:0;background:#111;color:#fff;font:16px/1.4 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
 main{max-width:900px;margin:0 auto;padding:max(12px,env(safe-area-inset-top)) 12px max(16px,env(safe-area-inset-bottom))}
 h1{font-size:18px;margin:4px 2px 10px;font-weight:700}
 a.tap{display:block;position:relative;border-radius:14px;overflow:hidden;-webkit-tap-highlight-color:transparent;color:#fff;text-decoration:none}
 a.tap img{display:block;width:100%;height:auto}
 a.tap .hint{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);background:#e4572e;color:#fff;font-weight:700;
   padding:12px 20px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.35);white-space:nowrap;min-height:44px}
 a.tap:active{opacity:.9}
 p.small{color:#bbb;font-size:14px;margin:10px 2px 0}
 p.small a{color:#fff}
</style></head>
<body><main>
<h1>${esc(shop.name)}</h1>
<a class="tap" href="${esc(go)}" aria-label="Open the ${esc(shop.name)} menu">
<img src="${esc(shop.photo)}" alt="${esc(shop.name)} menu">
<span class="hint">Tap the menu to order</span>
</a>
<p class="small">Tap anywhere on the picture to open the menu on your phone. Powered by <a href="https://itabs.co">iTabs</a>.</p>
</main></body></html>`;
}
