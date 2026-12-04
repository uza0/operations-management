CREATE TABLE `chat_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`room` text NOT NULL,
	`sender_event_member_id` text,
	`sender_user_id` text,
	`sender_name` text NOT NULL,
	`sender_role` text NOT NULL,
	`body` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sender_event_member_id`) REFERENCES `event_members`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`sender_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `chat_messages_room_idx` ON `chat_messages` (`event_id`,`room`,`created_at`);--> statement-breakpoint
ALTER TABLE `event_members` ADD `chat_muted_at` integer;