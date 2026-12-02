CREATE TABLE `call_echoes` (
	`episode_id` integer NOT NULL,
	`mic_track_run_id` integer NOT NULL,
	`input_generation` integer NOT NULL,
	`decision` text NOT NULL,
	`check_lag_ms` integer,
	`check_correlation` real,
	`check_speech_ms` integer DEFAULT 0 NOT NULL,
	`check_ms` integer DEFAULT 0 NOT NULL,
	`derived_track_run_id` integer,
	`cancelled_audio_ms` integer DEFAULT 0 NOT NULL,
	`cancel_wall_ms` integer DEFAULT 0 NOT NULL,
	`cancel_cpu_ms` integer DEFAULT 0 NOT NULL,
	`tool_version` text,
	`made_at_ms` integer NOT NULL,
	CONSTRAINT `call_echoes_pk` PRIMARY KEY(`episode_id`, `mic_track_run_id`),
	CONSTRAINT `fk_call_echoes_episode_id_episodes_id_fk` FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_call_echoes_mic_track_run_id_track_runs_id_fk` FOREIGN KEY (`mic_track_run_id`) REFERENCES `track_runs`(`id`),
	CONSTRAINT `fk_call_echoes_derived_track_run_id_track_runs_id_fk` FOREIGN KEY (`derived_track_run_id`) REFERENCES `track_runs`(`id`),
	CONSTRAINT "call_echoes_decision_check" CHECK("decision" in ('headphones', 'no_leak', 'cancelled', 'no_audio', 'failed')),
	CONSTRAINT "call_echoes_derived_check" CHECK(("decision" = 'cancelled') = ("derived_track_run_id" is not null))
);
--> statement-breakpoint
CREATE TABLE `output_routes` (
	`id` integer PRIMARY KEY,
	`route` text NOT NULL,
	`started_wall_ms` integer NOT NULL,
	`ended_wall_ms` integer,
	CONSTRAINT "output_routes_route_check" CHECK("route" in ('speakers', 'headphones')),
	CONSTRAINT "output_routes_span_check" CHECK("ended_wall_ms" is null or "ended_wall_ms" >= "started_wall_ms")
);
--> statement-breakpoint
ALTER TABLE `track_runs` ADD `derived_from_run_id` integer REFERENCES track_runs(id);--> statement-breakpoint
CREATE INDEX `call_echoes_derived_idx` ON `call_echoes` (`derived_track_run_id`);--> statement-breakpoint
CREATE INDEX `output_routes_started_idx` ON `output_routes` (`started_wall_ms`);--> statement-breakpoint
CREATE INDEX `track_runs_derived_from_idx` ON `track_runs` (`derived_from_run_id`);