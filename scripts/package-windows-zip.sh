#!/usr/bin/env bash
# Build the portable Windows zip layout on Linux (used to verify packaging in CI).
# Usage: scripts/package-windows-zip.sh [version]
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

version="${1:-}"
if [[ -z "$version" ]]; then
  version="$(grep -m1 '^version' Cargo.toml | sed -E 's/.*"([^"]+)".*/\1/')"
fi

exe="target/release/chipcad.exe"
if [[ ! -f "$exe" ]]; then
  echo "Missing $exe. Cross-built Windows binaries are packaged on the Windows CI job." >&2
  echo "This script still checks that the license files exist." >&2
fi

required=(LICENSE LICENSE-MIT LICENSE-APACHE NOTICE THIRD_PARTY_NOTICES README.md assets/fonts/OFL.txt)
for rel in "${required[@]}"; do
  if [[ ! -f "$rel" ]]; then
    echo "Missing required packaging file: $rel" >&2
    exit 1
  fi
done

# LICENSE-APACHE must be the full Apache 2.0 text, including sections 5-9.
if ! grep -q "9. Accepting Warranty or Additional Liability" LICENSE-APACHE; then
  echo "LICENSE-APACHE looks truncated; expected the full Apache License 2.0 text." >&2
  exit 1
fi

echo "Packaging files present for ChipCAD v${version}:"
printf '  %s\n' "${required[@]}"
