# brew

Private tool for Jon. It's live at https://itabs-brew.pages.dev/brew (Cloudflare Pages project `itabs-brew`, separate from every other page so no other page shares its browser storage).

- `brew.html` is the page.
- `_headers` tells search engines not to index it, and only lets it talk to GitHub (api.github.com and raw.githubusercontent.com).
- `_redirects` sends `/` to `/brew`. `robots.txt` blocks crawlers.

Deploy: upload this folder to the `itabs-brew` Pages project (Cloudflare dashboard → Workers & Pages → itabs-brew → Create deployment → upload the `brew` folder).
Rules sync to `boilermaker-innovator/itabs-brew-rules` / `rules.json`.
