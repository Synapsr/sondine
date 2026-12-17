CREATE TABLE `journal_brief_citations` (
	`item_id` integer NOT NULL,
	`ord` integer NOT NULL,
	`segment_id` integer NOT NULL,
	CONSTRAINT `journal_brief_citations_pk` PRIMARY KEY(`item_id`, `ord`),
	CONSTRAINT `fk_journal_brief_citations_item_id_journal_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `journal_items`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `journal_items` ADD `brief_status` text;--> statement-breakpoint
ALTER TABLE `journal_items` ADD `brief_title` text;--> statement-breakpoint
ALTER TABLE `journal_items` ADD `brief_context` text;--> statement-breakpoint
ALTER TABLE `journal_items` ADD `brief_config` text;--> statement-breakpoint
CREATE INDEX `journal_brief_citations_segment_idx` ON `journal_brief_citations` (`segment_id`);