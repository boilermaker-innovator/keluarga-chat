# iTabs QA Rules v2

## BLOCKERS — won't deploy

### Technical
- dead-anchor — A button/link points to #id that (a) doesn't 
  exist, OR (b) exists but is empty in the server-rendered HTML 
  (QA sees the page before JavaScript runs)
- missing-menu — Page references a menu but no itemised menu 
  section exists
- placeholder-price — A menu-item price badge shown as "$0.00", 
  "TBD", "$X". Menu-item prices only: ignore elements whose 
  class or id contains "cart", "total", "subtotal" or "tally"
- unresolved-state — "Checking…", "Loading…", "Coming soon…" 
  in a live element. Fires in BOTH modes (live and demo) on 
  the same HTML
- missing-image — <img> with no src, empty src, or alt 
  "placeholder"
- broken-form — Required form fields with no submit destination

### Content
- demo-text-wrong-mode — Look for a "DEMO" label in the hero, 
  an above-fold banner, or the top of the page (detection is 
  the same in both modes). Live: "DEMO" there = blocker. 
  Demo: no "DEMO" label there = blocker.
- lorem-ipsum — Any lorem ipsum, "your text here", "insert X", 
  "shop name here"
- missing-hours — No opening hours anywhere
- inconsistent-phone — Two different phone numbers on same page
- missing-shop-name — Shop name only in <title>, not in 
  visible content

### Skill rule compliance
- wrong-phone-format — Phone not formatted 04XX XXX XXX
- missing-attribution — No iTabs footer attribution line

## WARNINGS — deploys with report

### Design clutter
- repeated-phone — Phone shown > 2 times
- repeated-hours — Hours shown > 2 times
- too-many-sections — More than 6 top-level sections

### Copy quality
- templated-copy — "Fresh from the kitchen", "Skip the queue", 
  "Oversized, crispy", "Most-loved X" — generic filler
- vague-pricing — "from $X" or "Regular $X" with no size/
  variation explanation
- hedged-pricing — "Confirm at the counter", "Price may vary"
- teaser-only — 3 or fewer items without a full menu below

### Mobile UX
- small-tap-target — Button/link/control < 44px square
- small-text — Body text < 14px
- cta-below-fold — Primary CTA not visible on first mobile screen

### Content gaps
- no-address — No street address or suburb
- no-hours-detail — Hours shown but no day-by-day breakdown
- no-about — No shop personality / why-us copy

### Catch-all
- uncatalogued — Something QA noticed that doesn't match any 
  rule above
