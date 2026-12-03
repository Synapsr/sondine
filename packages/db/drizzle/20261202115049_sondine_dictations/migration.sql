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
CREATE INDEX `sondine_dictations_started_idx` ON `sondine_dictations` (`started_wall_ms`);