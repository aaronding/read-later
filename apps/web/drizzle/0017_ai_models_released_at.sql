ALTER TABLE "ai_models" ADD COLUMN IF NOT EXISTS "released_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "ai_models" SET "released_at" = '2026-09-22T00:00:00Z' WHERE "id" = 'claude-opus-5-5' AND "released_at" IS NULL;
--> statement-breakpoint
UPDATE "ai_models" SET "released_at" = '2026-09-28T00:00:00Z' WHERE "id" = 'claude-sonnet-5-5' AND "released_at" IS NULL;
--> statement-breakpoint
UPDATE "ai_models" SET "released_at" = '2026-10-07T00:00:00Z' WHERE "id" = 'claude-haiku-5-5' AND "released_at" IS NULL;
--> statement-breakpoint
UPDATE "ai_models" SET "released_at" = '2026-11-18T00:00:00Z' WHERE "id" = 'gemini-4-neon' AND "released_at" IS NULL;
--> statement-breakpoint
UPDATE "ai_models" SET "released_at" = '2026-11-12T00:00:00Z' WHERE "id" = 'gemini-4-hydrogen' AND "released_at" IS NULL;
