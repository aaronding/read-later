CREATE TABLE "user_wordbook_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"second_lang_enabled" boolean DEFAULT true NOT NULL,
	"second_lang" text DEFAULT 'zh-Hans' NOT NULL,
	"accent" text DEFAULT 'en-US' NOT NULL,
	"phonetic_format" text DEFAULT 'both' NOT NULL,
	"auto_save_on_define" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wordbook_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"term" text NOT NULL,
	"normalized_term" text NOT NULL,
	"ipa_us" text,
	"ipa_uk" text,
	"respelling" text,
	"register" text,
	"meaning" text NOT NULL,
	"second_lang_gloss" text,
	"second_lang_note" text,
	"second_lang" text,
	"examples" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"context_sentence" text,
	"article_id" uuid,
	"source_title" text,
	"source_url" text,
	"contrast" text,
	"collocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'learning' NOT NULL,
	"lookup_count" integer DEFAULT 1 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"last_reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_wordbook_settings" ADD CONSTRAINT "user_wordbook_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wordbook_entries" ADD CONSTRAINT "wordbook_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wordbook_entries" ADD CONSTRAINT "wordbook_entries_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_entries_user_term_idx" ON "wordbook_entries" USING btree ("user_id","normalized_term");
--> statement-breakpoint
CREATE INDEX "wordbook_entries_user_updated_idx" ON "wordbook_entries" USING btree ("user_id","updated_at" DESC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "wordbook_entries_article_id_idx" ON "wordbook_entries" USING btree ("article_id");
