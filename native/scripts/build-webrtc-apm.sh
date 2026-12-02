#!/usr/bin/env bash
# Builds WebRTC's audio processing (AEC3) for sondine-aec (ADR 055), from the
# pinned source release of webrtc-audio-processing (freedesktop, BSD-3-Clause)
# and the abseil-cpp release its meson wrap pins (Apache-2.0), each checked by
# sha256, with meson and ninja pinned by hash in a private virtualenv. Unlike
# ONNX Runtime there is no upstream binary to pin: the static library is
# built here once and cached.
#
# Output: native/.deps/webrtc-apm/{include,lib/libwebrtc-apm.a,licenses} (git-ignored).
# Usage: native/scripts/build-webrtc-apm.sh   (does nothing when the output is current)
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
native_dir="$(dirname "$script_dir")"
out="$native_dir/.deps/webrtc-apm"
cache="${SONDINE_BUILD_CACHE:-$HOME/Library/Caches/Sondine}/webrtc-apm"

version="2.1"
tarball="webrtc-audio-processing-${version}.tar.xz"
url="https://freedesktop.org/software/pulseaudio/webrtc-audio-processing/${tarball}"
sha256="ae9302824b2038d394f10213cab05312c564a038434269f11dbf68f511f9f9fe"
# The build tools, by hash (pip --require-hashes).
requirements="meson==1.10.1 --hash=sha256:fe43d1cc2e6de146fbea78f3a062194bcc0e779efc8a0f0d7c35544dfb86731f
ninja==1.13.0 --hash=sha256:fa2a8bfc62e31b08f83127d1613d10821775a0eb334197154c4d6067b7068ff1"
# Changes to this script, the pin or the flags rebuild the library.
stamp="$version $sha256 $(shasum -a 256 "${BASH_SOURCE[0]}" | awk '{print $1}')"

if [[ -f "$out/STAMP" && "$(cat "$out/STAMP")" == "$stamp" ]]; then
  exit 0
fi

sha256_of() { shasum -a 256 "$1" | awk '{print $1}'; }

mkdir -p "$cache"
if [[ ! -f "$cache/$tarball" || "$(sha256_of "$cache/$tarball")" != "$sha256" ]]; then
  echo "Downloading $url"
  curl --fail --location --silent --show-error --output "$cache/$tarball.partial" "$url"
  if [[ "$(sha256_of "$cache/$tarball.partial")" != "$sha256" ]]; then
    echo "sha256 mismatch for $tarball" >&2
    rm -f "$cache/$tarball.partial"
    exit 1
  fi
  mv "$cache/$tarball.partial" "$cache/$tarball"
fi

venv="$cache/venv"
if [[ ! -x "$venv/bin/meson" ]]; then
  python3 -m venv "$venv"
  printf '%s\n' "$requirements" > "$cache/requirements.txt"
  "$venv/bin/pip" install --quiet --require-hashes --only-binary=:all: -r "$cache/requirements.txt"
fi

export PATH="$venv/bin:$PATH"
# Sondine's floor (native/Package.swift: macOS 27, Apple silicon).
export MACOSX_DEPLOYMENT_TARGET=27.0
export CFLAGS="-arch arm64" CXXFLAGS="-arch arm64" LDFLAGS="-arch arm64"

work="$cache/work"
rm -rf "$work"
mkdir -p "$work"
tar -xf "$cache/$tarball" -C "$work"
source_dir="$work/webrtc-audio-processing-${version}"
# meson checks abseil's source and patch against the hashes in subprojects/abseil-cpp.wrap.
(cd "$source_dir" && "$venv/bin/meson" subprojects download)

build="$work/build"
"$venv/bin/meson" setup "$build" "$source_dir" \
  --buildtype=release -Ddefault_library=static -Db_ndebug=true >/dev/null
"$venv/bin/ninja" -C "$build" -j "${SONDINE_BUILD_JOBS:-2}" >/dev/null

rm -rf "$out"
mkdir -p "$out/lib" "$out/include" "$out/licenses"
# One archive: the audio processing library and the abseil parts it uses.
libtool -static -o "$out/lib/libwebrtc-apm.a" $(find "$build" -name '*.a' | sort) 2>/dev/null
absl_dir="$(find "$source_dir/subprojects" -maxdepth 1 -type d -name 'abseil-cpp-*' | head -1)"
(cd "$source_dir/webrtc" && find . \( -name '*.h' -o -name '*.inc' \) -print0 | cpio -0pdm "$out/include" 2>/dev/null)
(cd "$absl_dir" && find absl \( -name '*.h' -o -name '*.inc' \) -print0 | cpio -0pdm "$out/include" 2>/dev/null)
cp "$source_dir/COPYING" "$out/licenses/webrtc-audio-processing-COPYING"
cp "$source_dir/webrtc/PATENTS" "$out/licenses/webrtc-PATENTS"
cp "$absl_dir/LICENSE" "$out/licenses/abseil-cpp-LICENSE"
rm -rf "$work"
printf '%s' "$stamp" > "$out/STAMP"
echo "Built $out/lib/libwebrtc-apm.a"
