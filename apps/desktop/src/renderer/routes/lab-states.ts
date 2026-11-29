// The flow lab's waits and errors (lab-state-route.tsx), apart so the router
// knows their paths without loading the page's chunk.
export const LAB_STATES = ["starting", "slow", "error", "pending"] as const;
export type LabState = (typeof LAB_STATES)[number];
