#!/usr/bin/env bash
# Deploys stack haus-im-gruenen-calendar. Parameters not given keep their previous value (aws cloudformation deploy default).
# Usage: AWS_PROFILE=kreinn-mfa infra/calendar/deploy.sh [AdminEmails=a@b.de] [LoginDelivery=ses] [FeedBooking=https://…] …
# First deploy needs ExportToken=<openssl rand -hex 24>.
set -euo pipefail
cd "$(dirname "$0")"
node --test calendar.test.mjs >/dev/null
out=$(mktemp -t calendar).yaml
python3 - "$out" <<'PY'
import sys
code = ''.join('          ' + l if l.strip() else l for l in open('handler.js').readlines())
open(sys.argv[1], 'w').write(open('template.yaml').read().replace('__CODE__\n', code))
PY
params=()
for p in AdminEmails LoginDelivery SenderAddress FeedBooking FeedTraumferienwohnung ExportToken; do
  given=""
  for a in "$@"; do [[ "$a" == "$p="* ]] && given="$a"; done
  [[ -n "$given" ]] && params+=("$given")
done
aws cloudformation deploy --region eu-central-1 --stack-name haus-im-gruenen-calendar \
  --template-file "$out" --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --tags Project=haus-im-gruenen ${params[@]+--parameter-overrides} ${params[@]+"${params[@]}"}
rm -f "$out"
aws cloudformation describe-stacks --region eu-central-1 --stack-name haus-im-gruenen-calendar --query 'Stacks[0].Outputs[0].OutputValue' --output text
