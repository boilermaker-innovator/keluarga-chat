# brew

Private tool for Jon, live at https://itabs-brew.pages.dev/brew (Cloudflare Pages project `itabs-brew`, on its own address so no other page shares its browser storage).

- `brew.html` is the page. Edit this file.
- `build-worker.py` wraps brew.html in a tiny Pages function (`dist/_worker.js`) that serves it as `text/html` with the security headers: noindex, no framing, and it can only talk to GitHub (api.github.com, raw.githubusercontent.com). It also redirects `/` to `/brew` and serves robots.txt.
- `deploy.sh` builds and deploys. It needs Cloudflare access (`CLOUDFLARE_API_TOKEN` with Pages edit, or a session where the Cloudflare credential is connected).

Rules sync to `boilermaker-innovator/itabs-brew-rules` / `rules.json`.
