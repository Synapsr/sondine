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
PRAGMA foreign_keys=ON;