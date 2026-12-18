# itabs-upload (click.itabs.co)

One Cloudflare Worker for everything on **click.itabs.co**:

| Path | What |
|---|---|
| `/upload` | PIN-gated photo uploader → `images.itabs.co/<file>.jpg` |
| `/deploy` | PIN-gated form: put a shop page live from your phone (same PIN) |
| `POST /api/deploy` | the endpoint behind `/deploy`, for Muse to call directly. Runs a QA check first |
| `GET /api/qa-report` | PIN-gated QA stats for the last 7 days |
| `/<slug>` | a deployed shop page |
| `/<slug>/test-order` | one button that sends a $0 `ITX-` test order for that shop |
| `/<slug>/print` | printable QR poster: A4 poster, or `?size=a5` for a counter card. Public, no PIN |
| `/menu-in` | PIN-gated "Menu in, ordering page out" tool: menu photo → upload → Claude reads it → you check it → demo page deployed through `/api/deploy` (mode demo, QA runs as normal) → QR codes, stamped menu photo, 5 cm sticker |
| `POST /api/read-menu` | PIN-gated. `{ image_url }` (a photo from `/upload`) or `{ image_base64, media_type }` → `{ menu, usage }`. Claude Opus 5.5, low effort, 25 s timeout. Prices exactly as printed; unreadable items are `status: "unreadable"`, price `Ask in store` |
| `/s/<slug>?src=menu\|sticker\|tap` | tracked QR link: adds one row to D1 `scans` (shop, src, day: nothing personal), then 302 to `/<slug>`. Runs the insert after the redirect, so a DB failure never holds up a customer. Any other `src` is stored as `other` |
| `/stats` | PIN-gated scan counts per shop: this week (last 7 days, Perth), total, split by source, and a "Send to the owner" text. JSON at `GET /api/stats[?shop=<slug>]` |
| `/<slug>/menu` | tap-anywhere menu picture for a page built by `/menu-in` (read from the page's `itabs-menu-photo` meta tag); tapping goes to `/s/<slug>?src=tap`. 404 for other shops |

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
| `mode` | `live` (default) or `demo`: which "DEMO label" rule QA applies |
| `qa_override` | `1`: publish without QA (the form's "Override & deploy" when QA is unavailable) |
| `qa_run_id` + `false_positives` | re-send a blocked page with blockers marked as false positives: `[{"index": 0, "reason": "one line"}]` |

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
- Reserved slugs: `upload`, `deploy`, `api`, `images`, `admin`, `v`, `static`, `assets`, `test-order`, `print`, `stats`, `menu-in`. `/mamas` serves the bundled Mama's page unless a page is deployed as `mamas`.

## QA check (before anything goes live)

After the fields check out and **before** D1 or R2 is touched, `/api/deploy` sends the page to Claude Haiku (`claude-haiku-5-5`) with [`qa-prompt.md`](qa-prompt.md), [`qa-rules.md`](qa-rules.md) and the mode. Code: `src/qa.js`.

| QA says | What happens | HTTP |
|---|---|---|
| any blocker | **nothing is published**; the report comes back as `qa` with `qa_blocked: true` | 422 |
| warnings only | published; warnings shown under the links | 200/201 |
| clean | published as before | 200/201 |
| call failed / over 25 s | `{ "error": "QA unavailable", "detail": ... }`, nothing published; the form offers **Override & deploy** | 503 |
| no `ANTHROPIC_API_KEY` secret | published **without QA**; `qa.notice` says QA is off | 200/201 |

- Blockers can only use blocker ids from `qa-rules.md` (enforced with a JSON schema, then checked again in code). Anything else becomes a warning; unknown ids become `uncatalogued`.
- A code check backs up `dead-anchor`: an `<a href="#x">` where nothing in the page defines `x`.
- **Mark as false positive** (form) re-sends the same page with `qa_run_id`, so QA isn't called again. The page must be byte-identical and the report under a day old. When the last blocker is marked, the form asks **Override & publish**.
- **Copy fix message for Muse** builds one message from the open blockers.
- Pages over 400K characters (after inline images are stripped) come back as "QA unavailable" rather than being half-read.
- Cost: Haiku 5.5 is $0.10 per million input tokens and $0.50 per million output tokens. A 50 KB page is about 15K input tokens, so a call costs about 0.2¢. Each call's tokens and cost are in `qa_runs` and in the reply's `qa`.

To change what QA checks, edit `qa-prompt.md` / `qa-rules.md`, commit, deploy. Each `qa_runs` row records `qa-prompt.md@<sha>` / `qa-rules.md@<sha>` (stamped at build by `scripts/qa-version.mjs`; `-dirty` means uncommitted edits were deployed).

### `qa_runs` (itabs-orders D1)

One row per attempt: `id, shop_slug, timestamp, mode, blockers, warnings, result, fix_attempt, qa_prompt_version, qa_rules_version`, plus `qa_status, false_positives, warnings_acknowledged, html_sha256, model, duration_ms, input_tokens, output_tokens, cost_usd, error`. Schema: [`migrations/0001_qa_runs.sql`](migrations/0001_qa_runs.sql).

- `result`: `blocked`, `published`, `overridden` (QA skipped by override), `false_positive_override`, or `qa_unavailable` (the call failed; nothing published).
- `fix_attempt`: 1 + the slug's blocked runs since it last went live. A false-positive re-send keeps the attempt number of the run it re-sends.

### `GET /api/qa-report`

Header `x-upload-pin`. Last 7 days: `top_blockers` and `top_false_positives` (top 5 with counts), `clean_on_first_try_pct` (first attempts with no blockers **and** no warnings), `no_blockers_on_first_try_pct`, `avg_fix_attempts_per_shop` (attempt number each shop went live on), plus results, spend and average QA time.

```bash
curl -s https://click.itabs.co/api/qa-report -H "x-upload-pin: $PIN"
```

Test on Koko's Kitchen (demo, then live): `UPLOAD_PIN=... bash scripts/qa-koko-test.sh`.

## QR poster: `/<slug>/print`

Shows the shop name, "Order ahead — scan here", a QR code for `click.itabs.co/<slug>`, the link as text, "Or call <phone>" and "Powered by iTabs". Buttons at the top switch between **A4 poster** and **A5 counter card** and print. They're hidden on paper, and each size prints as exactly one page with no margins. The QR code is drawn on the server as SVG (`qrcode-generator`, error correction M), so it's sharp at any size and needs no scripts.

Name and phone come from the last deploy of that slug. A venue that's only in the orders database (never deployed here) still gets a poster, with its staff-screen name and no phone line.

## Deploying the Worker

From this folder: `npm install`, then `npx wrangler deploy` (needs a Cloudflare token with Workers, R2 and D1 edit). Secrets `UPLOAD_PIN` and `ANTHROPIC_API_KEY` are kept between deploys:

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

First time only, create the `qa_runs` table: `npx wrangler d1 execute itabs-orders --remote --file migrations/0001_qa_runs.sql`.

## Scans table

`migrations/0002_scans.sql` (applied to itabs-orders on 2026-12-18): `scans(id, shop, src, day)`.
