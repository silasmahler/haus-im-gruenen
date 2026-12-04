#!/usr/bin/env bash
# Deploys stack haus-im-gruenen-calendar. Parameters not given keep their previous value (aws cloudformation deploy default).
# Usage: AWS_PROFILE=kreinn-mfa infra/calendar/deploy.sh [AdminEmails=a@b.de] [LoginDelivery=ses] [FeedBooking=https://…] [AlertEmail=…] …
# First deploy needs ExportToken=<openssl rand -hex 24>.
set -euo pipefail
cd "$(dirname "$0")"
node --test calendar.test.mjs >/dev/null
# The inline code (embedded in both functions) must keep the template under CloudFormation's
# 51,200-byte limit, so comment lines and indentation are dropped; the tests run again on that copy.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
python3 - "$work" <<'PY'
import sys
w = sys.argv[1]
lines = [l.strip() for l in open('handler.js')]
open(w + '/handler.js', 'w').write('\n'.join(l for l in lines if l and not l.startswith('//')) + '\n')
PY
cp calendar.test.mjs "$work/"
(cd "$work" && node --test calendar.test.mjs >/dev/null)
out="$work/template.yaml"
python3 - "$work" <<'PY'
import sys
w = sys.argv[1]
code = ''.join('          ' + l for l in open(w + '/handler.js'))
t = open('template.yaml').read().replace('__CODE__\n', code)
assert len(t.encode()) < 51200, f'template too large: {len(t.encode())} bytes'
open(w + '/template.yaml', 'w').write(t)
PY
params=()
for p in AdminEmails LoginDelivery SenderAddress FeedBooking FeedTraumferienwohnung ExportToken AlertEmail; do
  given=""
  for a in "$@"; do [[ "$a" == "$p="* ]] && given="$a"; done
  [[ -n "$given" ]] && params+=("$given")
done
aws cloudformation deploy --region eu-central-1 --stack-name haus-im-gruenen-calendar \
  --template-file "$out" --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --tags Project=haus-im-gruenen ${params[@]+--parameter-overrides} ${params[@]+"${params[@]}"}
aws cloudformation describe-stacks --region eu-central-1 --stack-name haus-im-gruenen-calendar --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output text
