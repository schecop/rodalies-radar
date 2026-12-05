ALTER TABLE "trips" ALTER COLUMN "train_number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ALTER COLUMN "departure_min" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "kind" text DEFAULT 'train' NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "windows" jsonb;