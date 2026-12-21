CREATE TABLE "task_counters" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "saved_at" timestamp with time zone;--> statement-breakpoint
-- Start each owner's counter at the highest code already on the board.
INSERT INTO "task_counters" ("owner_id", "last_number")
SELECT "owner_id", MAX(COALESCE(substring("code" from '([0-9]+)$')::integer, 0))
FROM "tasks"
GROUP BY "owner_id";
