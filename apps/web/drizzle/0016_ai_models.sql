CREATE TABLE "ai_models" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"short_label" text NOT NULL,
	"visibility" text DEFAULT 'discovered' NOT NULL,
	"supports_video" boolean DEFAULT false NOT NULL,
	"server_fallback" boolean DEFAULT false NOT NULL,
	"input_price_usd" numeric(12, 6),
	"output_price_usd" numeric(12, 6),
	"long_prompt_over_tokens" integer,
	"long_prompt_input_price_usd" numeric(12, 6),
	"long_prompt_output_price_usd" numeric(12, 6),
	"available" boolean DEFAULT true NOT NULL,
	"replaced_by_model_id" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ai_models_visibility_idx" ON "ai_models" USING btree ("visibility");
--> statement-breakpoint
CREATE INDEX "ai_models_provider_idx" ON "ai_models" USING btree ("provider");
--> statement-breakpoint
CREATE TABLE "ai_model_defaults" (
	"feature" text PRIMARY KEY NOT NULL,
	"model_id" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_model_defaults" ADD CONSTRAINT "ai_model_defaults_model_id_ai_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."ai_models"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ai_model_defaults" ADD CONSTRAINT "ai_model_defaults_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "ai_model_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_type" text NOT NULL,
	"model_id" text,
	"summary" text NOT NULL,
	"details" jsonb,
	"actor_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ai_model_history_created_at_idx" ON "ai_model_history" USING btree ("created_at" DESC);
--> statement-breakpoint
INSERT INTO "ai_models" (
	"id",
	"provider",
	"label",
	"short_label",
	"visibility",
	"supports_video",
	"server_fallback",
	"input_price_usd",
	"output_price_usd",
	"long_prompt_over_tokens",
	"long_prompt_input_price_usd",
	"long_prompt_output_price_usd",
	"available"
) VALUES
	('claude-opus-5-5', 'anthropic', 'Claude Opus 5.5', 'Opus', 'public', false, true, 4, 20, NULL, NULL, NULL, true),
	('claude-sonnet-5-5', 'anthropic', 'Claude Sonnet 5.5', 'Sonnet', 'public', false, true, 2, 10, NULL, NULL, NULL, true),
	('claude-haiku-5-5', 'anthropic', 'Claude Haiku 5.5', 'Haiku', 'public', false, false, 0.1, 0.5, 100000, 0.5, 2.5, true),
	('gemini-4-neon', 'google', 'Gemini 4 Neon', 'Neon', 'public', true, false, 3, 15, NULL, NULL, NULL, true),
	('gemini-4-hydrogen', 'google', 'Gemini 4 Hydrogen', 'Hydrogen', 'public', true, false, 1.5, 7.5, NULL, NULL, NULL, true)
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "ai_model_defaults" ("feature", "model_id") VALUES
	('summary', 'claude-sonnet-5-5'),
	('translation', 'claude-sonnet-5-5'),
	('qa', 'gemini-4-hydrogen'),
	('wordbook', 'gemini-4-hydrogen'),
	('youtube', 'gemini-4-hydrogen')
ON CONFLICT ("feature") DO NOTHING;
