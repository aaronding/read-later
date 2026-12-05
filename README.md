<picture>
  <source media="(prefers-color-scheme: dark)" srcset="packages/brand/logo/mark-dark.svg">
  <img src="packages/brand/logo/mark.svg" alt="" width="64">
</picture>

# ReadSooner

A personal read-later app in the spirit of Pocket. Save an article while you browse; the app keeps the original link, a clean copy of the article, and a short summary written by Claude or Gemini in the article's own language.

Its domain is readsooner.com. The display name is the `APP_NAME` constant in [`packages/brand/index.js`](packages/brand/index.js); change it there and everything follows, the browser extension included. The repository, the `@read-later` packages and the `readlater` database keep the working name, Read Later ([decision 117](docs/decisions.md)). The logo, in [`packages/brand/logo`](packages/brand/logo), doesn't spell out the name, so it can stay.

This is **stage 1**: one owner, Google sign-in, saving from Chrome, Firefox, Safari and Android, and reading and comparing summaries in the web app. The later stages (an invite-only beta, a public launch, native apps) are described in [BRIEF.md](BRIEF.md); nothing here rules them out.

## What's in the repository

| Path | What it is |
| --- | --- |
| `apps/web` | The Next.js app: pages, sign-in, the save API, background jobs, the worker process |
| `apps/extension` | The browser extension for Chrome and Firefox (Manifest V3, plain TypeScript) |
| `apps/cron-worker` | A tiny Cloudflare Worker that runs leftover jobs every 5 minutes |
| `packages/brand` | The display name, and the logo every icon is drawn from |
| `docs/` | Setup guides, the Shortcut and extension guides, the server guide, and [decisions](docs/decisions.md) |
| `Dockerfile`, `docker-compose.yml` | The one-server setup |
| `.github/workflows/backup.yml` | The nightly database backup to Cloudflare R2 |
| `.github/workflows/ci.yml` | Runs `pnpm typecheck` and `pnpm test` on pull requests and `main` |

## How it works

1. **Saving.** The extension, the Shortcut, Android's Share menu and the web app's paste box all end up at `POST /api/save` (or the same code behind it). The request is authenticated with a personal access token, stored as a `pending` article together with a job, and answered right away with "Saved".
2. **Background jobs.** Jobs live in a Postgres table and are claimed with `FOR UPDATE SKIP LOCKED` by one function, `processJobs()`. A job downloads the page if only a URL was sent (http and https only, private addresses blocked, with time and size limits), extracts the article with Mozilla Readability, sanitizes it with DOMPurify, applies the paywall rules, then queues a summary for each model wanted. Failures are retried with backoff.
3. **Who runs the jobs.** On Vercel, `processJobs()` runs right after each save through Next.js `after()`, and the Cloudflare Worker calls `/api/jobs/run` every 5 minutes as a safety net. On a server, a worker process runs it in a loop.
4. **Summaries.** Each summary is one Anthropic or Google Gemini API call that returns structured JSON: a one-sentence TL;DR, 3 to 5 short key points (more for longer articles) and 1 to 3 suggested tags, all in the article's language. Every row stores its tokens, estimated cost and time, so the five models (Claude Opus 5.5, Sonnet 5.5, Haiku 5.5, Gemini 4 Neon and Gemini 4 Hydrogen) can be compared side by side. Every answer a model gives, for summaries and translations alike, is also recorded in `ai_usage` with its model, tokens, cost and time; admins see each user's total by week, month and year in **Usage**. Each user may spend up to `AI_MONTHLY_LIMIT_USD` ($1 by default) a month; they see only the share used, are warned at 80%, and once it is used up their saves wait for Retry in the next month.
5. **Languages.** The app is in English, French, Simplified Chinese and Traditional Chinese (with Taiwan's usage), chosen in **Settings → Language** or, until then, from the browser. Summaries stay in each article's own language, and the reader can translate one into another of these languages, by the model that wrote it, up to three times per summary. Simplified and Traditional Chinese count as one language there: a Chinese summary can go to English or French, an English one to either Chinese. See [Translations](#translations).

6. **The site.** Signed out, `/` is a homepage, and `/about`, `/privacy` and `/help` can be read too; the footer on every page links to them, and visitors choose the language and theme at the top of each page. About has a feedback form for signed-in users, account deletion requests included, and shows visitors who aren't signed in the address `contact@readsooner.com`; admins read the messages in **Feedback** and see the deployed version on About. Help holds the step-by-step guides for each device. Search engines are offered those pages through `robots.txt` and a sitemap, and a shared link to them shows a picture of the homepage ([decisions 146 to 148](docs/decisions.md)). The privacy policy states only what the code does, so a change to what the app keeps, sends or for how long means changing the policy too, in every language ([decisions 125 to 129 and 142](docs/decisions.md)).
7. **Offline reading.** The app installs as a web app, and a hand-written service worker, `apps/web/public/sw.js`, keeps one page, `/offline`, so it opens without a connection, installed or in a browser tab. **Keep offline**, next to Open original in the reader, stores the article's clean copy and summary in the browser's IndexedDB; each signed-in page brings kept copies up to date through `POST /api/offline`, and drops those deleted elsewhere. Offline, any page leads to `/offline`, which lists the kept articles and opens them in a reader, without pictures; Archive, Favorite and Delete wait for a connection. Kept articles belong to the account that kept them, and signing out removes them ([decisions 151 to 157](docs/decisions.md)).

## Local development (Windows, macOS or Linux)

You need **Node.js 24**, **pnpm** and Git. Docker is not needed.

1. Enable pnpm (it ships with Node) and install the dependencies:

   ```sh
   corepack enable
   pnpm install
   ```

   On Windows, `corepack enable` may need a terminal opened as administrator. If it fails, `npm install -g pnpm` works too.

2. Get a database. Either:
   - **a Neon branch** (easiest on Windows): copy `.env.example` to `.env` first (step 3), then create a `dev` branch of your Neon project and run `neon checkout dev`, which writes its connection strings into `.env` (see [docs/setup/neon.md](docs/setup/neon.md)). Without a `.env`, the Neon CLI writes `.env.local` instead, which the app reads ahead of `.env`. Or:
   - **a local Postgres 17**, with a database named `readlater`.

3. Copy `.env.example` to `.env` in the repository root and fill it in. For local work:
   - `APP_URL=http://localhost:3000`
   - `DATABASE_URL`: the connection string from step 2. With Neon, `neon checkout` has already written it, together with the direct string the migrations use, `DATABASE_URL_UNPOOLED`.
   - `BETTER_AUTH_SECRET` and `JOBS_SECRET`: random strings. In PowerShell or any terminal:
     `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: a Google OAuth client that allows `http://localhost:3000` (see [docs/setup/google-oauth.md](docs/setup/google-oauth.md)).
   - `ALLOWED_EMAILS`: your Google account's email, or `*` to let anyone with a Google account sign in. `BLOCKED_EMAILS` then keeps particular accounts out.
   - `ADMIN_EMAILS`: your email again, to see each summary's cost, Compare models, comparison mode and the AI usage report.
   - `ANTHROPIC_API_KEY`: your Claude API key, or use the mock below.
   - `GEMINI_API_KEY`: optional, your Gemini API key from Google AI Studio if you use Gemini 4 Neon or Gemini 4 Hydrogen.

4. Create the tables, then start the app:

   ```sh
   pnpm db:migrate
   pnpm dev
   ```

   Open <http://localhost:3000> and sign in with Google.

5. Try the [Chrome extension](docs/chrome-extension.md), loaded unpacked: set its server URL to `http://localhost:3000` and click **Connect**. Only an extension loaded unpacked (or as a temporary add-on in Firefox) shows that field; installed from a store, it always uses `https://www.readsooner.com`. Or paste a link into the Inbox.

**Trying it without a Claude API key.** `pnpm --filter web mock-claude` starts a local stand-in for the Claude API that returns made-up summaries in the real streaming format. In `.env`, set `ANTHROPIC_BASE_URL=http://127.0.0.1:4010` and `ANTHROPIC_API_KEY=mock`, and restart `pnpm dev`. Everything else runs for real, and nothing is billed. Remove both lines to use Claude.

> Variables that are already set in your environment take precedence over `.env`. If something behaves as though your `.env` is ignored, check for a system-wide `ANTHROPIC_BASE_URL` or `DATABASE_URL`.

### Useful commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs the web app with hot reload (jobs run in `after()`) |
| `pnpm test` | Runs every package's tests |
| `pnpm typecheck` | Type-checks every package |
| `pnpm build` | Builds the web app for production (it downloads the reading fonts from Google Fonts, so it needs internet access) |
| `pnpm db:migrate` | Applies database migrations to `DATABASE_URL_UNPOOLED`, or to `DATABASE_URL` when that isn't set |
| `pnpm db:generate` | Creates a new migration after changing `apps/web/src/db/schema.ts` |
| `pnpm worker` | Runs the background worker loop (only needed on a server) |
| `pnpm extension:build` | Builds the extension for Chrome into `apps/extension/dist`, with `dist.zip` for the Chrome Web Store, and for Firefox into `apps/extension/dist-firefox`, with `dist-firefox.zip` for addons.mozilla.org |
| `pnpm icons` | Redraws the app and extension icons from the logo in `packages/brand/logo` |
| `pnpm --filter web home-images` | Retakes the homepage's screenshots, and the picture a shared link shows, from the app running at `APP_URL`, with a demo account in a local `DATABASE_URL`, using the installed Chrome (or `CHROMIUM_PATH`) |

### Tests

`pnpm test` runs the unit tests (URL normalization, address blocking, paywall rules, extraction against saved sample pages, the job queue, the translations' completeness, the kept articles' storage in a stand-in IndexedDB, and the service worker's answers to requests, run in a sandbox) and an integration test of save → job → summary with Claude and Gemini mocked. They use [PGlite](https://pglite.dev), an in-memory Postgres, so they need no database.

The service worker is registered only by a production build, since under `pnpm dev` it would keep files that hot reloading replaces. To try offline reading, run `pnpm build && pnpm start`, keep an article, then turn the connection off (in Chrome's developer tools, **Network → Offline**).

One extra test proves that concurrent workers never take the same job, and it needs a real Postgres. It runs only when `TEST_DATABASE_URL` is set. **It drops and recreates every table in that database**, so point it at an empty throwaway database, never at your real one:

```sh
# macOS and Linux
TEST_DATABASE_URL=postgres://postgres@localhost:5432/readlater_test pnpm --filter web test
# Windows PowerShell
$env:TEST_DATABASE_URL="postgres://postgres@localhost:5432/readlater_test"; pnpm --filter web test
```

### Upgrading dependencies

The web app keeps jsdom, which parses saved pages, at 26.1.0. Vercel's Node runtime can't `require()` an ES module, which a local Node 22.12 or later allows, and jsdom 27 and later need that: with jsdom 30, the first deploy failed on every page of the app and on saves, while every test and local build passed ([decision 111](docs/decisions.md)). On the 1,963 pages saved while building the login-page rules, jsdom 26 and 30 extract exactly the same title, text, HTML and language. `pnpm test` loads jsdom and pg the way Vercel does (`apps/web/src/test/vercel-runtime.test.ts`), so an upgrade that brings the problem back fails there; keep the older version if it does.

### Translations

The app's text is in `apps/web/messages/<language>/`, one JSON file per part of the app (`Library.json`, `Settings.json` and so on), in [ICU message format](https://next-intl.dev/docs/usage/messages). English is the source. To change or add text, edit the English file, then the same key in `fr`, `zh-Hans` and `zh-Hant`: `pnpm test` fails until every language has every message, with the same `{values}` and `<tags>`, and `pnpm typecheck` checks the keys and values the code uses. Write apostrophes as ’, since a plain ' is special in these messages. The extension has its own texts, in `apps/extension/_locales/<language>/messages.json`, in the browsers' format; they follow the browser's language.

Traditional Chinese follows Taiwan's vocabulary (設定, 登入, 帳號, 資料夾), not a conversion of the Simplified text. The French and Chinese texts were written with Claude from a shared glossary; a native speaker's read is still worth having before the public launch.

## Putting it online (the free setup)

Everything runs on free plans except AI API usage (Claude and optionally Gemini), which is paid per use (or covered by monthly Gemini subscription developer credits). Each step below has its own guide. Each one involves creating an account or entering payment details, so do them yourself, in this order:

1. [Neon](docs/setup/neon.md): the Postgres database.
2. [Google OAuth client](docs/setup/google-oauth.md): Google sign-in.
3. [Anthropic API key](docs/setup/anthropic.md): Claude summaries (paid per use), and optionally `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com) for Gemini 4 Neon and Hydrogen.
4. [Vercel](docs/setup/vercel.md): hosts the web app.
5. [DNS on Cloudflare](docs/setup/dns.md): the app's address, `www.readsooner.com`.
6. [Cloudflare Worker cron](docs/setup/cloudflare-worker-cron.md): the safety net for background jobs.
7. [R2 backups](docs/setup/r2-backups.md): a nightly database backup.

Then connect your devices:

- [Firefox add-on](https://addons.mozilla.org/firefox/addon/readsooner/), from Firefox Add-ons: toolbar button, keyboard shortcut and right-click "Save link" ([guide](docs/firefox-extension.md), including how to publish a new version).
- [Chrome extension](https://chromewebstore.google.com/detail/lhlopepajakngbkmamnknaenbmekikdm), from the Chrome Web Store: the same extension, for Chrome, Edge and Brave ([guide](docs/chrome-extension.md), including how to publish a new version).
- [Safari Shortcut](docs/safari-shortcut.md): iPhone, iPad and Mac.
- **Android**: open the app in Chrome, choose **Add to Home screen → Install**, and it appears in the Share menu.
- **iPhone and iPad**: in Safari, **Share → Add to Home Screen**. Safari deletes a website's stored data after 7 days without a visit, articles kept offline included, unless the app is on the Home Screen.

When the free plans stop being enough: [Move to one server](docs/move-to-server.md) (Docker Compose, about $14/month).

## Security notes

- Only the Google accounts in `ALLOWED_EMAILS` can sign in, or any account when it is `*`, never those in `BLOCKED_EMAILS`; and every database query is scoped to the signed-in user. An account that is blocked, or no longer let in, also has its queued downloads, summaries and translations stop. Only those also in `ADMIN_EMAILS` see costs in the app, Compare and the AI usage report, which covers every user; each user's own JSON export still has their summaries' costs.
- Access tokens are stored only as SHA-256 hashes and shown once. Revoke them in Settings.
- Server-side downloads refuse private, loopback and link-local addresses, also after redirects, so the server can't be pointed at internal services.
- Saved HTML is sanitized before it is stored, and every page gets a nonce-based Content Security Policy, so even a script that got past the sanitizer would not run.
- A link to the Android share address on another website asks for confirmation instead of saving straight away.
- The app never gets around paywalls or logins. Pages that look truncated or ask for a login are marked "Preview only"; save them from your own signed-in browser to keep the full article.

## Decisions

Choices the brief didn't settle are recorded, with the reasoning, in [docs/decisions.md](docs/decisions.md).

## How this is being built

ReadSooner is built by Aaron Ding with Claude, in Claude Code.

- **Planning.** [BRIEF.md](BRIEF.md) sets what each stage builds. Where it leaves a choice open, Claude makes one and records it, with the reasoning, in [docs/decisions.md](docs/decisions.md).
- **Research.** The facts in the setup guides were checked by a separate Claude agent against the vendors' current documentation.
- **Review.** An independent Claude agent reviewed the code for security problems, and each finding was fixed with a test.
- **Code.** Claude writes the code, the tests and the docs. Aaron decides what ships.

This section is the credit for Claude's part, so commits carry no AI attribution lines.
