# Connecta Backend (OJChat)

Standalone backend for the OJChat/Connecta dating platform. NestJS
single-process monolith with PostgreSQL (TypeORM) and Socket.IO.

> This folder is fully self-contained: it has its own `package.json`,
> `tsconfig*`, `nest-cli.json`, migrations, and deploy scripts. It can be
> lifted into its own repository without changes.

## Layout

```
backend/
├── apps/
│   └── monolith/            # the entire API as ONE Nest application
│       └── src/
│           ├── main.ts           # bootstrap (REST + Socket.IO)
│           ├── app.module.ts     # root: DB connection, routers, globals
│           ├── features.ts       # the 12 feature modules
│           ├── entities.module.ts
│           ├── gateway/          # middleware, interceptors, filters, guards
│           ├── health/           # /v1/health
│           └── modules/          # former services, now in-process modules:
│               ├── auth/         # authentication, JWT, 2FA
│               ├── users/        # profiles, account management
│               ├── matching/     # matchmaking engine + AI scoring
│               ├── chat/         # conversations, messages
│               ├── calls/        # WebRTC voice/video signalling (Socket.IO)
│               ├── media/        # uploads (local/S3/R2)
│               ├── payments/     # subscriptions, Paystack/Flutterwave
│               ├── notifications/
│               ├── search/
│               ├── content/      # moments, feeds
│               ├── support/      # tickets, appeals
│               └── admin/        # moderation & admin APIs
├── libs/                    # shared libraries (tsconfig path alias @app/*)
│   ├── common/              # entities, constants, storage providers
│   ├── config/              # AppConfigService (env access + validation)
│   ├── database/            # TypeORM module/data-source
│   └── logger/              # logger module, interceptor
├── migrations/              # TypeORM migrations (*.ts, run by migration:run)
│   └── archive/             # legacy raw SQL — NOT executed (see its README)
├── config/                  # non-service configuration (azure/)
├── scripts/                 # operational one-off scripts
├── app.js                   # cPanel/Passenger startup file
├── startup.sh               # Azure App Service startup (migrations + app)
└── dist/                    # build output (gitignored)
```

Every former microservice now runs inside `apps/monolith` sharing one process
and one database connection; each is mounted under its original prefix
(`/v1/auth`, `/v1/users`, `/v1/matching`, …) via Nest's `RouterModule`. There
are no child processes and no internal ports.

## Requirements

- Node.js >= 22, npm >= 10
- PostgreSQL — [Neon](https://neon.tech) recommended (set `DATABASE_URL` with
  `?sslmode=require`). No local/cPanel database needed; Redis is not used.

## Getting started

```bash
npm ci
npm run start:dev         # monolith in watch mode
npm run build:monolith    # compile to dist/apps/monolith
npm run start:prod        # run the built app
```

## Scripts

| Script | Purpose |
|---|---|
| `npm run build:monolith` (alias `build`) | Compile the monolith to `dist/` |
| `npm run start:dev` | Run the monolith in watch mode |
| `npm run start:prod` | Run the built monolith |
| `npm run typecheck` | `tsc --noEmit` over apps + libs |
| `npm run lint` | ESLint (all apps + libs) with `--fix` |
| `npm run package:cpanel` | Assemble a cPanel-ready bundle in `out/cpanel/` (`--zip` to archive) |
| `npm test` / `test:watch` / `test:cov` | Jest unit tests |
| `npm run migration:run` | Apply pending TypeORM migrations (required before starting against an unmigrated database) |
| `npm run migration:revert` | Revert last migration |
| `npm run migration:show` | List migrations and their status |

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes* | Neon: `postgresql://user:pass@ep-xxx.neon.tech/neondb?sslmode=require` (*or `DB_HOST`/`DB_USERNAME`/`DB_PASSWORD`/`DB_NAME`) |
| `JWT_SECRET` | yes | signing secret for access/refresh tokens |
| `ADMIN_JWT_SECRET` | yes | separate secret for admin tokens |
| `PORT` / `APP_PORT` | no | HTTP port, default `3000` |
| `NODE_ENV` | no | `development` / `production` |
| `REDIS_URL` | no | enables the candidate deck cache (audit B4): `redis://user:pass@host:port`. **Optional** — without it the feed reads straight from Postgres and behaves identically. Also accepts `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD`/`REDIS_DB`. |
| `EXPO_PUSH_TOKEN` | for prod | Expo push notifications |
| `PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY` | for payments | |
| `SMTP_*`, `FIREBASE_*`, `CLOUDINARY_*` | optional | see `libs/config/src/config.service.ts` |

Local development uses `.env` (loaded via `dotenv` in the monolith entrypoint).

## Architecture notes

- **Path alias** `@app/*` → `libs/*/src`, declared in `tsconfig.json` and
  resolved at build time into relative requires (plus `tsconfig-paths/register`
  as a runtime fallback).
- **Single public surface** — everything is exposed under `/v1` by one process
  (`app.setGlobalPrefix('v1')`); clients (mobile app, admin web) talk only to
  `/v1`. Auth is enforced by the gateway middleware, which bridges the verified
  user id onto an `x-user-id` header for the controllers.
- **Deploy (Azure):** `.github/workflows/main_ojchatapi.yml` builds `backend/**`
  on pushes to `main` and deploys to Azure Web App `ojchatapi`, starting via
  `backend/startup.sh` (runs migrations before the monolith and stops if they
  fail).
- **Deploy (cPanel):** `npm run package:cpanel` builds `out/cpanel/` — upload it
  to a cPanel Node.js app with `app.js` as the startup file (full checklist in
  the generated `DEPLOY.txt`). Database is external (Neon); no cPanel
  MySQL/Postgres needed.
- **Deploy (Render):** `../render.yaml` blueprint runs `cd backend && …`.
- **Deploy (Vercel):** set the Vercel project root to `backend/`. `vercel.json`
  applies pending database migrations before building the Nest app, then routes
  every request to `api/index.js`, which runs the compiled app as one serverless
  function. Configure `DATABASE_URL`, `JWT_SECRET`, `ADMIN_JWT_SECRET`, and any
  feature env vars in Vercel. The build needs database access so migrations can
  finish before deployment; Vercel does not use `startup.sh`. Use the
  Neon **pooled** connection string. Vercel is serverless, so Socket.IO
  (calls), in-process `@Cron` jobs, and local `uploads/` are not durable; use
  external storage and an external scheduler/worker for those features.
- **Caching (Vercel):** the candidate deck cache needs a *shared* Redis, not an
  in-process one — serverless instances are ephemeral and there is more than
  one of them. Provision Redis (Upstash via the Vercel Marketplace, or Redis
  Cloud) and set `REDIS_URL`. Without it the app logs a warning and falls back
  to Postgres; nothing breaks.
