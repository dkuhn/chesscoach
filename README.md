# ChessCoach

Local Chess.com blunder analyzer and spaced-repetition trainer built with Stockfish, FastAPI, SQLite, and React (Vite + TypeScript + Chessground).

Downloads your Chess.com games, flags blunders and mistakes with MultiPV continuations, and schedules review positions in a web UI.

## Prerequisites

- Python 3.12+ and [`uv`](https://docs.astral.sh/uv/)
- Node.js 20+ and npm
- [Stockfish](https://stockfishchess.org/download/) (`brew install stockfish` on macOS, or set `STOCKFISH_PATH` in `.env`)

## Quick Start

```bash
# 1. Install Python and frontend dependencies
uv sync
cd web_trainer && npm install && cd ..

# 2. Configure your Chess.com username
cp .env.example .env

# 3. Analyze your recent games (optional: a sample dataset is included)
uv run python analyze_chess_games.py --game-type blitz --max-games 50

# 4. Run backend (port 8000) and frontend (port 5173)
uv run uvicorn backend.app:app --reload
cd web_trainer && npm run dev
```

Open `http://localhost:5173` (FastAPI OpenAPI docs at `http://localhost:8000/docs`).

## Analyzer CLI (`analyze_chess_games.py`)

| Flag | Default | Description |
|---|---|---|
| `--game-type` | `blitz` | `blitz`, `bullet`, `rapid`, or `daily` |
| `--max-games` | all | Limit number of recent games to analyze |
| `--test` | off | Analyze only the first 10 games |
| `--username` | `.env` | Override `CHESSCOM_USERNAME` |
| `--stockfish-path` | auto | Override `STOCKFISH_PATH` |
| `--max-eval` | `500` | Skip positions already beyond `±N` cp before the move |
| `--clear-cache` | off | Clear cached game analyses in `game_cache/cache.db` |

Outputs are written to `game_analysis/<username>_<game_type>_analysis.json` and automatically listed in the web UI dataset switcher via `GET /api/datasets`.

## Architecture

```text
chesscoach/
├── analyze_chess_games.py   # Chess.com fetcher (httpx) + parallel Stockfish MultiPV analyzer + SQLite cache
├── backend/
│   └── app.py               # FastAPI server, SQLite (WAL) persistence, SRS queue, datasets, export/import
├── web_trainer/             # Vite + React 19 + TypeScript + Tailwind v4 + Chessground SPA
│   └── src/
├── game_analysis/           # Analyzed position datasets (includes small demo dataset)
├── tests/                   # pytest suite for backend API and analyzer
└── pyproject.toml           # Python dependencies, pytest, and ruff configuration
```

## API Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/datasets` | List available `*_analysis.json` files in `game_analysis/` |
| `GET` | `/api/datasets/{id}` | Fetch positions for a dataset |
| `GET` | `/api/spaced-repetition/queue` | Priority-sorted due positions and SRS summary counts |
| `POST` | `/api/record-attempt` | Record a training attempt and update mastery/review schedule |
| `GET` | `/api/stats` | Overall, per-problem, category, and daily statistics |
| `GET` / `POST` | `/api/sessions` | List or upsert training sessions |
| `GET` | `/api/export` | Export all stats and sessions as JSON |
| `POST` | `/api/import` | Restore stats and sessions from an exported JSON backup |
| `DELETE` | `/api/stats/reset` | Reset all stored training statistics for a user |
| `GET` | `/api/database/content` | Inspect SQLite tables (used by Database Viewer) |

## Development & Testing

```bash
uv run pytest                  # Backend & analyzer test suite
uv run ruff check .            # Python lint
cd web_trainer && npm run build # TypeScript check + Vite production build
```

## License

MIT — see [LICENSE](LICENSE).
