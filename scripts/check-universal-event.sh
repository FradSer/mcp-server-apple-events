#!/usr/bin/env bash
# Verify one executable in place, whether committed or freshly built.
set -euo pipefail
test -x bin/event && test ! -L bin/event
scratch=$(mktemp -d)
trap 'rm -f "$scratch/event-arm64" "$scratch/event-x86_64"; rmdir "$scratch"' EXIT
case "${1:-}" in
  --release)
    codesign --verify --strict --all-architectures --check-notarization \
      -R='anchor apple generic and certificate leaf[subject.OU] = "GTL29ANKNP" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and notarized' bin/event
    ;;
  '') codesign --verify --strict --all-architectures bin/event ;;
  *) echo "Usage: $0 [--release]" >&2; exit 2 ;;
esac
# Extracting each slice also checks its presence on Xcode versions where
# lipo rejects multiple architectures in a single -verify_arch invocation.
for arch in arm64 x86_64; do
  slice="$scratch/event-$arch"
  lipo bin/event -thin "$arch" -output "$slice"
  if [[ -z "${1:-}" ]]; then
    signature=$(codesign -dv --verbose=4 "$slice" 2>&1)
    grep -Fxq 'Signature=adhoc' <<< "$signature"
  fi
  bash vendor/event/scripts/verify-signature.sh "$slice"
done
bash scripts/check-event-options.sh
