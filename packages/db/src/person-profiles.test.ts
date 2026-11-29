import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deletePerson, mergePeople } from "./people";
import {
  MAX_PHOTO_BYTES,
  personDescriptions,
  personLooks,
  personProfile,
  setPersonPhoto,
  setPersonProfile,
} from "./person-profiles";
import { t0, tempDatabase, type TempDatabase } from "./test-helpers";
import { UndoHistory } from "./undo-history";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

function person(name: string): number {
  const result = temp.db.client
    .prepare("INSERT INTO people (name, is_self, created_at_ms, updated_at_ms) VALUES (?, 0, ?, ?)")
    .run(name, t0, t0);
  return Number(result.lastInsertRowid);
}

/** The first bytes of a WebP, then anything: only the type is read. */
const webp = (size = 32) => {
  const bytes = Buffer.alloc(size);
  bytes.write("RIFF", 0, "latin1");
  bytes.write("WEBP", 8, "latin1");
  return bytes;
};
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe("person profiles (ADR 050)", () => {
  it("keeps a field left out, takes away one set to null, and drops an empty row", () => {
    const marie = person("Marie");
    expect(
      setPersonProfile(temp.db, {
        personId: marie,
        tint: 3,
        description: "  Ma sœur  ",
        nowMs: t0,
      }),
    ).toBe(true);
    expect(personProfile(temp.db, marie)).toMatchObject({ tint: 3, description: "Ma sœur" });
    expect(setPersonProfile(temp.db, { personId: marie, tint: 5, nowMs: t0 + 1 })).toBe(true);
    expect(personProfile(temp.db, marie)).toMatchObject({ tint: 5, description: "Ma sœur" });
    expect(personDescriptions(temp.db)).toEqual(new Map([[marie, "Ma sœur"]]));
    // An empty description and a colour out of the six are no field at all.
    setPersonProfile(temp.db, { personId: marie, description: "   ", tint: 9, nowMs: t0 + 2 });
    expect(personProfile(temp.db, marie)).toBeNull();
    expect(setPersonProfile(temp.db, { personId: 999, tint: 1, nowMs: t0 })).toBe(false);
  });

  it("takes a small JPEG, PNG or WebP by its bytes, and refuses anything else", () => {
    const marie = person("Marie");
    expect(setPersonPhoto(temp.db, { personId: marie, bytes: jpeg, nowMs: t0 })).toEqual({
      ok: true,
    });
    expect(personLooks(temp.db)).toEqual([
      { personId: marie, tint: null, photo: { bytes: jpeg, type: "image/jpeg" } },
    ]);
    const refused = { ok: false, reason: "refused" };
    expect(
      setPersonPhoto(temp.db, { personId: marie, bytes: Buffer.from("<svg/>"), nowMs: t0 }),
    ).toEqual(refused);
    expect(
      setPersonPhoto(temp.db, {
        personId: marie,
        bytes: webp(MAX_PHOTO_BYTES + 1),
        nowMs: t0,
      }),
    ).toEqual(refused);
    expect(personProfile(temp.db, marie)?.photo?.type).toBe("image/jpeg");
    expect(setPersonPhoto(temp.db, { personId: marie, bytes: null, nowMs: t0 })).toEqual({
      ok: true,
    });
    expect(personProfile(temp.db, marie)).toBeNull();
  });

  it("goes with the person", () => {
    const marie = person("Marie");
    setPersonProfile(temp.db, { personId: marie, description: "Collègue", nowMs: t0 });
    expect(deletePerson(temp.db, marie)).toBe(true);
    expect(personProfile(temp.db, marie)).toBeNull();
  });

  it("a merge keeps the profile that stays and fills it; undo brings both back", () => {
    const history = new UndoHistory(temp.db);
    const marie = person("Marie");
    const other = person("Marie D.");
    setPersonProfile(temp.db, { personId: marie, tint: 2, nowMs: t0 });
    setPersonProfile(temp.db, { personId: other, tint: 6, description: "Voisine", nowMs: t0 });
    setPersonPhoto(temp.db, { personId: other, bytes: webp(), nowMs: t0 });
    const before = [personProfile(temp.db, marie), personProfile(temp.db, other)];

    history.track(
      "people-merge",
      { level: "people", episodeIds: [], personIds: [marie, other] },
      () => mergePeople(temp.db, { personId: marie, otherId: other, nowMs: t0 + 10 }),
    );
    expect(personProfile(temp.db, marie)).toMatchObject({
      tint: 2,
      description: "Voisine",
      photo: { type: "image/webp" },
    });
    expect(personProfile(temp.db, other)).toBeNull();

    expect(history.undo(t0 + 20)).toMatchObject({ outcome: "undone" });
    expect([personProfile(temp.db, marie), personProfile(temp.db, other)]).toEqual(before);
  });
});
