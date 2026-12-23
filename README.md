# Quick Tasks

This is the repository for the Quick Tasks app.

Quick Tasks is a small local marketplace. Someone posts a nearby job; another person accepts it, messages the poster, completes it, and can receive a rating.

**Live website:** [quick-tasks-seven.vercel.app](https://quick-tasks-seven.vercel.app/)

## Project map

- `public/` — the website people see: HTML, CSS, and browser JavaScript.
- `backend/server.js` — Express routes, login sessions, and marketplace rules.
- `backend/database.js` — creates the database tables and validation rules.
- `backend/database-adapter.js` — uses local SQLite in development and can use Supabase Postgres or the temporary Turso fallback in production.
- `backend/database-rate-limit-store.js` — shares sign-in limits through the database across Vercel instances, while storing a hash instead of a raw IP address.
- `backend/sqlite-session-store.js` — keeps login sessions in the same database.
- `server.js` — the root Express entry point that Vercel detects.
- `test/` and `e2e/` — API and browser tests.
- `docs/API.md` — the API route and data contract.

## Run it on your computer

1. Install Node.js 22.
2. Open a terminal in this folder and run `npm install`.
3. Run `npm start`.
4. Visit [http://localhost:3000](http://localhost:3000).

By default the app creates `backend/quicktasks.db`. You can set `QUICKTASKS_DB_PATH` to use a different local database file. The file is ignored by Git and is not copied to Vercel.

## Run the checks

- `npm test` runs API and database checks using a temporary SQLite file.
- `npm run test:e2e` opens a browser and follows a neighbor-to-neighbor task from signup through rating. The first run may need `npx playwright install chromium` to download the test browser.

## Put it on Vercel

Vercel runs the Express backend as a function and serves `public/` as static website files. A local SQLite file cannot be the live database because Vercel can start multiple separate server instances and their local files are temporary. Quick Tasks uses Supabase Postgres when `SUPABASE_DATABASE_URL` is configured, with Turso retained as a legacy fallback during development.

The Vercel project **quick-tasks** is already created, set to Node.js 22, and deployed. The public production URL is [quick-tasks-seven.vercel.app](https://quick-tasks-seven.vercel.app/). Standard Protection leaves that production URL open and keeps preview deployment links behind team sign-in.

The Supabase project **quicktasks** is in US East (N. Virginia). Its schema is recorded in `supabase/migrations/`; row level security is enabled on every application table. Vercel Production uses the secret `SUPABASE_DATABASE_URL` from the Supabase Session pooler. Keep the database password out of Git. The old Turso variables remain a fallback for local recovery only.

`npm run migrate:sqlite-to-supabase` copies the local `backend/quicktasks.db` tables into an empty Supabase database in one Postgres transaction. It reads SQLite without modifying it and stops if any destination application table already contains rows. `npm run migrate:database` remains available for an older Turso-to-Supabase copy.

Preview deployments should use a separate Supabase project or branch, not the production database.

The local SQLite development records have been copied to Supabase and their row counts verified. New account signup asks people to share precise browser location; exact coordinates are kept private and used to rank nearby tasks. Tasks without coordinates remain visible after located tasks.

### Stripe Connect, Payments, and Tax

Quick Tasks uses Accounts v2 Recipient accounts with Express dashboards and embedded onboarding. The poster pays after a worker accepts and before the worker can mark the task complete. Stripe processes the charge on the platform; after the poster approves completion, Quick Tasks creates a separate Connect transfer for the task amount minus its 10% fee. The platform also retains the calculated customer tax. Stripe reports the worker's transfer capability as active before checkout is enabled.

This is a delayed marketplace transfer through Stripe Connect, not an escrow product. Confirm with Stripe that this exact payout model is approved for Quick Tasks before enabling live payments. Keep the platform's Stripe balance available while payments await poster approval; its automatic payout schedule can otherwise move money out before the later transfer. Card-only manual authorization is not used because card authorization windows are short compared with variable gig durations.

Configure sandbox `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY`, three webhook signing secrets, `STRIPE_CONNECT_ACCOUNT_COUNTRY=US`, and `APP_BASE_URL` in local `.env` and Vercel Preview while developing. Keep Production without Stripe keys until a separate decision to use live mode. In production `APP_BASE_URL` must use HTTPS. The server pins Stripe API version `2026-12-16.endive`.

For customer tax, Quick Tasks is configured as the tax-liable platform and task prices are tax-exclusive. The buyer enters the task service address; Stripe Tax calculates tax and links the calculation to the PaymentIntent. Payments are disabled until the platform has active Stripe Tax settings and a matching state registration, and a confirmed product tax code is configured for the task category in `STRIPE_TASK_TAX_CODES_JSON`. Select tax codes from Stripe's [Tax Codes API](https://docs.stripe.com/api/tax_codes.md) with tax guidance; do not use a guessed general services code. Stripe Tax only calculates in jurisdictions where the platform has an active registration. Registration obligations and taxability should be confirmed with a tax adviser.

US worker tax reporting and 1099 form filing are separate from customer sales tax. Configure the Connect Tax Reporting product and form settings in Stripe Dashboard; Express accounts can view delivered forms there. The app records task payments, but it does not determine worker filing thresholds or tax-form eligibility.

Stripe requires separate event destinations for snapshot and thin payloads. Configure these three sandbox destinations in Workbench, each with the QuickTasks HTTPS URL and its own signing secret:

- **Your account, Snapshot** → `/api/payments/webhook`: `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`, and `charge.dispute.closed`. Store its signing secret as `STRIPE_WEBHOOK_SECRET`.
- **Your account, Thin** → `/api/payments/accounts-webhook`: `v2.core.account.updated`, `v2.core.account[requirements].updated`, and `v2.core.account[configuration.*].capability_status_updated`. Store its signing secret as `STRIPE_ACCOUNTS_WEBHOOK_SECRET`.
- **Connected accounts, Snapshot** → `/api/payments/connect-webhook`: `payout.failed`. Store its signing secret as `STRIPE_CONNECT_WEBHOOK_SECRET`.

Webhooks verify signatures and drive payment state. For local development, use Stripe CLI forwarding with the corresponding event format and route. A full refund before worker transfer refunds the platform charge; dispute creation reverses a worker transfer if already released, and a won dispute restores it.

The platform pays Stripe processing fees and is liable for refunds, disputes, and connected account negative balances under this configuration. The 10% platform fee is calculated on the task amount before Stripe processing fees.

### Deploy future changes with GitHub

This is the easiest way to update the live site later. Each push to the production branch can trigger a new deployment.

1. Create an **empty private repository** on GitHub. Do not upload `.env` files or the local `backend/quicktasks.db`.
2. In the Quick Tasks folder, open PowerShell and run:

   ```powershell
   git init
   git add .
   git commit -m "Prepare Quick Tasks for Vercel"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/YOUR-REPOSITORY.git
   git push -u origin main
   ```

   Replace the GitHub address with your repository's real address.
3. In Vercel, open **quick-tasks → Settings → Git**, connect that repository, and select `main` as the production branch.
4. Future updates are: edit your files, then run `git add .`, `git commit -m "Describe the change"`, and `git push`. Vercel builds and publishes the commit.

### Deploy from a terminal instead

1. Sign in with `npx vercel login`.
2. From the Quick Tasks folder, run `npx vercel link` and choose the existing **quick-tasks** project.
3. Run `npx vercel --prod` to publish changes.

## Costs and account type

Vercel's Hobby plan is free for personal projects, while commercial/business use may require a paid plan under Vercel's current terms. Turso's Vercel Marketplace page currently lists a free database option and says paid Turso plans are available. Review the plan and limits in your account before confirming any billing choice; prices and limits can change.
