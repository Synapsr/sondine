import type { PlaybackRoute } from "@sondine/db";
import type { DevicesEvent } from "@sondine/protocol";

// Where the Mac plays sound now, from the helper's latest device list: the
// room hears speakers, not headphones. Headphones are the built-in jack
// (`hdpn`), Bluetooth (AirPods, headsets: a Bluetooth speaker is taken for
// headphones), or a device named so (a USB headset). Anything else, or no
// device list yet, counts as speakers: the microphone likely hears it.

export function outputRoute(devices: DevicesEvent | null): PlaybackRoute {
  const output = devices?.devices.find((device) => device.uid === devices.defaultOutputUid);
  if (output === undefined) return "speakers";
  if (output.dataSource === "hdpn") return "headphones";
  if (output.transport === "bluetooth" || output.transport === "bluetooth-le") return "headphones";
  if (/headphone|headset|casque|écouteur/i.test(`${output.uid} ${output.name}`)) {
    return "headphones";
  }
  return "speakers";
}

/**
 * Where a call's far voice went, for taking it out of the microphone (ADR
 * 055): headphones only when the device leaves no doubt (the headphone jack,
 * or a name that says so). A Bluetooth device of any other name may be a
 * speaker, so it counts as one: the microphone is then checked, never left
 * with a leak the level match would raise.
 */
export function callOutputRoute(devices: DevicesEvent | null): PlaybackRoute {
  const output = devices?.devices.find((device) => device.uid === devices.defaultOutputUid);
  if (output === undefined) return "speakers";
  if (output.dataSource === "hdpn") return "headphones";
  if (/headphone|headset|casque|écouteur|airpods|earpods|earbuds/i.test(output.name)) {
    return "headphones";
  }
  return "speakers";
}
