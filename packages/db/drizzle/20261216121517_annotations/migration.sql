CREATE TABLE `context_annotation_files` (
	`item_id` integer NOT NULL,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`sha256` text NOT NULL,
	`bytes` integer NOT NULL,
	`media_type` text NOT NULL,
	CONSTRAINT `context_annotation_files_pk` PRIMARY KEY(`item_id`, `name`),
	CONSTRAINT `fk_context_annotation_files_item_id_context_annotations_item_id_fk` FOREIGN KEY (`item_id`) REFERENCES `context_annotations`(`item_id`) ON DELETE CASCADE,
	CONSTRAINT "context_annotation_files_role_check" CHECK("role" in ('film', 'frame', 'sheet'))
);
--> statement-breakpoint
CREATE TABLE `context_annotations` (
	`item_id` integer PRIMARY KEY,
	`start_us` integer NOT NULL,
	`end_us` integer NOT NULL,
	`manifest` text NOT NULL,
	`record` text NOT NULL,
	`film_expired_at_ms` integer,
	CONSTRAINT `fk_context_annotations_item_id_context_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `context_items`(`id`) ON DELETE CASCADE,
	CONSTRAINT "context_annotations_span_check" CHECK("end_us" >= "start_us")
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_context_items` (
	`id` integer PRIMARY KEY,
	`kind` text NOT NULL,
	`track_run_id` integer NOT NULL,
	`anchor_sample` integer NOT NULL,
	`span_start` integer,
	`span_end` integer,
	`body` text DEFAULT '' NOT NULL,
	`title` text,
	`file_sha256` text,
	`file_bytes` integer,
	`media_type` text,
	`preview` text,
	`transcript_run_id` integer,
	`search_text` text DEFAULT '' NOT NULL,
	`origin` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	CONSTRAINT `fk_context_items_track_run_id_track_runs_id_fk` FOREIGN KEY (`track_run_id`) REFERENCES `track_runs`(`id`),
	CONSTRAINT `fk_context_items_transcript_run_id_track_runs_id_fk` FOREIGN KEY (`transcript_run_id`) REFERENCES `track_runs`(`id`),
	CONSTRAINT "context_items_kind_check" CHECK("kind" in ('note', 'link', 'image', 'file', 'annotation')),
	CONSTRAINT "context_items_origin_check" CHECK("origin" in ('app', 'tray', 'agent', 'phone')),
	CONSTRAINT "context_items_preview_check" CHECK("preview" in ('jpeg', 'png')),
	CONSTRAINT "context_items_anchor_check" CHECK("anchor_sample" >= 0),
	CONSTRAINT "context_items_span_check" CHECK(("span_start" is null and "span_end" is null) or ("span_start" is not null and "span_end" > "span_start")),
	CONSTRAINT "context_items_file_check" CHECK(("kind" in ('image', 'file')) = ("file_sha256" is not null and "file_bytes" is not null and "media_type" is not null)),
	CONSTRAINT "context_items_preview_kind_check" CHECK("preview" is null or "kind" = 'image')
);
--> statement-breakpoint
INSERT INTO `__new_context_items`(`id`, `kind`, `track_run_id`, `anchor_sample`, `span_start`, `span_end`, `body`, `title`, `file_sha256`, `file_bytes`, `media_type`, `preview`, `transcript_run_id`, `search_text`, `origin`, `created_at_ms`, `updated_at_ms`) SELECT `id`, `kind`, `track_run_id`, `anchor_sample`, `span_start`, `span_end`, `body`, `title`, `file_sha256`, `file_bytes`, `media_type`, `preview`, `transcript_run_id`, `search_text`, `origin`, `created_at_ms`, `updated_at_ms` FROM `context_items`;--> statement-breakpoint
DROP TABLE `context_items`;--> statement-breakpoint
ALTER TABLE `__new_context_items` RENAME TO `context_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `context_items_anchor_idx` ON `context_items` (`track_run_id`,`anchor_sample`);--> statement-breakpoint
CREATE INDEX `context_items_span_idx` ON `context_items` (`track_run_id`,`span_start`) WHERE "context_items"."span_start" is not null;--> statement-breakpoint
CREATE INDEX `context_items_file_idx` ON `context_items` (`file_sha256`) WHERE "context_items"."file_sha256" is not null;--> statement-breakpoint
CREATE INDEX `context_items_transcript_idx` ON `context_items` (`transcript_run_id`) WHERE "context_items"."transcript_run_id" is not null;--> statement-breakpoint
CREATE INDEX `context_annotation_files_sha_idx` ON `context_annotation_files` (`sha256`);