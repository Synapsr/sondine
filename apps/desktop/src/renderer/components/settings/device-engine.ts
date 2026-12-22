import type { DeviceMode } from "@sondine/api";
import { m } from "../../paraglide/messages.js";

// This Mac's three engines in words (ADR 062, ADR 067): the card's name, and
// what its models step says first, in Settings and in the first run alike.

/** This Mac's engine as its card names it (ADR 067). */
export function deviceTitle(engine: DeviceMode): string {
  switch (engine) {
    case "nemotron":
      return m.compute_device_nemotron();
    case "dicow":
      return m.compute_device_efficient();
    case "light":
      return m.compute_device_light();
  }
}

/** What its models step says first. */
export function deviceIntro(engine: DeviceMode): string {
  switch (engine) {
    case "nemotron":
      return m.welcome_model_intro();
    case "dicow":
      return m.welcome_efficient_intro();
    case "light":
      return m.compute_device_light_detail();
  }
}
