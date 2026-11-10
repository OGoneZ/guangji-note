# Repository guide

Guangji（广记）is a personal content library for videos, articles and links. Collecting, archiving, transcription and AI notes have separate states. AI configuration must not prevent basic collection and reading.

## Current architecture

- `backend/main.py` starts FastAPI. `backend/app/__init__.py` mounts the active `library` and `settings` routers under `/api`.
- `backend/app/routers/library.py` serves content, collections, jobs, reading state, notes, transcripts, chat and export. `settings.py` serves providers, models, platform credentials, transcription settings and health checks.
- `backend/app/services/` contains ingestion, library, archive, article, transcript, note and job services. `storage.py` owns archive/work roots and path validation.
- `backend/app/db/` contains SQLAlchemy models and access helpers. Schema changes go through `backend/alembic/versions/`; startup applies migrations.
- `guangji_frontend/src/App.tsx` defines `/`, `/items/:id`, `/queue`, `/trash`, `/settings` and `/onboarding`. Web uses BrowserRouter and Tauri uses HashRouter.
- `guangji_frontend/src/pages/LibraryPage`, `ContentDetailPage`, `QueuePage`, `TrashPage` and `SettingsPage` are the active product pages. React Query manages server data; local view preferences, cached pages and personal-note drafts have explicit storage helpers.
- `guangji_extension/src/` contains the Vue popup, sidepanel, options pages, content scripts, background worker and shared API/storage logic. It talks to the same backend.
- `branding/guangji-mark.svg` is the icon master. Generated assets are committed; edit the master and run the generator instead of changing each icon independently.

Historical design and audit documents are indexed in `docs/README.md`. References to removed `HomePage`, `SettingPage` or old task APIs in those records describe earlier versions, not the current entry points.

## Development commands

Run commands from the indicated workspace. Start with `cp .env.example .env` in the repository root. Local development uses Python 3.11+, Node.js 22+, pnpm 9, uv and FFmpeg.

```sh
# Backend
cd backend
uv sync
uv run python main.py
uv run pytest tests -q
```

Use `uv add` / `uv add --dev` for backend dependencies and commit the resulting `pyproject.toml` and `uv.lock` changes together. Do not edit the lockfile by hand.

```sh
# Frontend
cd guangji_frontend
pnpm install
pnpm dev
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

```sh
# Browser extension
cd guangji_extension
pnpm install
pnpm dev
pnpm typecheck
pnpm test
pnpm build
```

The default backend port is 8483; Vite runs on 3015 and proxies `/api` and `/static`. Load `guangji_extension/extension/` as an unpacked extension after building. Docker deployment is described in `docs/deployment.md`; desktop packaging and release triggers are described in `RELEASING.md`.

## Verification and data safety

- Choose tests that cover the changed behavior. For browser regressions, follow `scripts/library-e2e/README.md`; several scripts use fully intercepted API responses.
- Live collection scripts can create content, invoke remote services and download media. Use disposable data and explicitly opt into live validation; do not run them against an existing personal library by default.
- Keep `.env`, API keys, Cookie values, local databases, downloads, model caches and generated build folders out of commits. Templates may contain placeholders only.
- Preserve existing working-tree changes. Do not remove user data while cleaning source or build artifacts.
- Missing content and failed reads are different states. A failed fetch must not be shown as an empty library or trigger unnecessary regeneration.
- Personal-note drafts must survive refresh/navigation, and a save response must not discard text entered while the save was in flight.
- Publish an archive only after validating its contents. Preserve source timestamps only when they are reliable.

## Storage and configuration

`DATABASE_URL` defaults to `sqlite:///guangji.db`, relative to the backend process working directory. Start the local backend from `backend/`. The archive and job work directories are set with `LIBRARY_ARCHIVE_DIR` and `LIBRARY_WORK_DIR`; without overrides they resolve from the repository layout. Set explicit persistent paths in container deployments.

Web AI credentials are entered through settings and stored on the backend. `SUMMARY_*` variables belong to the standalone verification CLI and do not configure the Web library. Credentials are write-only in API responses; use explicit `configured` flags in the UI.

## Brand assets

```sh
# Repository root; generation requires Pillow and rsvg-convert
python3 scripts/generate-brand-assets.py
python3 scripts/generate-brand-assets.py --check
```

See `branding/README.md` for supported variants and React/Vue components. Preserve upstream licenses and attribution; brand cleanup is not a reason to remove copyright notices.
