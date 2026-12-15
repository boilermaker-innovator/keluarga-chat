#!/usr/bin/env bash
# Deploy brew to the Cloudflare Pages project "itabs-brew" (https://itabs-brew.pages.dev/brew).
# Needs CLOUDFLARE_ACCOUNT_ID and a Cloudflare API token (CLOUDFLARE_API_TOKEN) with Pages edit access.
set -euo pipefail
cd "$(dirname "$0")"
python3 build-worker.py
ACC="${CLOUDFLARE_ACCOUNT_ID:-3b9bce36bb081555fd897654988084cc}"
AUTH=(); [ -n "${CLOUDFLARE_API_TOKEN:-}" ] && AUTH=(-H "Authorization: Bearer $CLOUDFLARE_API_TOKEN")
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/$ACC/pages/projects/itabs-brew/deployments" \
  "${AUTH[@]}" -F 'manifest={}' -F 'branch=main' \
  -F '_worker.js=@dist/_worker.js;filename=_worker.js;type=application/javascript+module' \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print('ok' if d.get('success') else d.get('errors'), (d.get('result') or {}).get('url',''))"
