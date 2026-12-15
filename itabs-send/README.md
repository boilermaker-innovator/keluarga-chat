# itabs-send (send.itabs.co)

A "Send to Claude" page for your phone. You type or paste a brief, add photos if you want, and tap **Send to Claude**. It arrives in Gmail as a `claude: …` email **from jgwynne7@gmail.com to itself**, so the hourly *Claude inbox* scheduled task picks it up the same as one you typed in Gmail.

| Path | What |
|---|---|
| `/` | the page. PIN-gated, installable as a home-screen app |
| `POST /api/send` | `{ brief, imageUrls[] }` → Gmail. Header `x-upload-pin`. Replies `{ ok: true, id, subject }` or `{ error }` |
| `POST /api/upload`, `POST /api/check-pin` | passed straight to click.itabs.co (`itabs-upload`) through a service binding |
| `/setup` | one-time Gmail connect (PIN-gated) |
| `GET /api/health` | `{ gmail: true/false }`: is Gmail connected? |

## How it works

1. **PIN:** the same `UPLOAD_PIN` as click.itabs.co/upload. This Worker has no PIN of its own. It asks `itabs-upload` through the `UPLOADER` service binding, so you have one PIN and one wrong-PIN limit (5 a minute per IP). It's saved in localStorage on the phone.
2. **Photos:** each one is resized to 2000px or less, turned into a JPEG in the browser (which also strips GPS data), then sent to the existing uploader. The uploader saves it to R2 and returns a link like `https://images.itabs.co/2026-12-15-claude-brief-ab12cd.jpg`. Image hosting is not rebuilt here.
3. **Email:** the Worker sends it through the **Gmail API** as you:
   - To and From: jgwynne7@gmail.com
   - Subject: `claude: <first 60 characters of the brief's first line>`, or `claude: quick brief` if the brief is under 3 characters
   - Body: the brief, a blank line, then each image link on its own line

**Why the Gmail API and not Resend or MailChannels?** The scheduled task only reads mail matching `from:jgwynne7@gmail.com … is:unread`. Resend, MailChannels and Cloudflare Email could only send from an itabs.co address, so the task would never see those emails, and its replies would go to the wrong address. The Gmail API sends as you, so the email is the same as one you typed. It costs nothing, needs no DNS changes, and uses the `gmail.send` scope only: it can send mail but can't read it. (MailChannels' free Workers sending also ended in 2024.)

**Routing tip:** the subject comes from your first line, so start a brief with `build:`, `research:`, `lead:` or `go:` and the task routes it exactly like `claude: build: …`.

## Deploy

```bash
cd itabs-send
npm install
npx wrangler deploy      # Worker + send.itabs.co custom domain
npm run check            # type-check and dry run, no upload
```

The first deploy is already done: send.itabs.co is live. `itabs-upload` must stay deployed, because the service binding points at it.

## Settings

The `[vars]` in `wrangler.toml` (not secret):

| Name | Value |
|---|---|
| `RECIPIENT` | `jgwynne7@gmail.com` |
| `IMAGE_BASE_URL` | `https://images.itabs.co` |

Secrets: Cloudflare dashboard → Workers → **itabs-send** → Settings → Variables and Secrets, or `npx wrangler secret put NAME`:

| Name | Where it comes from |
|---|---|
| `GMAIL_CLIENT_ID` | Google Cloud OAuth client (step 1 below) |
| `GMAIL_CLIENT_SECRET` | the same client |
| `GMAIL_REFRESH_TOKEN` | send.itabs.co/setup (step 2 below) |

There's no PIN secret here. The PIN is `UPLOAD_PIN` on `itabs-upload`.

### 1. Make a Google OAuth client (once, about 10 minutes, on a computer)

1. Go to console.cloud.google.com and create a project (e.g. "itabs-send").
2. **APIs & Services → Library →** enable **Gmail API**.
3. **OAuth consent screen** (Google Auth Platform → Branding / Audience): choose **External** and add your Gmail as a test user. Then go to **Audience** and press **Publish app** to put it **In production**. *If it stays in "Testing", Google expires the token after 7 days.* Google won't verify a personal app, so you'll see a "Google hasn't verified this app" screen once. Tap **Advanced → Go to …**.
4. **Clients → Create client → Web application.** Add this redirect URI: `https://send.itabs.co/oauth/callback`
5. Save the client ID and secret as `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` on itabs-send.

### 2. Connect Gmail (once, can be done on the phone)

1. Open **https://send.itabs.co/setup**, enter the PIN and tap **Continue to Google**. Sign in as jgwynne7@gmail.com and allow "Send email on your behalf".
2. The page shows a refresh token. Copy it and save it as the secret `GMAIL_REFRESH_TOKEN`. It isn't stored anywhere else.
3. To check: `https://send.itabs.co/api/health` should now show `"gmail": true`.

If Gmail access is ever revoked or expires, sending shows "Gmail access has expired…". Run `/setup` again and replace the secret.

## Add to home screen

- **iPhone (Safari):** open send.itabs.co, tap Share → **Add to Home Screen** → Add. It opens full-screen, without the Safari address bar.
- **Android (Chrome):** open send.itabs.co, tap ⋮ → **Add to Home screen** / **Install app**.

Enter the PIN once in the installed app. On iPhone, the home-screen app keeps its own storage, separate from Safari.

## Gotchas

- **A brief with no prefix only gets an echo reply.** The scheduled task's rules only act on `lead:`, `build:`, `research:`, `lead-build:` and `go:`. Anything else after `claude:` is treated as the echo test ("Got it — loop alive"). Use a prefix, or add a general "brief" handler to the scheduled task.
- **Unread state:** the task only reads unread mail. A message you send to yourself through the API is handled like one from Gmail compose, but check the first test message arrives unread in your inbox.
- **iPhone keyboard:** iOS won't open the keyboard by itself on page load, so tap the box once. Android and desktop focus it straight away.
- **Your draft is kept:** if a send fails, the brief stays in the box (saved on the phone). Photos that already uploaded are skipped when you tap Send again.
- **Limits:** 10 photos and 20,000 characters per brief. Photo links must be `images.itabs.co` uploads.
