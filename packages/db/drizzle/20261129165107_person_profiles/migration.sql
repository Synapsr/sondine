CREATE TABLE `person_profiles` (
	`person_id` integer PRIMARY KEY,
	`tint` integer,
	`description` text,
	`photo` blob,
	`photo_type` text,
	`updated_at_ms` integer NOT NULL,
	CONSTRAINT `fk_person_profiles_person_id_people_id_fk` FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON DELETE CASCADE,
	CONSTRAINT "person_profiles_tint_check" CHECK("tint" is null or "tint" between 1 and 6),
	CONSTRAINT "person_profiles_description_check" CHECK("description" is null or length(trim("description")) between 1 and 500),
	CONSTRAINT "person_profiles_photo_check" CHECK(("photo" is null and "photo_type" is null) or ("photo_type" in ('image/webp', 'image/jpeg', 'image/png') and length("photo") between 1 and 65536))
);
