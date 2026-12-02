# MessLedger

MessLedger is a website for a shared home or *mess*. It tracks rent, utility bills, meals, bazar shopping, and payments.

> **Development version:** Some features and security checks are still unfinished. Use fictional data only. Do not use this build to settle real money or publish it online.

## Run on localhost

These steps are for **macOS or Linux**. Run the commands in a terminal from the MessLedger project folder.

### What you need

- [Node.js](https://nodejs.org/) 22 or newer, which includes npm
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) or Docker with Compose, running on your computer

### First time setup

**1. Start PostgreSQL** (the database):

```sh
docker compose -f infra/compose.yml up -d
```

**2. Install and prepare the app:**

```sh
cp -n backend/.env.example backend/.env
npm ci
npm run db:generate
npm run db:migrate
```

`backend/.env` holds the local database settings. The example file matches the Docker database above. If you already have `backend/.env`, the `cp -n` command keeps your existing file.

**3. Add fictional demo accounts:**

```sh
DEMO_PASSWORD='change-this-demo-password-123' npm run db:seed
```

Replace the example password with your own password of at least 12 characters, and remember it. The manager and demo members use this same password. Running the seed command again **does not reset** an existing account's password.

**4. Start the website and API:**

```sh
set -a
source backend/.env
set +a
npm run dev
```

Keep this terminal open. Open **[http://localhost:5173](http://localhost:5173)** in your browser.

| Sign in as | Phone number | Password |
| --- | --- | --- |
| Manager | `01700000000` | The password you used in step 3 |
| Member | `01700000001` | The same password |

The member demo also includes phone numbers `01700000002` through `01700000007`.

### Next time

You only need to start the database and app again. You do **not** need to reinstall packages, migrate, or seed every time.

```sh
docker compose -f infra/compose.yml up -d
set -a
source backend/.env
set +a
npm run dev
```

Press **Ctrl+C** in the app terminal to stop the app. To stop the database too, run `docker compose -f infra/compose.yml down`. Your local database data remains in its Docker volume.

## If it does not open

- **`docker` is not found:** Install and start Docker Desktop, then try again.
- **Database connection error:** Check that Docker is running and `docker compose -f infra/compose.yml up -d` completed. If you use your own PostgreSQL server, put its connection URL in `backend/.env`.
- **Website opens but cannot sign in:** Keep `npm run dev` running. Check [http://localhost:4000/api/v1/health](http://localhost:4000/api/v1/health); it should show `{"ok":true}`.
- **Password does not work:** Use the password from the **first** successful seed of this database. Seeding again does not change it.
- **Too many login attempts:** Wait 15 minutes before trying again.

## Check the project

```sh
npm run typecheck
npm test
npm run build
npm run db:validate
```

Some database integration tests are skipped unless a separate test database is configured. See the [implementation checklist](docs/IMPLEMENTATION_PLAN.md) for unfinished work and the [v3 proposal](MessLedger_Proposal_v3.pdf) for the full specification.
