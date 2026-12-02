# eRideID

Shop software for e-bike repair: counter check-in, estimates that lock, approvals on record, parts and stock, and a QR ID on every bike.

- **erideid.com** is the public landing page, with a "Request access" form
- **erideid.com/app/** is the staff app (sign-in required)

Plain files, no build step. Render publishes the repo as a static site, so every commit to `main` goes live in about a minute.

## Files

| Path | What it is |
|---|---|
| `index.html` | Landing page + request-access form |
| `privacy.html`, `404.html` | Privacy notice, not-found page |
| `app/` | The staff app: `index.html`, `app.js`, `logic.js` (rules, tested), `config.js` (Supabase URL + public key) |
| `sql/` | Database setup, run in order: `001`, `002`, `004`, `005`; `003` is the security test |
| `tests/run.js` | Checks: `node tests/run.js` (no install needed) |
| `docs/` | Pilot checklist, changelog, original Build 28 brief |
| `robots.txt`, `sitemap.xml`, `favicon.svg` | Search engines and icon |

## Database (already done)
Supabase project **`ebikebuy-passport`** (the name stays; nobody sees it). Files 001, 002, 004 and 005 have been run. The security test `003` passed 52/52 on it. `app/config.js` holds the project URL and the publishable key, which is public by design. Never put a `service_role` or `sb_secret_` key in this repo; `node tests/run.js` fails if one appears.

**Access requests** from the landing page land in Supabase → **Table Editor → `access_requests`**. Visitors can add a request but can't read any. You can change a request's `status` there (new, contacted, onboarded, declined) as you follow up.

---

## Going live: one-time setup

### A. Render (about 3 minutes)
1. Go to dashboard.render.com → **New +** → **Static Site**.
2. Connect GitHub if asked, then choose the **erideid** repo.
3. **Name:** `erideid`. **Branch:** `main`. **Build command:** leave blank. **Publish directory:** `.`
4. Click **Create Static Site** and wait for it to say **Live**. You'll get an address like `erideid.onrender.com`; open it to check the page.
5. In the site, open **Settings → Custom Domains** → **Add Custom Domain** → type `erideid.com` → **Save**. Render adds `www.erideid.com` automatically. Leave this tab open.

### B. GoDaddy DNS for erideid.com (about 5 minutes)
1. godaddy.com → **My Products** → next to **erideid.com** click **DNS** (or **Manage DNS**).
2. Find the **A** record with Name **@**. Click the pencil, set **Value** to `216.24.57.1`, and save. If there's no @ A record, click **Add New Record** → Type **A**, Name **@**, Value `216.24.57.1`.
3. Delete any **AAAA** record with Name @, if there is one.
4. Find the **CNAME** with Name **www**. Edit it so **Value** is your Render address from step A4 (like `erideid.onrender.com`). If there isn't one, add it.
5. If GoDaddy shows a **Forwarding** setting turned on for erideid.com, turn it off; it fights with these records.
6. Back in Render → Custom Domains, click **Verify** next to each domain. It can take a few minutes up to a couple of hours to turn green. Render sets up the padlock (HTTPS) on its own.

### C. Point ebikesync.com at eRideID (2 minutes)
1. GoDaddy → **My Products** → **ebikesync.com** → **DNS** → **Forwarding** (or the **Forward** tab).
2. **Add forwarding** → Forward to `https://erideid.com` → **Permanent (301)** → **Forward only** → **Save**.

### D. Supabase sign-in addresses (1 minute)
1. supabase.com → project **ebikebuy-passport** → **Authentication → URL Configuration**.
2. **Site URL:** `https://erideid.com/app/`
3. **Redirect URLs:** add `https://erideid.com/app/` and `https://erideid.onrender.com/app/` (use your real Render address). Save.

### E. First sign-in
Go to **erideid.com/app/** → **Create account** → confirm the email → sign in → **Create shop**. Then try the form on erideid.com and check it shows up in `access_requests`.

---

## How a repair moves
`Checked in → Inspection → Estimate pending → Approved → (Waiting for parts ⇄ In progress) → Ready for pickup → Completed`. Cancel is allowed from any open step. Approved is only set by recording the customer's decision on the estimate. The database enforces all of this.

## Checks
```
node tests/run.js
```
This covers money math, that the app's status rules match the database, the double-deduction guard, scanner parsing, search, CSV safety, no secret keys, page links, sitemap, robots, and that the request form's table can't be read by visitors.

## Rolling back
Render → the site → **Events** → pick an earlier deploy → **Rollback**. Then revert the commit on GitHub too, or the next commit brings the change back.

## Known limits
- Supabase's built-in email sender allows only a few sign-up emails an hour. That's fine for the pilot; connect a real email sender (Supabase → Authentication → SMTP) before onboarding several shops.
- The request form has a hidden anti-spam field but no rate limit. If spam shows up, add Cloudflare Turnstile.
- Not built yet: owner bike pages, history transfer, approvals by text, photos, billing.

## Editing the staff app

`app/index.html` is built: every script is placed inside the page so phones that
block separate script downloads still work. Edit `app/index.src.html`, `app/app.js`,
`app/logic.js` or `app/config.js`, then run `node tools/build-app.js` and commit.
`node tests/run.js` fails if you forget.

## Customer texts and emails (Twilio + Resend)

Staff send "Ready for pickup", "Waiting for parts", custom messages and estimate
approval links from a ticket. The database writes the text and checks consent,
plan and limits (`sql/012`); the `notify` Edge Function sends it.

Secrets go in Supabase → Edge Functions → Secrets (never in this repo):

| Secret | What |
|---|---|
| `TWILIO_ACCOUNT_SID` | Twilio Console → Account Info |
| `TWILIO_AUTH_TOKEN` | Twilio Console → Account Info (or `TWILIO_API_KEY_SID` + `TWILIO_API_KEY_SECRET`) |
| `TWILIO_MESSAGING_SERVICE_SID` | Twilio → Messaging → Services (MG…), with your number added. Or `TWILIO_FROM` = +1… |
| `RESEND_API_KEY` | resend.com → API Keys |
| `EMAIL_FROM` | e.g. `eRideID <notify@erideid.com>` on a domain verified in Resend |

US texting needs carrier registration (A2P 10DLC or toll-free verification) before
messages are delivered. Settings → Customer messages shows whether each channel is on.
Customers approve estimates at `/approve/?t=…` (built from `approve/index.src.html`).
