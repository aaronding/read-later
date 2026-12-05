# Newsletter inbox (Cloudflare Email Worker)

Each signed-in user can generate a secret email address (such as `a1b2c3d4e5f678901234@in.readsooner.com`) in **Settings → Newsletter inbox**. Newsletters subscribed to or forwarded to that address land directly in the user's Inbox and are summarized like any web article.

Using a dedicated subdomain (`in.readsooner.com`) keeps your apex domain's email/MX records completely untouched.

## 1. Set secrets on Vercel (and local `.env`)

Generate a random secret:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Add two environment variables in Vercel → Project Settings → Environment Variables (and redeploy):

- `EMAIL_INBOX_DOMAIN=in.readsooner.com`
- `EMAIL_INGEST_SECRET=<the secret you generated>`

Once `EMAIL_INBOX_DOMAIN` is set, the **Newsletter inbox** card appears in **Settings**.

## 2. Deploy the Cloudflare Email Worker

```sh
cd apps/email-worker
pnpm exec wrangler login
pnpm run deploy
pnpm exec wrangler secret put EMAIL_INGEST_SECRET
```

Paste the **same** `EMAIL_INGEST_SECRET` value you set on Vercel.

## 3. Enable Cloudflare Email Routing on the subdomain

1. In the Cloudflare dashboard for `readsooner.com`, open **Email → Email Routing → Settings**.
2. Click **Add subdomain** and enter `in.readsooner.com`. Cloudflare adds the required MX and TXT records for `in.readsooner.com` automatically without affecting `readsooner.com`.
3. Open **Routing rules** for `in.readsooner.com`, edit the **Catch-all address**, set Action to **Send to a Worker**, choose `read-later-email`, and enable it.

## 4. Test it

1. Open **Settings → Newsletter inbox** and click **Create address**.
2. Copy the address and forward any newsletter (or subscribe directly—confirmation emails arrive in your Inbox so you can click the confirmation link and delete them).
3. If an address ever gets spam, click **Regenerate** in Settings to revoke the old address immediately and issue a new one.
