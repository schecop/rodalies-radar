CREATE TABLE "pending_schedule_notices" (
	"trip_id" uuid NOT NULL REFERENCES "trips"("id") ON DELETE cascade,
	"change_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("trip_id", "change_key")
);
