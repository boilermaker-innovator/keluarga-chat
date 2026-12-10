# itabs-upload (click.itabs.co)

One Cloudflare Worker for everything on **click.itabs.co**:

| Path | What |
|---|---|
| `/upload` | PIN-gated photo uploader → `images.itabs.co/<file>.jpg` |
| `/deploy` | PIN-gated form: put a shop page live from your phone (same PIN) |
| `POST /api/deploy` | the endpoint behind `/deploy`, for Muse to call directly |
| `/<slug>` | a deployed shop page |
| `/<slug>/test-order` | one button that sends a $0 `ITX-` test order for that shop |
| `/<slug>/print` | printable QR poster: A4 poster, or `?size=a5` for a counter card. Public, no PIN |

Before this folder existed, the Worker was only on Cloudflare. `src/index.js` was recovered from the deployed source map, with its comments intact.

## Deploy a shop page: `POST /api/deploy`

One call does three things:

1. Checks the PIN (the same `UPLOAD_PIN` as `/upload`, with 5 wrong tries a minute per IP).
2. Saves the HTML to `click.itabs.co/<slug>`, overwriting the old page if there is one. Pages are stored in R2 (`itabs-images`, key `pages/<slug>.html`) and served with `no-cache`, so a re-deploy shows on the next load.
3. Adds or updates the venue in the itabs-orders D1 `venues` table, so orders with `venue: "<slug>"` show on `orders.itabs.co/v/<slug>`.

Fields, as multipart/form-data or JSON:

| Field | |
|---|---|
| `pin` | upload PIN (or send header `x-upload-pin`) |
| `slug` | e.g. `troys-meats`: the page address **and** the venue id the page's orders must send |
| `name` | e.g. `Troy's Meats`: shown on the staff screen |
| `phone` | shop phone, e.g. `08 9455 1234` (the "Sorry, please call" line) |
| `html` | the page: a file, or the HTML as text |
| `staff_pin` | optional, 4-12 digits: sets the staff screen PIN |

```bash
curl -X POST https://click.itabs.co/api/deploy \
  -H "x-upload-pin: $PIN" \
  -F slug=troys-meats -F "name=Troy's Meats" -F "phone=08 9455 1234" \
  -F html=@troys-meats.html
```

Reply (201 for a new page, 200 when it overwrote one):

```json
{
  "live_url": "https://click.itabs.co/troys-meats",
  "staff_url": "https://orders.itabs.co/v/troys-meats",
  "order_test_url": "https://click.itabs.co/troys-meats/test-order",
  "print_url": "https://click.itabs.co/troys-meats/print",
  "slug": "troys-meats", "name": "Troy's Meats", "phone": "08 9455 1234",
  "page": "created", "venue": "created",
  "staff_pin": "123456",
  "warnings": []
}
```

- **`staff_pin`** comes back only when a venue is new, or when you send `staff_pin`. A re-deploy leaves the staff PIN and the shop's orders alone.
- **`warnings`** don't stop the deploy. They flag a page whose orders won't reach the staff screen: it doesn't post to `orders.itabs.co/order`, it sends a different `venue`, it has no `ITX-` order numbers, or the shop phone isn't in the page.
- Errors come back as `{ "error": "..." }`: 401 wrong PIN, 429 too many wrong PINs, 400 bad field, 413 over 5 MB, 502 D1 failed (in which case the page wasn't changed).
- Reserved slugs: `upload`, `deploy`, `api`, `images`, `admin`, `v`, `static`, `assets`, `test-order`, `print`. `/mamas` serves the bundled Mama's page unless a page is deployed as `mamas`.

## QR poster: `/<slug>/print`

Shows the shop name, "Order ahead — scan here", a QR code for `click.itabs.co/<slug>`, the link as text, "Or call <phone>" and "Powered by iTabs". Buttons at the top switch between **A4 poster** and **A5 counter card** and print. They're hidden on paper, and each size prints as exactly one page with no margins. The QR code is drawn on the server as SVG (`qrcode-generator`, error correction M), so it's sharp at any size and needs no scripts.

Name and phone come from the last deploy of that slug. A venue that's only in the orders database (never deployed here) still gets a poster, with its staff-screen name and no phone line.

## Deploying the Worker

From this folder: `npm install`, then `npx wrangler deploy` (needs a Cloudflare token with Workers, R2 and D1 edit). The secret `UPLOAD_PIN` is kept between deploys.
