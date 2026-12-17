ALTER TABLE `sondine_dictation_marks` ADD `pasted_text` text;--> statement-breakpoint
ALTER TABLE `sondine_dictations` ADD `pasted_text` text;--> statement-breakpoint
ALTER TABLE `sondine_dictations` ADD `cleanup` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sondine_dictation_marks` (
	`id` integer PRIMARY KEY,
	`uid` text NOT NULL UNIQUE,
	`started_wall_ms` integer NOT NULL,
	`ended_wall_ms` integer NOT NULL,
	`cancelled` integer NOT NULL,
	`paused` integer NOT NULL,
	`app_bundle_id` text,
	`pasted_text` text,
	`created_at_ms` integer NOT NULL,
	CONSTRAINT "sondine_dictation_marks_span_check" CHECK("ended_wall_ms" >= "started_wall_ms"),
	CONSTRAINT "sondine_dictation_marks_pasted_check" CHECK(length("pasted_text") <= 100000)
);
--> statement-breakpoint
INSERT INTO `__new_sondine_dictation_marks`(`id`, `uid`, `started_wall_ms`, `ended_wall_ms`, `cancelled`, `paused`, `app_bundle_id`, `created_at_ms`) SELECT `id`, `uid`, `started_wall_ms`, `ended_wall_ms`, `cancelled`, `paused`, `app_bundle_id`, `created_at_ms` FROM `sondine_dictation_marks`;--> statement-breakpoint
DROP TABLE `sondine_dictation_marks`;--> statement-breakpoint
ALTER TABLE `__new_sondine_dictation_marks` RENAME TO `sondine_dictation_marks`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sondine_dictations` (
	`id` integer PRIMARY KEY,
	`uid` text NOT NULL UNIQUE,
	`started_wall_ms` integer NOT NULL,
	`ended_wall_ms` integer NOT NULL,
	`engine_text` text NOT NULL,
	`text` text NOT NULL,
	`pasted_text` text,
	`cleanup` text,
	`model` text NOT NULL,
	`app_bundle_id` text,
	`outcome` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	CONSTRAINT "sondine_dictations_outcome_check" CHECK("outcome" in ('pasted', 'copied', 'secure_input', 'refused', 'none')),
	CONSTRAINT "sondine_dictations_span_check" CHECK("ended_wall_ms" >= "started_wall_ms"),
	CONSTRAINT "sondine_dictations_text_check" CHECK(length("text") <= 100000),
	CONSTRAINT "sondine_dictations_pasted_check" CHECK(length("pasted_text") <= 100000),
	CONSTRAINT "sondine_dictations_cleanup_check" CHECK("cleanup" in ('done', 'skipped', 'deadline', 'refused', 'failed', 'unavailable'))
);
--> statement-breakpoint
INSERT INTO `__new_sondine_dictations`(`id`, `uid`, `started_wall_ms`, `ended_wall_ms`, `engine_text`, `text`, `model`, `app_bundle_id`, `outcome`, `created_at_ms`) SELECT `id`, `uid`, `started_wall_ms`, `ended_wall_ms`, `engine_text`, `text`, `model`, `app_bundle_id`, `outcome`, `created_at_ms` FROM `sondine_dictations`;--> statement-breakpoint
DROP TABLE `sondine_dictations`;--> statement-breakpoint
ALTER TABLE `__new_sondine_dictations` RENAME TO `sondine_dictations`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `sondine_dictation_marks_started_idx` ON `sondine_dictation_marks` (`started_wall_ms`);--> statement-breakpoint
CREATE INDEX `sondine_dictations_started_idx` ON `sondine_dictations` (`started_wall_ms`);