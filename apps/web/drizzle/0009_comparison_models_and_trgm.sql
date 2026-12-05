ALTER TABLE "user_settings" ADD COLUMN "comparison_models" jsonb;
--> statement-breakpoint
-- Speeds up CJK substring (ILIKE) searches on Neon and Postgres 17.
-- Ignored where pg_trgm isn't installed (such as PGlite in tests).
DO $$
BEGIN
	CREATE EXTENSION IF NOT EXISTS pg_trgm;
	CREATE INDEX IF NOT EXISTS "articles_title_trgm_idx" ON "articles" USING gin ("title" gin_trgm_ops);
	CREATE INDEX IF NOT EXISTS "articles_text_content_trgm_idx" ON "articles" USING gin ("text_content" gin_trgm_ops);
	CREATE INDEX IF NOT EXISTS "summaries_tldr_trgm_idx" ON "summaries" USING gin ("tldr" gin_trgm_ops);
	CREATE INDEX IF NOT EXISTS "summary_translations_tldr_trgm_idx" ON "summary_translations" USING gin ("tldr" gin_trgm_ops);
EXCEPTION
	WHEN undefined_file OR feature_not_supported OR undefined_object OR insufficient_privilege THEN
		NULL;
END $$;
