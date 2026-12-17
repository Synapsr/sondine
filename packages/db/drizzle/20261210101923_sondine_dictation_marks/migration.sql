CREATE TABLE `sondine_dictation_marks` (
	`id` integer PRIMARY KEY,
	`uid` text NOT NULL UNIQUE,
	`started_wall_ms` integer NOT NULL,
	`ended_wall_ms` integer NOT NULL,
	`cancelled` integer NOT NULL,
	`paused` integer NOT NULL,
	`app_bundle_id` text,
	`created_at_ms` integer NOT NULL,
	CONSTRAINT "sondine_dictation_marks_span_check" CHECK("ended_wall_ms" >= "started_wall_ms")
);
--> statement-breakpoint
CREATE INDEX `sondine_dictation_marks_started_idx` ON `sondine_dictation_marks` (`started_wall_ms`);