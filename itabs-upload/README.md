# itabs-upload

Drop a photo, get a hosted `images.itabs.co` URL to paste into shop pages.

- **Page:** https://click.itabs.co/upload (`/` redirects there)
- **Storage:** Cloudflare R2 bucket `itabs-images`
- **Image URLs:** `https://images.itabs.co/YYYY-MM-DD-slug-abc123.jpg` (date in Perth time)

## Shop pages

The same Worker serves public ordering pages:

- `https://click.itabs.co/mamas`: Mama's Fish & Chips (`src/mamas.html`, from Muse's artifact
  "Mama's Fish & Chips · iTabs demo"). Orders go to `https://orders.itabs.co/order` with
  `venue: "mamas-fish-chips"` (staff screen: `orders.itabs.co/v/mamas-fish-chips`) and also open
  an email to Jon.

To add a shop, drop its HTML in `src/`, import it in `src/index.js`, add a route, and deploy.

## How it works

1. The page asks for the PIN once and keeps it in `localStorage` on that device ("Change PIN" clears it).
2. You drop a photo, tap **Choose photo**, or paste a screenshot. The page scales anything over
   2000px wide down to 2000px and re-encodes it as a JPEG at 85% quality. This also strips EXIF
   data, GPS location included. HEIC from the iPhone camera roll works in Safari.
3. `POST /api/upload` checks the PIN (a Worker secret, compared in constant time, with 5 wrong tries
   a minute per IP), accepts JPEG only and up to 10 MB, then saves the file to R2 with a one-year
   immutable cache header.
4. The page shows a thumbnail and the URL, copies the URL, and has a **Copy** button.

The filename slug comes from the optional "Name" box, or else from the photo's filename. It is
lowercased and uses hyphens only, and camera names like `IMG_4821` become `photo`.

## Deploy

```bash
cd itabs-upload
npx wrangler deploy
npx wrangler secret put UPLOAD_PIN   # first time, or to change the PIN
```

One-time Cloudflare setup (done 2026-12-09; bucket in the Oceania region):
- Enable R2 (Dashboard → R2 Object Storage).
- Create the bucket: `npx wrangler r2 bucket create itabs-images`
- Connect images.itabs.co: R2 → itabs-images → Settings → Custom Domains → add `images.itabs.co`.
  As a fallback, the Worker can also serve `images.itabs.co` itself (see `serveImage` in `src/index.js`).
