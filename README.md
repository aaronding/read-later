<picture>
  <source media="(prefers-color-scheme: dark)" srcset="packages/brand/logo/mark-dark.svg">
  <img src="packages/brand/logo/mark.svg" alt="" width="64">
</picture>

# ReadSooner

A personal read-later app and vocabulary notebook at [readsooner.com](https://www.readsooner.com). Save articles, newsletters, and YouTube videos to keep a clean copy alongside AI summaries, translations, Q&A, and an integrated Wordbook.

## Features

- **Save from anywhere:** Chrome/Firefox extension, Safari Shortcut (iPhone, iPad, Mac), Android Share menu, newsletter inbox address, or paste a link in the web app.
- **Clean reading & offline PWA:** Extracts readable HTML with Mozilla Readability + DOMPurify, supports custom light/dark themes and reading fonts, and caches kept articles in IndexedDB for offline reading.
- **AI reading tools:** Structured summaries (TL;DR, key points, tags), summary translations, live "Ask this article" Q&A, and YouTube transcript capture—with configurable AI models per feature and monthly usage limits.
- **Words (Wordbook):** Look up English words, phrases, or questions with AI explanations, optional second-language glosses, IPA/respelling pronunciation, personal notes, follow-up Q&A, Triage-style review, inline selection lookup across articles and lists, and CSV/Markdown/JSON export.
- **Search & languages:** Full-text, CJK, and typo-tolerant fuzzy search across Read and Words. UI available in English, French, Simplified Chinese, and Traditional Chinese.

## Repository layout

| Path | Description |
| --- | --- |
| `apps/web` | Next.js web app, API routes, Drizzle/Postgres schema, and background job worker |
| `apps/extension` | Manifest V3 browser extension for Chrome and Firefox |
| `apps/cron-worker` | Cloudflare Worker calling `/api/jobs/run` every 5 minutes |
| `apps/email-worker` | Cloudflare Email Worker for per-user newsletter ingestion |
| `packages/brand` | `APP_NAME` constant and SVG logo sources |
| `docs/` | Setup guides, extension/Shortcut guides, self-hosting guide, and [decisions](docs/decisions.md) |
| `Dockerfile`, `docker-compose.yml` | Single-server self-hosting setup |

## Local development

Requires **Node.js 24**, **pnpm**, and Git (no Docker required).

1. Install dependencies:
   ```sh
   corepack enable
   pnpm install
   ```
2. Copy `.env.example` to `.env` in the repo root and configure:
   - `APP_URL=http://localhost:3000`
   - `DATABASE_URL` (and `DATABASE_URL_UNPOOLED` for Neon migrations, or a local Postgres 17 DB)
   - `BETTER_AUTH_SECRET` and `JOBS_SECRET` (random 32-byte base64 strings)
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` ([setup guide](docs/setup/google-oauth.md))
   - `ALLOWED_EMAILS` (`*` or comma-separated emails) and `ADMIN_EMAILS`
   - AI provider key(s): `ANTHROPIC_API_KEY` and/or `GEMINI_API_KEY`
3. Run migrations and start the dev server:
   ```sh
   pnpm db:migrate
   pnpm dev
   ```
   Open <http://localhost:3000> and sign in with Google.

*To test locally without an AI API key, run `pnpm --filter web mock-claude` and set `ANTHROPIC_BASE_URL=http://127.0.0.1:4010` and `ANTHROPIC_API_KEY=mock` in `.env`.*

## Useful commands

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the web app with hot reload |
| `pnpm test` | Run unit and integration tests (uses in-memory PGlite, no DB needed) |
| `pnpm typecheck` | Type-check all workspace packages |
| `pnpm build` | Build the production web app |
| `pnpm db:migrate` | Apply Drizzle migrations |
| `pnpm db:generate` | Generate a new migration after editing `apps/web/src/db/schema.ts` |
| `pnpm worker` | Run the background job worker loop (self-hosted servers) |
| `pnpm extension:build` | Build Chrome (`dist`) and Firefox (`dist-firefox`) extension bundles |
| `pnpm icons` | Regenerate app and extension icons from `packages/brand/logo` |

## Deployment & devices

Runs on free tiers (Vercel, Neon, Cloudflare DNS/Workers/R2) except for pay-as-you-go AI API usage. Setup guides live in `docs/setup/`: [Neon](docs/setup/neon.md), [Google OAuth](docs/setup/google-oauth.md), [AI API keys](docs/setup/anthropic.md), [Vercel](docs/setup/vercel.md), [Cloudflare DNS](docs/setup/dns.md), [Cron Worker](docs/setup/cloudflare-worker-cron.md), and [R2 backups](docs/setup/r2-backups.md). For self-hosting on one server, see [docs/move-to-server.md](docs/move-to-server.md).

- **Extensions:** [Chrome Web Store](https://chromewebstore.google.com/detail/lhlopepajakngbkmamnknaenbmekikdm) ([guide](docs/chrome-extension.md)) · [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/readsooner/) ([guide](docs/firefox-extension.md))
- **Mobile & Safari:** [Safari Shortcut](docs/safari-shortcut.md) · Install as a PWA via **Add to Home Screen** on iOS/iPadOS/Android

## Security & decisions

- Every query is scoped to the signed-in user; access is gated by `ALLOWED_EMAILS` / `BLOCKED_EMAILS`.
- Personal access tokens are stored only as SHA-256 hashes and shown once.
- Server-side downloads block private/loopback/link-local addresses (including redirects), sanitize HTML with DOMPurify, and enforce a nonce-based CSP.
- Paywalls and logins are never bypassed; truncated pages are marked "Preview only".
- Architecture and product choices are documented in [docs/decisions.md](docs/decisions.md) and [BRIEF.md](BRIEF.md).
