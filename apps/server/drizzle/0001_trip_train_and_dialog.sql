ALTER TABLE "trips" ADD COLUMN "line" text NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "train_number" text NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "dialog" jsonb;