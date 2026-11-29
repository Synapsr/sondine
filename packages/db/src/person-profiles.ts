import type { Database } from "./database";
import { int, intOrNull, strOrNull, type Row } from "./rows";

// A person's profile (ADR 050): a colour among the six voice highlighters, the
// user's words on them, a small photo. All optional, one row per person, gone
// with them. Only the user writes it; a row with nothing left in it goes.

/** The voice highlighters a person may wear (tokens.css `--voice-1` to `--voice-6`). */
export const PERSON_TINTS = 6;
export const MAX_DESCRIPTION_CHARS = 500;
/** The window makes the photo small before it comes; anything larger is refused. */
export const MAX_PHOTO_BYTES = 65_536;

export const PHOTO_TYPES = ["image/webp", "image/jpeg", "image/png"] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

export interface PersonPhoto {
  readonly bytes: Buffer;
  readonly type: PhotoType;
}

export interface PersonProfile {
  readonly tint: number | null;
  readonly description: string | null;
  readonly photo: PersonPhoto | null;
  readonly updatedAtMs: number;
}

/** How a person shows: their colour and photo, when the user gave them. */
export interface PersonLook {
  readonly personId: number;
  readonly tint: number | null;
  readonly photo: PersonPhoto | null;
}

/** The image type the bytes are, by their first bytes; null for anything else. */
export function photoTypeOf(bytes: Uint8Array): PhotoType | null {
  const at = (offset: number, ...expected: number[]) =>
    expected.every((value, index) => bytes[offset + index] === value);
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  // « RIFF », four bytes of size, « WEBP ».
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

const isPhotoType = (type: string | null): type is PhotoType =>
  PHOTO_TYPES.some((known) => known === type);

function profileOf(row: Row): PersonProfile {
  const bytes = row["photo"];
  const type = strOrNull(row, "photo_type");
  return {
    tint: intOrNull(row, "tint"),
    description: strOrNull(row, "description"),
    photo:
      bytes instanceof Uint8Array && isPhotoType(type) ? { bytes: Buffer.from(bytes), type } : null,
    updatedAtMs: int(row, "updated_at_ms"),
  };
}

export function personProfile(db: Database, personId: number): PersonProfile | null {
  const row = db
    .statement(
      "SELECT tint, description, photo, photo_type, updated_at_ms FROM person_profiles WHERE person_id = ?",
    )
    .get(personId);
  return row === undefined ? null : profileOf(row);
}

/** Everyone who has a colour or a photo of their own. */
export function personLooks(db: Database): PersonLook[] {
  return db
    .statement(
      `SELECT person_id, tint, description, photo, photo_type, updated_at_ms FROM person_profiles
       WHERE tint IS NOT NULL OR photo IS NOT NULL ORDER BY person_id`,
    )
    .all()
    .map((row) => {
      const profile = profileOf(row);
      return { personId: int(row, "person_id"), tint: profile.tint, photo: profile.photo };
    });
}

/** The user's words on each person who has some, by id. */
export function personDescriptions(db: Database): Map<number, string> {
  return new Map(
    db
      .statement("SELECT person_id, description FROM person_profiles WHERE description IS NOT NULL")
      .all()
      .flatMap((row) => {
        const description = strOrNull(row, "description");
        return description === null ? [] : [[int(row, "person_id"), description] as const];
      }),
  );
}

const cleanDescription = (text: string | null) => {
  if (text === null) return null;
  const clean = text.trim().slice(0, MAX_DESCRIPTION_CHARS).trim();
  return clean === "" ? null : clean;
};

const cleanTint = (tint: number | null) =>
  tint !== null && Number.isInteger(tint) && tint >= 1 && tint <= PERSON_TINTS ? tint : null;

/** Writes a profile as it is, or takes the row away when nothing is left in it. */
export function writePersonProfile(
  db: Database,
  personId: number,
  profile: PersonProfile | null,
): void {
  if (
    profile === null ||
    (profile.tint === null && profile.description === null && profile.photo === null)
  ) {
    db.statement("DELETE FROM person_profiles WHERE person_id = ?").run(personId);
    return;
  }
  db.statement(
    `INSERT INTO person_profiles (person_id, tint, description, photo, photo_type, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (person_id) DO UPDATE SET tint = excluded.tint,
       description = excluded.description, photo = excluded.photo,
       photo_type = excluded.photo_type, updated_at_ms = excluded.updated_at_ms`,
  ).run(
    personId,
    profile.tint,
    profile.description,
    profile.photo?.bytes ?? null,
    profile.photo?.type ?? null,
    profile.updatedAtMs,
  );
}

const exists = (db: Database, personId: number) =>
  db.statement("SELECT 1 FROM people WHERE id = ?").get(personId) !== undefined;

/**
 * The colour and the words the user gave; a field left out stays as it is,
 * null takes it away. False when the person is gone.
 */
export function setPersonProfile(
  db: Database,
  input: {
    readonly personId: number;
    readonly tint?: number | null | undefined;
    readonly description?: string | null | undefined;
    readonly nowMs: number;
  },
): boolean {
  if (!exists(db, input.personId)) return false;
  const current = personProfile(db, input.personId);
  writePersonProfile(db, input.personId, {
    tint: input.tint === undefined ? (current?.tint ?? null) : cleanTint(input.tint),
    description:
      input.description === undefined
        ? (current?.description ?? null)
        : cleanDescription(input.description),
    photo: current?.photo ?? null,
    updatedAtMs: input.nowMs,
  });
  return true;
}

export type PhotoSet =
  | { readonly ok: true }
  /** `not-found`: the person is gone; `refused`: not a small JPEG, PNG or WebP. */
  | { readonly ok: false; readonly reason: "not-found" | "refused" };

/** The person's photo, or none (`bytes` null). Its type is read from the bytes. */
export function setPersonPhoto(
  db: Database,
  input: { readonly personId: number; readonly bytes: Uint8Array | null; readonly nowMs: number },
): PhotoSet {
  if (!exists(db, input.personId)) return { ok: false, reason: "not-found" };
  let photo: PersonPhoto | null = null;
  if (input.bytes !== null) {
    const type = photoTypeOf(input.bytes);
    if (type === null || input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_PHOTO_BYTES)
      return { ok: false, reason: "refused" };
    photo = { bytes: Buffer.from(input.bytes), type };
  }
  const current = personProfile(db, input.personId);
  writePersonProfile(db, input.personId, {
    tint: current?.tint ?? null,
    description: current?.description ?? null,
    photo,
    updatedAtMs: input.nowMs,
  });
  return { ok: true };
}

/** A merge (ADR 050): the person who stays keeps their profile, and takes what it lacks from the other. */
export function mergePersonProfiles(
  db: Database,
  personId: number,
  otherId: number,
  nowMs: number,
): void {
  const other = personProfile(db, otherId);
  if (other === null) return;
  const kept = personProfile(db, personId);
  writePersonProfile(db, personId, {
    tint: kept?.tint ?? other.tint,
    description: kept?.description ?? other.description,
    photo: kept?.photo ?? other.photo,
    updatedAtMs: nowMs,
  });
}
