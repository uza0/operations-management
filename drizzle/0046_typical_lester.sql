CREATE TABLE `announcement_reads` (
	`announcement_id` text NOT NULL,
	`team_member_id` text NOT NULL,
	`seen_at` integer NOT NULL,
	FOREIGN KEY (`team_member_id`) REFERENCES `team_members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `announcement_reads_unique` ON `announcement_reads` (`announcement_id`,`team_member_id`);--> statement-breakpoint
CREATE TABLE `general_announcements` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`message` text NOT NULL,
	`priority` text DEFAULT 'NORMAL' NOT NULL,
	`audience` text DEFAULT 'ALL' NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`image_url` text,
	`image_expires_at` integer,
	`expires_at` integer,
	`audience_size` integer DEFAULT 0 NOT NULL,
	`created_by_id` text,
	`created_by_name` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `general_announcements_created_idx` ON `general_announcements` (`created_at`);