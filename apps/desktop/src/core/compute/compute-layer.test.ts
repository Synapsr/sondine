import { computeSettings, setComputeSettings } from "@sondine/db";
import { DICOW_MANIFEST, NEMOTRON_ARTIFACT, NEMOTRON_MANIFEST } from "@sondine/engines";
import { formatServerLink, generateKeyPair, respond, PROLOGUE } from "@sondine/engines/remote";
import type { Fetch, OpenReply } from "@sondine/engines/remote";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDb, type TempDb } from "../../../test/capture-fixture";
import { Database } from "../database";
import { Compute, computeLayer, type ComputeOptions, type ComputeService } from "./compute-layer";

let temp: TempDb;
beforeEach(() => {
  temp = tempDb();
});
afterEach(() => temp.cleanup());

const key = generateKeyPair();
const serverKey = key.publicKey.toString("base64url");
const token = Buffer.alloc(32, 9).toString("base64url");
const endpoint = "http://10.0.0.1:8443";

/** A server that answers every first message with `reply`; counts what it got. */
function answering(reply: OpenReply | null) {
  const asked: unknown[] = [];
  const answer: Fetch = async (_url, init) => {
    if (reply === null) throw new TypeError("down");
    const received = respond(key, init.body as Uint8Array, PROLOGUE);
    asked.push(JSON.parse(received.payload.toString()));
    const { message } = received.answer(Buffer.from(JSON.stringify(reply)));
    return new Response(new Uint8Array(message));
  };
  return { asked, fetch: answer };
}

const hello: OpenReply = {
  kind: "hello",
  modelSha256: NEMOTRON_ARTIFACT.sha256,
  engineVersion: NEMOTRON_MANIFEST.version,
  name: "atelier",
};

const compute = (options: ComputeOptions): Promise<ComputeService> =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* Compute;
    }).pipe(
      Effect.provide(computeLayer(options).pipe(Layer.provide(Layer.succeed(Database, temp.db)))),
    ),
  );

describe("where transcription runs", () => {
  it("is this Mac, and asks nobody anything", async () => {
    const server = answering(hello);
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    expect(service.status()).toEqual({
      destination: "device",
      deviceMode: "nemotron",
      own: null,
      beta: { available: true, joined: false, invited: false, reference: null },
    });
    expect(service.engine()).toBeNull();
    expect(service.choose("own")).toBe(false);
    expect(service.choose("beta")).toBe(false);
    expect(server.asked).toEqual([]);
  });

  it("moves to the user's machine once it answered, and back, and forgets it", async () => {
    const server = answering(hello);
    const service = await compute({ beta: null, fetch: server.fetch });
    let changes = 0;
    service.onChanged(() => (changes += 1));
    const link = formatServerLink({ endpoint, serverKey, token });
    expect(await service.connect(link)).toBe("connected");
    expect(service.status()).toMatchObject({
      destination: "own",
      own: { name: "atelier", host: "10.0.0.1:8443" },
    });
    expect(JSON.stringify(service.status())).not.toContain(token);
    const engine = service.engine();
    expect(engine?.capabilities.locality).toBe("remote");
    expect(service.engine()).toBe(engine);
    service.choose("device");
    expect(service.engine()).toBeNull();
    service.choose("own");
    service.disconnect();
    expect(service.status()).toMatchObject({ destination: "device", own: null });
    expect(changes).toBe(4);
  });

  it.each([
    ["nonsense", answering(hello), "bad-link"],
    [null, answering(null), "offline"],
    [null, answering({ kind: "refused", code: "unauthorized" }), "refused"],
    [null, answering({ kind: "refused", code: "mismatch" }), "mismatch"],
    [null, answering({ ...hello, modelSha256: "0" }), "mismatch"],
    [null, answering({ ...hello, engineVersion: "1" }), "mismatch"],
  ] as const)("changes nothing when it does not connect (%#)", async (text, server, outcome) => {
    const service = await compute({ beta: null, fetch: server.fetch });
    expect(await service.connect(text ?? formatServerLink({ endpoint, serverKey, token }))).toBe(
      outcome,
    );
    expect(service.status().destination).toBe("device");
  });

  it("lets a choice made meanwhile win over a server's late answer", async () => {
    const late = (reply: OpenReply) => {
      const server = answering(reply);
      let release = () => undefined as void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const held: Fetch = async (url, init) => {
        const response = await server.fetch(url, init);
        await gate;
        return response;
      };
      return { ...server, fetch: held, release };
    };
    const machine = late(hello);
    const service = await compute({ beta: null, fetch: machine.fetch });
    const connecting = service.connect(formatServerLink({ endpoint, serverKey, token }));
    service.choose("device");
    machine.release();
    expect(await connecting).toBe("cancelled");
    expect(service.status()).toMatchObject({ destination: "device", own: null });

    const place = late({ kind: "claimed", token });
    const beta = await compute({ beta: { endpoint, serverKey }, fetch: place.fetch });
    const joining = beta.joinBeta();
    beta.choose("device");
    place.release();
    expect(await joining).toBe("cancelled");
    expect(beta.status().beta.joined).toBe(false);
    // The place nobody wants any more is given back.
    expect(place.asked).toMatchObject([{ kind: "trial" }, { kind: "leave" }]);
  });

  it("takes a beta place in one call, keeps it, and gives it back", async () => {
    const claimed = answering({ kind: "claimed", token });
    const service = await compute({ beta: { endpoint, serverKey }, fetch: claimed.fetch });
    expect(await service.joinBeta()).toBe("joined");
    expect(service.status()).toMatchObject({ destination: "beta", beta: { joined: true } });
    service.choose("device");
    // The place is still this Mac's: no second one is asked for.
    expect(await service.joinBeta()).toBe("joined");
    expect(claimed.asked).toHaveLength(1);
    await service.leaveBeta();
    expect(service.status()).toMatchObject({ destination: "device", beta: { joined: false } });
    expect(claimed.asked).toHaveLength(2);
  });

  it("says the beta is full, closed or away, and stays on this Mac", async () => {
    for (const [server, outcome] of [
      [answering({ kind: "refused", code: "full" }), "full"],
      [answering({ kind: "refused", code: "closed" }), "closed"],
      [answering(null), "offline"],
    ] as const) {
      const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
      expect(await service.joinBeta()).toBe(outcome);
      expect(service.status().destination).toBe("device");
    }
    const none = await compute({ beta: null });
    expect(await none.joinBeta()).toBe("closed");
  });

  it("joins the cloud with an invite link or raw token, disconnects without server leave, releases prior open beta, and reads quota only when remote", async () => {
    const server = answering(hello);
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    expect(await service.quota()).toBeNull();
    expect(server.asked).toEqual([]);

    expect(await service.joinBeta("not-a-token")).toBe("bad-link");
    const otherServer = formatServerLink({
      endpoint: "http://10.0.0.2:8443",
      serverKey,
      token,
    });
    expect(await service.joinBeta(otherServer)).toBe("mismatch");

    // Propagates server refusals (`closed`, `busy`, `quota`, `unauthorized`) on invite join.
    for (const [code, expected] of [
      ["closed", "closed"],
      ["busy", "busy"],
      ["quota", "quota"],
      ["unauthorized", "refused"],
    ] as const) {
      const refused = await compute({
        beta: { endpoint, serverKey },
        fetch: answering({ kind: "refused", code }).fetch,
      });
      expect(await refused.joinBeta(token)).toBe(expected);
    }

    // Holding an open-beta place, then joining with an invite releases the old open-beta place.
    const oldToken = Buffer.alloc(32, 3).toString("base64url");
    setComputeSettings(
      temp.db,
      {
        destination: "beta",
        deviceMode: "nemotron",
        cloudEngine: "efficient",
        own: null,
        beta: { endpoint, serverKey, token: oldToken, name: "Sondine" },
      },
      1,
    );
    expect(await service.joinBeta(token)).toBe("joined");
    expect(service.status()).toMatchObject({
      destination: "beta",
      beta: { joined: true, invited: true },
    });
    expect(server.asked).toMatchObject([
      { kind: "hello", token },
      { kind: "leave", token: oldToken },
    ]);

    // The server erases the place: this Mac forgets it.
    const beforeLeave = server.asked.length;
    await service.leaveBeta();
    expect(service.status()).toMatchObject({
      destination: "device",
      beta: { joined: false, invited: false },
    });
    expect(server.asked.slice(beforeLeave)).toMatchObject([{ kind: "leave", token }]);

    // Quota is read on demand when remote.
    expect(await service.joinBeta(token)).toBe("joined");
    const quotaReply: OpenReply = {
      kind: "quota",
      plan: "trial",
      period: "total",
      usedSeconds: 600,
      limitSeconds: 3_600,
      extraSeconds: 0,
    };
    const quotaServer = answering(quotaReply);
    const withQuota = await compute({ beta: { endpoint, serverKey }, fetch: quotaServer.fetch });
    expect(await withQuota.quota()).toEqual({
      plan: "trial",
      period: "total",
      usedSeconds: 600,
      limitSeconds: 3_600,
      extraSeconds: 0,
    });
  });

  it("offers the Cloud's engines only when its server runs both (ADR 066)", async () => {
    const both: OpenReply = {
      kind: "engines",
      engines: [
        { id: DICOW_MANIFEST.id, version: "1", modelSha256: "a".repeat(64), weight: 1 },
        {
          id: NEMOTRON_MANIFEST.id,
          version: "1",
          modelSha256: NEMOTRON_ARTIFACT.sha256,
          weight: 1.5,
        },
      ],
    };
    setComputeSettings(
      temp.db,
      {
        destination: "beta",
        deviceMode: "nemotron",
        cloudEngine: "efficient",
        own: null,
        beta: { endpoint, serverKey, token, name: "Sondine" },
      },
      1,
    );
    const server = answering(both);
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    expect(await service.engines()).toEqual({
      offered: ["efficient", "multilingual"],
      weights: { efficient: 1, multilingual: 1.5 },
      chosen: "efficient",
    });
    expect(await service.setEngine("multilingual")).toEqual({
      offered: ["efficient", "multilingual"],
      weights: { efficient: 1, multilingual: 1.5 },
      chosen: "multilingual",
    });
    expect(computeSettings(temp.db).cloudEngine).toBe("multilingual");
    expect(server.asked).toEqual([
      { v: 1, at: expect.any(Number), kind: "engines", token },
      { v: 1, at: expect.any(Number), kind: "engines", token },
    ]);
    // A change of engine is a change of place: what waited for a busy server goes again.
    let changes = 0;
    service.onChanged(() => (changes += 1));
    await service.setEngine("multilingual");
    expect(changes).toBe(1);
    // One engine, or a server that does not say: nothing to choose.
    const one = await compute({
      beta: { endpoint, serverKey },
      fetch: answering({ kind: "engines", engines: [both.engines[0]!] }).fetch,
    });
    expect(await one.engines()).toEqual({ offered: [], weights: {}, chosen: "multilingual" });
    // A server that offers both but names no weight counts every hour as one.
    const unweighted = await compute({
      beta: { endpoint, serverKey },
      fetch: answering({
        kind: "engines",
        engines: both.engines.map(({ id, version, modelSha256 }) => ({ id, version, modelSha256 })),
      }).fetch,
    });
    expect(await unweighted.engines()).toMatchObject({
      weights: { efficient: 1, multilingual: 1 },
    });
    const old = await compute({
      beta: { endpoint, serverKey },
      fetch: answering({ kind: "refused", code: "mismatch" }).fetch,
    });
    expect(await old.engines()).toEqual({ offered: [], weights: {}, chosen: "multilingual" });
  });

  it("reads anything unclear as this Mac", () => {
    const stored = { endpoint, serverKey, token, name: "a" };
    setComputeSettings(
      temp.db,
      {
        destination: "own",
        deviceMode: "nemotron",
        cloudEngine: "efficient",
        own: stored,
        beta: null,
      },
      1,
    );
    expect(computeSettings(temp.db).destination).toBe("own");
    for (const value of ['{"destination":"own","own":null}', '{"destination":"moon"}', "[]"]) {
      temp.db.statement("UPDATE settings SET value = ? WHERE key = 'compute'").run(value);
      expect(computeSettings(temp.db).destination).toBe("device");
    }
  });

  it("keeps the light transcription the user picked for this Mac, and only that (ADR 062)", async () => {
    const service = await compute({ beta: null });
    expect(service.deviceMode()).toBe("nemotron");
    expect(service.choose("device", "light")).toBe(true);
    expect(service.status()).toMatchObject({ destination: "device", deviceMode: "light" });
    // Choosing this Mac again without a mode keeps the one chosen.
    expect(service.choose("device")).toBe(true);
    expect(service.deviceMode()).toBe("light");
    // DiCoW (ADR 067), chosen through the same procedure.
    expect(service.choose("device", "dicow")).toBe(true);
    expect(service.deviceMode()).toBe("dicow");
    temp.db
      .statement("UPDATE settings SET value = ? WHERE key = 'compute'")
      .run('{"destination":"device","deviceMode":"tiny"}');
    expect(service.deviceMode()).toBe("nemotron");
  });
});

describe("the Cloud's wave and payment (ADR 047)", () => {
  /** A server whose answer the test changes between calls. */
  function switching(first: OpenReply) {
    let reply = first;
    const server = answering(null);
    const fetch: Fetch = async (_url, init) => {
      const received = respond(key, init.body as Uint8Array, PROLOGUE);
      server.asked.push(JSON.parse(received.payload.toString()));
      const { message } = received.answer(Buffer.from(JSON.stringify(reply)));
      return new Response(new Uint8Array(message));
    };
    return { asked: server.asked, fetch, answer: (next: OpenReply) => (reply = next) };
  }

  it("reads how full the wave is, and nothing in a build without the Cloud", async () => {
    const server = switching({ kind: "wave", percent: 70, full: false });
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    expect(await service.wave()).toEqual({ percent: 70, full: false });
    expect(server.asked).toMatchObject([{ kind: "wave" }]);
    const none = await compute({ beta: null, fetch: server.fetch });
    expect(await none.wave()).toBeNull();
    expect(server.asked).toHaveLength(1);
  });

  it("takes a trial, then keeps the beta for a server without a wave", async () => {
    const server = switching({ kind: "claimed", token });
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    expect(await service.joinBeta()).toBe("joined");
    expect(server.asked).toMatchObject([{ kind: "trial" }]);

    await service.leaveBeta();
    server.answer({ kind: "refused", code: "closed" });
    const asked = server.asked.length;
    // The server refuses the trial: the Mac asks for the beta's place, refused too here.
    expect(await service.joinBeta()).toBe("closed");
    expect(server.asked.slice(asked)).toMatchObject([{ kind: "trial" }, { kind: "claim" }]);
  });

  it("asks for a Stripe page only with a place, and takes only Stripe's", async () => {
    const server = switching({ kind: "claimed", token });
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    expect(await service.billing({ page: "subscription", locale: "fr" })).toEqual({
      outcome: "closed",
    });
    expect(server.asked).toEqual([]);
    await service.joinBeta();
    server.answer({ kind: "page", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    expect(await service.billing({ page: "subscription", locale: "fr" })).toEqual({
      url: "https://checkout.stripe.com/c/pay/cs_test_1",
    });
    expect(server.asked.at(-1)).toMatchObject({
      kind: "checkout",
      item: "subscription",
      locale: "fr",
      token,
    });
    server.answer({ kind: "page", url: "https://example.com/pay" });
    expect(await service.billing({ page: "portal", locale: "en" })).toEqual({
      outcome: "mismatch",
    });
    server.answer({ kind: "refused", code: "not_allowed" });
    expect(await service.billing({ page: "topup", locale: "en" })).toEqual({
      outcome: "not-allowed",
    });
  });

  it("lets what waited for hours go once the server has some again", async () => {
    const server = switching({ kind: "claimed", token });
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    await service.joinBeta();
    let woken = 0;
    service.onHoursLeft(() => (woken += 1));
    const quota = (usedSeconds: number, extraSeconds = 0): OpenReply => ({
      kind: "quota",
      plan: "trial",
      period: "total",
      usedSeconds,
      limitSeconds: 3_600,
      extraSeconds,
    });
    server.answer(quota(3_600));
    await service.quota();
    expect(woken).toBe(0);
    server.answer(quota(3_600, 36_000));
    await service.quota();
    expect(woken).toBe(1);
  });
});

describe("a Cloud place the server keeps (ADR 047)", () => {
  it("keeps its link when the server refuses to erase it, and reads its plan from anywhere", async () => {
    const server = answering({ kind: "claimed", token });
    const service = await compute({ beta: { endpoint, serverKey }, fetch: server.fetch });
    await service.joinBeta();
    const refusing = answering({ kind: "refused", code: "bad_request" });
    const kept = await compute({ beta: { endpoint, serverKey }, fetch: refusing.fetch });
    await kept.leaveBeta();
    // Paid or used: this Mac stops sending to it, and keeps what reaches its plan.
    expect(kept.status()).toMatchObject({ destination: "device", beta: { joined: true } });
    const quota: OpenReply = {
      kind: "quota",
      plan: "cloud",
      period: "month",
      usedSeconds: 0,
      limitSeconds: 144_000,
      extraSeconds: 0,
    };
    const reading = answering(quota);
    const elsewhere = await compute({ beta: { endpoint, serverKey }, fetch: reading.fetch });
    expect(await elsewhere.quota()).toMatchObject({ plan: "cloud" });
    expect(reading.asked).toMatchObject([{ kind: "quota", token }]);
  });
});
