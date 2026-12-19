# Quick Tasks

This is the repository for the Quick Tasks app.

Quick Tasks is a small local marketplace. Someone posts a nearby job; another person accepts it, messages the poster, completes it, and can receive a rating.

**Live website:** [quick-tasks-seven.vercel.app](https://quick-tasks-seven.vercel.app/)

## Project map

- `public/` — the website people see: HTML, CSS, and browser JavaScript.
- `backend/server.js` — Express routes, login sessions, and marketplace rules.
- `backend/database.js` — creates the database tables and validation rules.
- `backend/database-adapter.js` — uses a local SQLite file while developing, or Turso Cloud when its environment variables are present.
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

Vercel runs the Express backend as a function and serves `public/` as static website files. A local SQLite file cannot be the live database because Vercel can start multiple separate server instances and their local files are temporary. Quick Tasks is prepared to use Turso Cloud, a SQLite-compatible hosted database.

The Vercel project **quick-tasks** is already created, set to Node.js 22, and deployed. The public production URL is [quick-tasks-seven.vercel.app](https://quick-tasks-seven.vercel.app/). Standard Protection leaves that production URL open and keeps preview deployment links behind team sign-in.

The free Turso Starter database **quicktasks-production** is in US East (Virginia) and connected to the Vercel project for **Production only**. Its `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` values are stored as sensitive Vercel environment variables. The app also has a sensitive `SESSION_SECRET`. Do not copy any of these values into Git or share them in chat.

The Turso variables are intentionally not enabled for Preview. Preview deployments need a separate test database (recommended) or a deliberate connection to production data before their backend will work. Keeping production data out of previews avoids test actions changing real marketplace data.

The hosted database starts empty. The first request to `/api/tasks` creates the tables. This keeps the users, password hashes, and tasks in your computer's local database private. To check the live service, open [the health endpoint](https://quick-tasks-seven.vercel.app/api/health) and [the task API](https://quick-tasks-seven.vercel.app/api/tasks); the second should return an empty task list at first.

### Accept card payments through Squarespace

Create a **flexible amount Squarespace Pay Link** with card payments enabled, then set `SQUARESPACE_PAYMENT_URL` to its HTTPS URL in the deployment environment (and locally in `.env` if needed). When a task is completed, its poster sees a **Pay $X by card** button that opens the Squarespace checkout. The poster enters the displayed task amount at checkout. Squarespace Pay Links require an eligible Squarespace plan and a connected payment processor.

This is a hosted checkout handoff: Quick Tasks does not receive payment confirmation or mark tasks as paid, and the Squarespace merchant receives the funds. Set up payout arrangements with the task worker separately. Squarespace does not currently provide this app with a way to automatically prefill and reconcile each marketplace task's amount.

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
