// Sondine for iPhone on the App Store (ADR 031): « Appairer un iPhone » shows
// it as a QR for the phone's camera, and opens it in the browser on a click.
// The app itself never calls it.

export const IPHONE_APP_STORE_URL = "https://apps.apple.com/app/id6833828045";

export function isIphoneAppStore(url: string): boolean {
  return url === IPHONE_APP_STORE_URL;
}
