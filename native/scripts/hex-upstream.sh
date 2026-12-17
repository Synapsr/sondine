#!/usr/bin/env bash
# What changed in Hex since the commit SondineAnnotate ports (ADR 065).
#
#   native/scripts/hex-upstream.sh <hex-checkout> [<commit>]
#
# <hex-checkout> is a clone of https://github.com/anomalyco/hex, kept outside
# this repository; <commit> defaults to the one UPSTREAM.md names. Lists the
# commits since it that touch the files UPSTREAM.md maps, then their diff.
# Reads only; changes nothing in either repository.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
upstream="$here/../Sources/SondineAnnotate/UPSTREAM.md"
hex="${1:?usage: hex-upstream.sh <hex-checkout> [<commit>]}"
base="${2:-$(sed -n 's/^\*\*Ported at:\*\* `\([0-9a-f]*\)`.*/\1/p' "$upstream")}"
[ -n "$base" ] || { echo "no commit in $upstream" >&2; exit 1; }

# Every Hex path the map names, once (macOS's bash 3.2 has no mapfile).
existing=()
while IFS= read -r path; do
  if git -C "$hex" cat-file -e "HEAD:$path" 2>/dev/null || git -C "$hex" cat-file -e "$base:$path" 2>/dev/null; then
    existing+=("$path")
  fi
done < <(grep -o '`\(crates\|src\)/[^`]*`' "$upstream" | tr -d '`' | sort -u)

echo "Hex $(git -C "$hex" rev-parse --short HEAD), ported at $base"
echo
git -C "$hex" log --oneline "$base..HEAD" -- "${existing[@]}"
echo
git -C "$hex" diff --stat "$base..HEAD" -- "${existing[@]}"
git -C "$hex" diff "$base..HEAD" -- "${existing[@]}"
