// A Cloud of invented data for the app's captures (apps/desktop
// scripts/ux/cloud-shots.ts): the real server, with a model that never runs
// and a Stripe that answers from memory. Nothing reaches Stripe or a card.
//
//   (cd apps/compute && npx vite build --ssr scripts/fake-cloud.ts --outDir <dir>)
//   node <dir>/sondine-compute.js <state-folder> <port>
//
// It prints `ready <endpoint> <key>`, then reads one scenario a line on its
// input and answers `ok <scenario>` once the state on disk says it:
//   reset | wave-70 | wave-full | trial | trial-done | subscribed | cancelling | past-due
//
// `reset` forgets every place, the app's too, and the claims counted per
// address (a new server on the same port): the flow lab (ADR 049) starts each
// step from it.

import { createInterface } from "node:readline";
import {
  DICOW_CAPABILITIES,
  DICOW_MANIFEST,
  DICOW_MODEL_SHA256,
  NEMOTRON_CAPABILITIES,
  NEMOTRON_MANIFEST,
  NEMOTRON_RESOURCES,
} from "@sondine/engines";
import { BillingService } from "../src/billing.ts";
import { ClientStore } from "../src/clients.ts";
import { createComputeServer, NEMOTRON_SERVED } from "../src/server.ts";
import { Sessions } from "../src/sessions.ts";
import type { StripeHttp } from "../src/stripe.ts";

const [stateDir, port = "8790"] = process.argv.slice(2);
if (stateDir === undefined) {
  console.error("fake-cloud.ts <state-folder> [port]");
  process.exit(1);
}

const HOUR = 3_600;
const DAY_MS = 86_400_000;
const clients = new ClientStore(stateDir);

const stripe: StripeHttp = {
  get: async () => ({ data: [] }),
  post: async (path) => ({
    id: "cs_test_shots",
    url: path.includes("portal")
      ? "https://billing.stripe.com/p/session/test_shots"
      : "https://checkout.stripe.com/c/pay/cs_test_shots",
  }),
};
// The prices are looked up once; a fake Stripe gives them straight away.
stripe.get = async (path) =>
  path === "/v1/prices"
    ? {
        data: [
          { id: "price_founder", lookup_key: "sondine_cloud_founder_monthly" },
          { id: "price_topup", lookup_key: "sondine_cloud_topup_10h" },
        ],
      }
    : { data: [] };

const billing = new BillingService(clients, {
  stripe,
  webhookSecret: "whsec_shots",
  publicUrl: `http://127.0.0.1:${port}`,
  termsUrl: { en: "https://sondine.app/terms", fr: "https://sondine.app/fr/terms" },
});
const sessions = new Sessions({
  engine: {
    manifest: NEMOTRON_MANIFEST,
    capabilities: NEMOTRON_CAPABILITIES,
    resources: NEMOTRON_RESOURCES,
    state: () => "ready",
    pid: () => undefined,
    load: async () => ({ loadMs: 0 }),
    unload: async () => undefined,
    transcribe: async () => {
      throw new Error("nothing is transcribed in the captures");
    },
  },
  known: (id) => clients.has(id),
});
// Both engines, DiCoW the default, as the Cloud runs them (ADR 066): Settings offers the choice.
const engines = [
  {
    id: DICOW_MANIFEST.id,
    version: DICOW_MANIFEST.version,
    modelSha256: DICOW_MODEL_SHA256,
    maxRequestSeconds: DICOW_CAPABILITIES.maxRequestSeconds,
  },
  NEMOTRON_SERVED,
];
const serve = () =>
  createComputeServer({ clients, sessions, billing, name: "Sondine", beta: null, engines });
let server = serve();

/** The place the app took: the newest trial that is not a filler. */
function appPlace(): string | null {
  const own = clients
    .list()
    .filter(({ client }) => client.name === "trial")
    .toSorted((a, b) => b.client.createdAt - a.client.createdAt);
  return own[0]?.id ?? null;
}

/** Places of other people, so that the wave is as full as asked. */
function fill(taken: number): void {
  clients.setWavePlaces(10);
  for (const { id, client } of clients.list()) if (client.name === "filler") clients.remove(id);
  for (let index = 0; index < taken; index += 1) clients.add("beta", "filler", { plan: "trial" });
}

function subscribe(id: string, status: "active" | "past_due", cancelAtPeriodEnd: boolean): void {
  const now = Date.now();
  clients.setBilling(id, {
    ...clients.billingOf(id),
    customer: "cus_shots",
    subscription: {
      id: "sub_shots",
      status,
      paidPeriodStart: now - 9 * DAY_MS,
      periodEnd: now + 21 * DAY_MS,
      cancelAtPeriodEnd,
    },
    topupSeconds: 10 * HOUR,
  });
}

function apply(scenario: string): void {
  const id = appPlace();
  switch (scenario) {
    case "reset":
      for (const { id } of clients.list()) clients.remove(id);
      clients.setWavePlaces(10);
      return;
    case "wave-70":
      return fill(7);
    case "wave-full":
      return fill(10);
    case "trial":
    case "trial-done":
      if (id === null) throw new Error("no place yet");
      clients.charge(
        id,
        scenario === "trial" ? 18 * 60 : 60 * 60 - (clients.quota(id)?.usedSeconds ?? 0),
      );
      return;
    case "subscribed":
    case "cancelling":
    case "past-due":
      if (id === null) throw new Error("no place yet");
      subscribe(id, scenario === "past-due" ? "past_due" : "active", scenario === "cancelling");
      // This period's hours: 12 h 40 used.
      clients.charge(id, 12 * HOUR + 40 * 60 - (clients.quota(id)?.usedSeconds ?? 0));
      return;
    default:
      throw new Error(`no scenario ${scenario}`);
  }
}

server.listen(Number(port), "127.0.0.1", () => {
  console.log(`ready http://127.0.0.1:${port} ${clients.key().publicKey.toString("base64url")}`);
});
for await (const line of createInterface({ input: process.stdin })) {
  const scenario = line.trim();
  if (scenario === "") continue;
  try {
    apply(scenario);
    if (scenario === "reset") {
      // A new server on the same port: the real one allows a few claims a day
      // from one address, and the lab claims at every step.
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      server = serve();
      await new Promise<void>((done) => server.listen(Number(port), "127.0.0.1", done));
    }
    console.log(`ok ${scenario}`);
  } catch (error) {
    console.log(`error ${scenario} ${String(error)}`);
  }
}
server.closeAllConnections();
server.close();
await sessions.stop();
