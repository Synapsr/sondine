#!/bin/bash
# The App Store's captures (ADR 031): the demonstration's invented data on a
# 6.9-inch iPhone simulator, in English and in French, as PNGs in
# apps/ios/.build/captures/<language>. Creates the simulator « Sondine
# Captures 6.9 » once, and shuts it down afterwards.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
build="$here/.build"
name="Sondine Captures 6.9"

udid="$(xcrun simctl list devices -j | /usr/bin/python3 -c '
import json, sys
for devices in json.load(sys.stdin)["devices"].values():
    for d in devices:
        if d["name"] == sys.argv[1] and d["isAvailable"]:
            print(d["udid"]); raise SystemExit
' "$name")"
if [ -z "$udid" ]; then
  runtime="$(xcrun simctl list runtimes -j | /usr/bin/python3 -c '
import json, sys
runtimes = [r for r in json.load(sys.stdin)["runtimes"] if r["platform"] == "iOS" and r["isAvailable"] and r["identifier"].split(".iOS-")[1].replace("-", "").isdigit()]
print(sorted(runtimes, key=lambda r: [int(p) for p in r["version"].split(".")])[-1]["identifier"])')"
  udid="$(xcrun simctl create "$name" com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro-Max "$runtime")"
fi
trap 'xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true' EXIT
xcrun simctl bootstatus "$udid" -b >/dev/null
# Apple's usual status bar: 9:41, full battery and signal.
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3

for language in en fr; do
  result="$build/captures-$language.xcresult"
  rm -rf "$result" "$build/captures/$language"
  TEST_RUNNER_SONDINE_CAPTURES="$language" xcodebuild test \
    -project "$here/Sondine.xcodeproj" \
    -scheme Sondine \
    -destination "id=$udid" \
    -only-testing:SondineUITests/StoreCaptures \
    -derivedDataPath "$build/DerivedData" \
    -clonedSourcePackagesDirPath "$build/SourcePackages" \
    -resultBundlePath "$result" \
    CODE_SIGNING_ALLOWED=NO \
    -quiet
  xcrun xcresulttool export attachments --path "$result" --output-path "$build/captures/$language" >/dev/null
  # Each capture under its own name (1-home.png…); the rest of the export goes.
  /usr/bin/python3 - "$build/captures/$language" <<'PY'
import json, os, sys
folder = sys.argv[1]
for test in json.load(open(os.path.join(folder, "manifest.json"))):
    for attachment in test["attachments"]:
        name = attachment["suggestedHumanReadableName"].split("_")[0]
        if name[:1].isdigit():
            os.rename(os.path.join(folder, attachment["exportedFileName"]), os.path.join(folder, name + ".png"))
for entry in os.listdir(folder):
    if not entry[:1].isdigit():
        os.remove(os.path.join(folder, entry))
PY
  echo "captures: $build/captures/$language"
done
