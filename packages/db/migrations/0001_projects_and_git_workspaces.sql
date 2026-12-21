CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'general' NOT NULL,
	"host" text NOT NULL,
	"repo" text NOT NULL,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"land_mode" text DEFAULT 'on_ready' NOT NULL,
	"required_checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"limits_json" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "project_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "branch" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "pr_number" integer;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "base_sha" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "branch_sha" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "wip_sha" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "active_attempt" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "land_state" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "touched_paths" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "change_summary" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "merge_commit_sha" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "check_summary" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "seen_comment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "needs_person_reason" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_projects_owner" ON "projects" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_projects_owner_default" ON "projects" USING btree ("owner_id") WHERE "projects"."is_default";--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_tasks_project" ON "tasks" USING btree ("project_id");