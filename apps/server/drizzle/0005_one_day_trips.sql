ALTER TABLE "notifications" DROP CONSTRAINT "notifications_trip_id_trips_id_fk";
--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "on_date" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE set null ON UPDATE no action;