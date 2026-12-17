CREATE TABLE `journal_done` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` integer NOT NULL,
	`episode_id` integer NOT NULL,
	`text` text NOT NULL,
	`who_ref` text,
	`to_ref` text,
	`start_ms` integer NOT NULL,
	CONSTRAINT `fk_journal_done_run_id_journal_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `journal_runs`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_journal_done_episode_id_episodes_id_fk` FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `journal_done_checks` (
	`done_id` integer NOT NULL,
	`item_id` integer NOT NULL,
	`verdict` text NOT NULL,
	`fingerprint` text NOT NULL,
	`by_provider` integer DEFAULT false NOT NULL,
	`made_at_ms` integer NOT NULL,
	CONSTRAINT `journal_done_checks_pk` PRIMARY KEY(`done_id`, `item_id`),
	CONSTRAINT `fk_journal_done_checks_done_id_journal_done_id_fk` FOREIGN KEY (`done_id`) REFERENCES `journal_done`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_journal_done_checks_item_id_journal_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `journal_items`(`id`) ON DELETE CASCADE,
	CONSTRAINT "journal_done_checks_verdict_check" CHECK("verdict" in ('same', 'other'))
);
--> statement-breakpoint
CREATE TABLE `journal_done_citations` (
	`done_id` integer NOT NULL,
	`ord` integer NOT NULL,
	`segment_id` integer NOT NULL,
	CONSTRAINT `journal_done_citations_pk` PRIMARY KEY(`done_id`, `ord`),
	CONSTRAINT `fk_journal_done_citations_done_id_journal_done_id_fk` FOREIGN KEY (`done_id`) REFERENCES `journal_done`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `journal_done_decline_spans` (
	`decline_id` integer NOT NULL,
	`side` text NOT NULL,
	`track_run_id` integer NOT NULL,
	`sample_start` integer NOT NULL,
	`sample_end` integer NOT NULL,
	`wall_start_ms` integer NOT NULL,
	`wall_end_ms` integer NOT NULL,
	CONSTRAINT `journal_done_decline_spans_pk` PRIMARY KEY(`decline_id`, `side`, `track_run_id`, `sample_start`),
	CONSTRAINT `fk_journal_done_decline_spans_decline_id_journal_done_declines_id_fk` FOREIGN KEY (`decline_id`) REFERENCES `journal_done_declines`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_journal_done_decline_spans_track_run_id_track_runs_id_fk` FOREIGN KEY (`track_run_id`) REFERENCES `track_runs`(`id`),
	CONSTRAINT "journal_done_decline_spans_side_check" CHECK("side" in ('promise', 'done'))
);
--> statement-breakpoint
CREATE TABLE `journal_done_declines` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`created_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `journal_done_run_idx` ON `journal_done` (`run_id`);--> statement-breakpoint
CREATE INDEX `journal_done_start_idx` ON `journal_done` (`start_ms`);--> statement-breakpoint
CREATE INDEX `journal_done_checks_item_idx` ON `journal_done_checks` (`item_id`);--> statement-breakpoint
CREATE INDEX `journal_done_citations_segment_idx` ON `journal_done_citations` (`segment_id`);--> statement-breakpoint
CREATE INDEX `journal_done_decline_spans_anchor_idx` ON `journal_done_decline_spans` (`track_run_id`,`sample_start`);--> statement-breakpoint
CREATE INDEX `journal_done_decline_spans_wall_idx` ON `journal_done_decline_spans` (`wall_start_ms`);