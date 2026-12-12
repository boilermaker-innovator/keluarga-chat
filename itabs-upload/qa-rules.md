# iTabs QA Rules v1

## BLOCKERS — won't deploy

### Technical
- dead-anchor — A button/link points to #id that doesn't exist
- missing-menu — Page references a menu but no itemised menu 
  section exists
- placeholder-price — Any price shown as "$0.00", "TBD", "$X"
- unresolved-state — "Checking…", "Loading…", "Coming soon…" 
  in a live element
- missing-image — <img> with no src, empty src, or alt 
  "placeholder"
- broken-form — Required form fields with no submit destination

### Content
- demo-text-wrong-mode — Live: "DEMO" in hero = blocker. 
  Demo: no "DEMO" label in hero = blocker.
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
