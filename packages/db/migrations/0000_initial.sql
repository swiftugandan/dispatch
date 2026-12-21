CREATE TABLE IF NOT EXISTS "users" (
  "id" text PRIMARY KEY NOT NULL,
  "email" text NOT NULL UNIQUE,
  "display_name" text NOT NULL,
  "password_hash" text NOT NULL,
  "role" text DEFAULT 'member' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sessions" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_sessions_user" ON "sessions" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_sessions_expires" ON "sessions" ("expires_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_settings" (
  "owner_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "settings_json" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_overrides" (
  "owner_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "actor_id" text NOT NULL,
  "override_json" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_overrides_owner_id_actor_id_pk" PRIMARY KEY("owner_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tasks" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "code" text NOT NULL,
  "title" text NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "column_id" text DEFAULT 'backlog' NOT NULL,
  "priority" text DEFAULT 'medium' NOT NULL,
  "assignee_id" text DEFAULT 'none' NOT NULL,
  "live_status" text DEFAULT '' NOT NULL,
  "deliverable" text DEFAULT '' NOT NULL,
  "chief_notes" text DEFAULT '' NOT NULL,
  "revision_count" integer DEFAULT 0 NOT NULL,
  "sort_order" double precision DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_tasks_owner_order" ON "tasks" ("owner_id","sort_order");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_tasks_owner_updated" ON "tasks" ("owner_id","updated_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "task_id" text NOT NULL REFERENCES "tasks"("id") ON DELETE CASCADE,
  "owner_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "actor_id" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "detail" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_task_logs_owner_task" ON "task_logs" ("owner_id","task_id","created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chief_messages" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "sender" text NOT NULL,
  "content" text NOT NULL,
  "actions_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_chief_messages_owner" ON "chief_messages" ("owner_id","created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "libfx_checkpoints" (
  "owner_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "scope_id" text NOT NULL,
  "payload" bytea NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "model" text DEFAULT '' NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "libfx_checkpoints_owner_id_scope_id_pk" PRIMARY KEY("owner_id","scope_id")
);
--> statement-breakpoint
ALTER TABLE "libfx_checkpoints" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "libfx_checkpoints" ADD COLUMN IF NOT EXISTS "model" text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_connectors" (
  "owner_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "connector_id" text NOT NULL,
  "config_json" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mcp_connectors_owner_id_connector_id_pk" PRIMARY KEY("owner_id","connector_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "server_vault" (
  "owner_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "connector_id" text NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "iv" text NOT NULL,
  "tag" text NOT NULL,
  "ciphertext" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "server_vault_owner_id_connector_id_pk" PRIMARY KEY("owner_id","connector_id")
);
