#!/usr/bin/env bash
# Verify one executable in place, whether committed or freshly built.
set -euo pipefail
test -x bin/event && test ! -L bin/event
scratch=$(mktemp -d)
trap 'rm -f "$scratch/event-arm64" "$scratch/event-x86_64"; rmdir "$scratch"' EXIT
lipo bin/event -verify_arch arm64 x86_64
codesign --verify --strict --all-architectures bin/event
for arch in arm64 x86_64; do
  slice="$scratch/event-$arch"
  lipo bin/event -thin "$arch" -output "$slice"
  signature=$(codesign -dv --verbose=4 "$slice" 2>&1)
  grep -Fxq 'Signature=adhoc' <<< "$signature"
  bash vendor/event/scripts/verify-signature.sh "$slice"
done
bash scripts/check-event-options.sh
