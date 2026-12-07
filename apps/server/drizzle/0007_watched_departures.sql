CREATE TABLE "watched_departures" (
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"watched_trip_id" text NOT NULL,
	"service_date" text NOT NULL,
	"from_station_id" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"scheduled_departure" timestamp with time zone NOT NULL,
	"delay_sec" integer,
	PRIMARY KEY ("user_id", "watched_trip_id", "service_date", "from_station_id")
);
