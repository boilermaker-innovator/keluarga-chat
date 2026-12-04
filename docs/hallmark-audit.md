# Hallmark audit: Keluarga Chat site

Date: 2026-12-04. Scope: `site/index.html` (translator), `site/inbox.html` (WhatsApp inbox), `site/about.html` (swipe-card explainer).
This was done by hand against Hallmark's Floor rules and screenshots, because the linter script wasn't run in this session. It's a report only. No site files were changed.

## The read

- **What it's for:** a family member types English and sends polite Bahasa Indonesia on WhatsApp. They also read replies in the inbox.
- **What works and stays:** the translator and inbox share one calm system: warm off-white, one teal accent, real dark mode, 44px tap targets, sensible copy, visible focus rings. It already reads as a tool someone made, not a template.
- **What looks generated:** the About page. It's a different product visually: dark navy, purple gradients, purple "Contact" pill, tracked-caps labels, emoji icon, rainbow of tag colours.
- **What's broken:** the inbox shows the raw browser error "Failed to fetch" when the server can't be reached.

## Findings

### Floor (Hallmark's hard rules)

| # | Where | Finding |
|---|---|---|
| 11 | `site/about.html:39-44` | Purple/indigo gradients (`.hero-purple` etc.) and a purple Contact button. This is the #1 "AI-made" tell, and it clashes with the teal brand used everywhere else. |
| 11 | `site/about.html:116`, `site/inbox.html:294` | Emoji used as icons (💬, 📷 🎬 🎤 📄 📍). |
| 2 | `site/about.html:34` | `transition: all` on the cards. It should only animate `transform` and `opacity`. |
| 7 | all three pages | No `prefers-reduced-motion` fallback. This matters most on About (sliding cards), less on the toast fade. |
| 6 | `site/about.html` | No `:focus-visible` style on the nav arrows, Contact button or links. Keyboard users can't see where they are. |
| 9 | `site/index.html:149,156,160`, `site/inbox.html:102`, About tags ("LAYER 1 / WHAT IT IS", "THE BEST BIT") | Labels in tracked uppercase. Hallmark wants sentence case, a step smaller, no letter-spacing. |
| 10 | `site/index.html:328`, `site/inbox.html:190`, `site/about.html:114,125` | Middle-dot-joined strings ("WhatsApp inbox · About…", "Built by iTabs · Jon · …"). Also arrows glued to text ("Try the live page →"). |
| 1 | `site/about.html:47-63` and `site/inbox.html:105` | Literal colours outside the token block (`#67e8f9`, `#16161f`, `#2b8be0`…). The translator page gets this right. |
| 4 | all pages | No `overflow-x: clip` on `html`/`body`. It's low risk here, but it's a one-line fix. |

### Plain defects

- `site/inbox.html:336,349`: network failures show the browser's raw text ("Failed to fetch"). Map it to "Can't reach the inbox. Check your connection and try again."
- `site/about.html:125`: the footer prints Jon's personal mobile and Gmail on a public page. Fine if intended. Flagged in case it isn't.

### Fine as is (app-screen judgement)

- The translator is long on a phone because "Add a contact" is open by default when there are no contacts. That's acceptable for a first-run screen. Optionally collapse it once one contact exists (it may already).

## Lightest fix that settles it

- **Polish** (keep the look, fix only what Hallmark names) settles everything on the translator and inbox: drop the uppercase labels, add reduced-motion, tokenise the stray colours, swap emoji for text or simple SVG, fix the error message. About 30 minutes. Low risk.
- **Restyle About** (keep its swipe-card layout, re-skin it in the translator's teal and off-white system). This is the one change that makes the three pages feel like one product. Only a restyle or a full redesign fixes this. A polish can't.
- A full redesign isn't recommended. The core tool is already in good shape.
