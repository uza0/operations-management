ALTER TABLE `users` ADD `totp_secret` text;--> statement-breakpoint
ALTER TABLE `users` ADD `totp_enabled_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `totp_recovery` text;--> statement-breakpoint
ALTER TABLE `users` ADD `totp_last_step` integer;