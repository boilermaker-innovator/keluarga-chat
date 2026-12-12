#!/usr/bin/env bash
# Runs the QA check on the Koko's Kitchen page in demo mode and in live mode,
# through the real click.itabs.co/api/deploy, and prints what QA found.
#   UPLOAD_PIN=xxxx bash scripts/qa-koko-test.sh
# Uses the page that is live now, so if a mode passes QA the re-publish
# changes nothing. Each run is logged in qa_runs like any deploy.
set -euo pipefail
: "${UPLOAD_PIN:?set UPLOAD_PIN}"
SITE="${SITE:-https://click.itabs.co}"
tmp="$(mktemp -d)"
curl -fsS "$SITE/kokos-kitchen" -o "$tmp/kokos.html"
for mode in demo live; do
  echo "=== $mode mode"
  curl -sS -o "$tmp/out-$mode.json" -w "HTTP %{http_code}, %{time_total}s\n" "$SITE/api/deploy" \
    -H "x-upload-pin: $UPLOAD_PIN" -F slug=kokos-kitchen -F "name=Koko's Kitchen" \
    -F "phone=0431 860 774" -F "mode=$mode" -F "html=@$tmp/kokos.html"
  node -e '
    const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const q = d.qa || {};
    if (d.error && !q.blockers) { console.log("error:", d.error, d.detail || ""); process.exit(0); }
    console.log(d.qa_blocked ? "BLOCKED (not published)" : "published", q.notice ? "- " + q.notice : "");
    for (const b of q.blockers || []) console.log("  BLOCKER", b.id.padEnd(22), b.where);
    for (const w of q.warnings || []) console.log("  warning", w.id.padEnd(22), w.where);
    if (q.input_tokens) console.log(`  ${q.model}: ${q.input_tokens} in + ${q.output_tokens} out tokens, $${q.cost_usd}, ${q.duration_ms} ms`);
  ' "$tmp/out-$mode.json"
done
echo "(raw replies in $tmp)"
