CREATE TABLE `sondine_dictations` (
	`id` integer PRIMARY KEY,
	`uid` text NOT NULL UNIQUE,
	`started_wall_ms` integer NOT NULL,
	`ended_wall_ms` integer NOT NULL,
	`engine_text` text NOT NULL,
	`text` text NOT NULL,
	`model` text NOT NULL,
	`app_bundle_id` text,
	`outcome` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	CONSTRAINT "sondine_dictations_outcome_check" CHECK("outcome" in ('pasted', 'copied', 'secure_input', 'refused', 'none')),
	CONSTRAINT "sondine_dictations_span_check" CHECK("ended_wall_ms" >= "started_wall_ms"),
	CONSTRAINT "sondine_dictations_text_check" CHECK(length("text") <= 100000)
);
--> statement-breakpoint
ALTER TABLE `vocabulary_words` ADD `heard_as` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_vocabulary_words` (
	`id` integer PRIMARY KEY,
	`word` text NOT NULL,
	`key` text NOT NULL UNIQUE,
	`note` text,
	`heard_as` text DEFAULT '[]' NOT NULL,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	CONSTRAINT "vocabulary_words_word_check" CHECK(length("word") between 1 and 60),
	CONSTRAINT "vocabulary_words_key_check" CHECK(length("key") between 1 and 60),
	CONSTRAINT "vocabulary_words_note_check" CHECK("note" is null or length("note") <= 200),
	CONSTRAINT "vocabulary_words_heard_as_check" CHECK(json_valid("heard_as") and json_type("heard_as") = 'array' and json_array_length("heard_as") <= 10)
);
--> statement-breakpoint
INSERT INTO `__new_vocabulary_words`(`id`, `word`, `key`, `note`, `created_at_ms`, `updated_at_ms`) SELECT `id`, `word`, `key`, `note`, `created_at_ms`, `updated_at_ms` FROM `vocabulary_words`;--> statement-breakpoint
DROP TABLE `vocabulary_words`;--> statement-breakpoint
ALTER TABLE `__new_vocabulary_words` RENAME TO `vocabulary_words`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `sondine_dictations_started_idx` ON `sondine_dictations` (`started_wall_ms`);