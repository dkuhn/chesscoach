"""FastAPI backend for Chess Training Statistics and Spaced Repetition."""

import json
import os
import random
import re
import sqlite3
from collections.abc import Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# Database and dataset paths (anchored next to app.py so CWD never splits the DB)
DATABASE_PATH = str(Path(__file__).resolve().parent / "chess_training.db")
GAME_ANALYSIS_DIR = Path(__file__).resolve().parent.parent / "game_analysis"
DATASET_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")

MASTERY_INTERVALS: dict[int, int] = {0: 0, 1: 1, 2: 3, 3: 7, 4: 14, 5: 30, 6: 90, 7: 180, 8: 365}

RESET_USER_DELETE_QUERIES: tuple[str, ...] = (
    "DELETE FROM problem_stats WHERE user_id = ?",
    "DELETE FROM category_stats WHERE user_id = ?",
    "DELETE FROM daily_stats WHERE user_id = ?",
    "DELETE FROM training_sessions WHERE user_id = ?",
)
ALL_USER_DELETE_QUERIES: tuple[str, ...] = (
    "DELETE FROM training_stats WHERE user_id = ?",
    *RESET_USER_DELETE_QUERIES,
)
TABLE_SELECT_QUERIES: dict[str, str] = {
    "training_stats": "SELECT * FROM training_stats",
    "problem_stats": "SELECT * FROM problem_stats",
    "category_stats": "SELECT * FROM category_stats",
    "daily_stats": "SELECT * FROM daily_stats",
    "training_sessions": "SELECT * FROM training_sessions",
}
LEGACY_PROBLEM_STAT_MIGRATIONS: tuple[tuple[str, str], ...] = (
    ("mastery_level", "ALTER TABLE problem_stats ADD COLUMN mastery_level INTEGER DEFAULT 0"),
    ("next_review_date", "ALTER TABLE problem_stats ADD COLUMN next_review_date TEXT"),
    ("consecutive_correct", "ALTER TABLE problem_stats ADD COLUMN consecutive_correct INTEGER DEFAULT 0"),
    ("last_interval_days", "ALTER TABLE problem_stats ADD COLUMN last_interval_days INTEGER DEFAULT 0"),
)

_DATASET_METADATA_CACHE: dict[tuple[str, int, int], dict[str, Any] | None] = {}


def _connect() -> sqlite3.Connection:
    """Open a configured SQLite connection with Row factory and WAL pragmas."""
    conn = sqlite3.connect(DATABASE_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency yielding a configured SQLite connection."""
    conn = _connect()
    try:
        yield conn
    finally:
        conn.close()


DbConn = Annotated[sqlite3.Connection, Depends(get_db)]


def init_database() -> None:
    """Initialize SQLite schema, indexes, idempotent legacy migrations, and default user."""
    conn = _connect()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS training_stats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL DEFAULT 'default_user',
                total_problems INTEGER DEFAULT 0,
                total_correct INTEGER DEFAULT 0,
                total_attempts INTEGER DEFAULT 0,
                success_rate REAL DEFAULT 0.0,
                current_streak INTEGER DEFAULT 0,
                best_streak INTEGER DEFAULT 0,
                last_update TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id)
            );
            CREATE TABLE IF NOT EXISTS problem_stats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL DEFAULT 'default_user',
                problem_id TEXT NOT NULL,
                attempts INTEGER DEFAULT 0,
                solved BOOLEAN DEFAULT FALSE,
                first_try_solved BOOLEAN DEFAULT FALSE,
                last_attempt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                mastery_level INTEGER DEFAULT 0,
                next_review_date TEXT,
                consecutive_correct INTEGER DEFAULT 0,
                last_interval_days INTEGER DEFAULT 0,
                UNIQUE(user_id, problem_id)
            );
            CREATE TABLE IF NOT EXISTS category_stats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL DEFAULT 'default_user',
                category_type TEXT NOT NULL,
                category_value TEXT NOT NULL,
                total INTEGER DEFAULT 0,
                correct INTEGER DEFAULT 0,
                attempts INTEGER DEFAULT 0,
                last_update TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id, category_type, category_value)
            );
            CREATE TABLE IF NOT EXISTS daily_stats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL DEFAULT 'default_user',
                date TEXT NOT NULL,
                problems INTEGER DEFAULT 0,
                correct INTEGER DEFAULT 0,
                attempts INTEGER DEFAULT 0,
                UNIQUE(user_id, date)
            );
            CREATE TABLE IF NOT EXISTS training_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL DEFAULT 'default_user',
                session_id TEXT NOT NULL,
                start_time TIMESTAMP NOT NULL,
                end_time TIMESTAMP,
                total_attempts INTEGER DEFAULT 0,
                correct_answers INTEGER DEFAULT 0,
                completed_problems INTEGER DEFAULT 0,
                problems_data TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id, session_id)
            );
            """
        )
        existing_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info(problem_stats)").fetchall()
        }
        for col_name, alter_sql in LEGACY_PROBLEM_STAT_MIGRATIONS:
            if col_name not in existing_cols:
                conn.execute(alter_sql)

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_problem_stats_user_review "
            "ON problem_stats(user_id, next_review_date)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_training_sessions_user_start "
            "ON training_sessions(user_id, start_time DESC)"
        )
        conn.execute("INSERT OR IGNORE INTO training_stats (user_id) VALUES ('default_user')")
        conn.commit()
    finally:
        conn.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_database()
    yield


app = FastAPI(title="Chess Training Statistics API", version="1.0.0", lifespan=lifespan)

CORS_ORIGINS = [
    origin.strip()
    for origin in os.environ.get(
        "CORS_ORIGINS",
        "http://localhost:5173,http://localhost:3000,http://localhost:3002",
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class TrainingAttempt(BaseModel):
    problem_id: str
    position: dict[str, Any]
    is_correct: bool
    attempt_number: int = 1


class TrainingSession(BaseModel):
    session_id: str
    start_time: str
    end_time: str | None = None
    problems: list[dict[str, Any]] = []
    total_attempts: int = 0
    correct_answers: int = 0
    completed_problems: int = 0


class StatsResponse(BaseModel):
    total_problems: int
    total_correct: int
    total_attempts: int
    success_rate: float
    streak: int
    best_streak: int
    last_update: str
    problem_stats: dict[str, Any]
    category_stats: dict[str, Any]
    daily_stats: dict[str, Any]


class ImportPayload(BaseModel):
    stats: dict[str, Any]
    sessions: list[dict[str, Any]] = []
    export_date: str | None = None
    user_id: str | None = None


def _read_dataset_metadata(file_path: Path) -> dict[str, Any] | None:
    """Return cached metadata for a dataset JSON file keyed by (path, mtime_ns, size)."""
    try:
        st = file_path.stat()
    except OSError:
        return None

    cache_key = (str(file_path), st.st_mtime_ns, st.st_size)
    if cache_key in _DATASET_METADATA_CACHE:
        return _DATASET_METADATA_CACHE[cache_key]

    try:
        with file_path.open("r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError):
        _DATASET_METADATA_CACHE[cache_key] = None
        return None

    if not isinstance(data, list):
        _DATASET_METADATA_CACHE[cache_key] = None
        return None

    metadata = {
        "id": file_path.stem,
        "filename": file_path.name,
        "position_count": len(data),
        "blunders": sum(
            1 for p in data if isinstance(p, dict) and str(p.get("error_type", "")).lower() == "blunder"
        ),
        "mistakes": sum(
            1 for p in data if isinstance(p, dict) and str(p.get("error_type", "")).lower() == "mistake"
        ),
        "has_v2_fields": any(isinstance(p, dict) and "fen_before" in p for p in data),
        "modified_at": datetime.fromtimestamp(st.st_mtime, tz=UTC).isoformat(),
    }
    _DATASET_METADATA_CACHE[cache_key] = metadata
    return metadata


@app.get("/")
def root() -> dict[str, str]:
    return {"message": "Chess Training Statistics API"}


@app.get("/api/stats", response_model=StatsResponse)
def get_stats(conn: DbConn, user_id: str = "default_user") -> StatsResponse:
    """Get current training statistics."""
    main = conn.execute(
        "SELECT total_problems, total_correct, total_attempts, success_rate, "
        "current_streak, best_streak, last_update FROM training_stats WHERE user_id = ?",
        (user_id,),
    ).fetchone()
    if not main:
        raise HTTPException(status_code=404, detail="User stats not found")

    problem_stats = {
        row["problem_id"]: {
            "attempts": row["attempts"],
            "solved": bool(row["solved"]),
            "first_try_solved": bool(row["first_try_solved"]),
            "last_attempt": row["last_attempt"],
            "mastery_level": row["mastery_level"] or 0,
            "consecutive_correct": row["consecutive_correct"] or 0,
            "next_review_date": row["next_review_date"],
            "last_interval_days": row["last_interval_days"] or 0,
        }
        for row in conn.execute(
            "SELECT problem_id, attempts, solved, first_try_solved, last_attempt, "
            "mastery_level, consecutive_correct, next_review_date, last_interval_days "
            "FROM problem_stats WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    }

    category_stats: dict[str, dict[str, dict[str, int]]] = {}
    for row in conn.execute(
        "SELECT category_type, category_value, total, correct, attempts "
        "FROM category_stats WHERE user_id = ?",
        (user_id,),
    ).fetchall():
        category_stats.setdefault(row["category_type"], {})[row["category_value"]] = {
            "total": row["total"],
            "correct": row["correct"],
            "attempts": row["attempts"],
        }

    daily_stats = {
        row["date"]: {"problems": row["problems"], "correct": row["correct"], "attempts": row["attempts"]}
        for row in conn.execute(
            "SELECT date, problems, correct, attempts FROM daily_stats "
            "WHERE user_id = ? ORDER BY date DESC LIMIT 30",
            (user_id,),
        ).fetchall()
    }

    return StatsResponse(
        total_problems=main["total_problems"],
        total_correct=main["total_correct"],
        total_attempts=main["total_attempts"],
        success_rate=main["success_rate"],
        streak=main["current_streak"],
        best_streak=main["best_streak"],
        last_update=main["last_update"],
        problem_stats=problem_stats,
        category_stats=category_stats,
        daily_stats=daily_stats,
    )


@app.post("/api/record-attempt")
def record_attempt(
    attempt: TrainingAttempt, conn: DbConn, user_id: str = "default_user"
) -> dict[str, str]:
    """Record a training attempt and update spaced-repetition schedule."""
    try:
        conn.execute("BEGIN")
        current = conn.execute(
            "SELECT total_problems, total_correct, total_attempts, current_streak, best_streak "
            "FROM training_stats WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        if not current:
            raise HTTPException(status_code=404, detail="User stats not found")

        total_problems = current["total_problems"]
        total_correct = current["total_correct"] + (1 if attempt.is_correct else 0)
        total_attempts = current["total_attempts"] + 1
        current_streak = (current["current_streak"] + 1) if attempt.is_correct else 0
        best_streak = max(current["best_streak"], current_streak)
        success_rate = (total_correct / total_attempts) * 100 if total_attempts > 0 else 0.0

        conn.execute(
            "UPDATE training_stats SET total_correct = ?, total_attempts = ?, success_rate = ?, "
            "current_streak = ?, best_streak = ?, last_update = CURRENT_TIMESTAMP WHERE user_id = ?",
            (total_correct, total_attempts, success_rate, current_streak, best_streak, user_id),
        )
        conn.execute(
            "INSERT OR IGNORE INTO problem_stats "
            "(user_id, problem_id, attempts, solved, first_try_solved, mastery_level, consecutive_correct) "
            "VALUES (?, ?, 0, FALSE, FALSE, 0, 0)",
            (user_id, attempt.problem_id),
        )
        prow = conn.execute(
            "SELECT attempts, solved, first_try_solved, consecutive_correct, mastery_level "
            "FROM problem_stats WHERE user_id = ? AND problem_id = ?",
            (user_id, attempt.problem_id),
        ).fetchone()

        attempts = (prow["attempts"] or 0) + 1
        was_solved = bool(prow["solved"])
        new_solved = was_solved or attempt.is_correct
        solved_on_first_try = attempt.is_correct and attempts == 1
        first_try_solved = bool(prow["first_try_solved"]) or solved_on_first_try
        consecutive_correct = (prow["consecutive_correct"] or 0) + 1 if attempt.is_correct else 0
        mastery_level = prow["mastery_level"] or 0
        mastery_level = (
            min(8, mastery_level + (2 if solved_on_first_try else 1))
            if attempt.is_correct
            else max(0, mastery_level - 1)
        )

        now_utc = datetime.now(UTC)
        interval_days = MASTERY_INTERVALS.get(mastery_level, 0)
        next_review_date = (now_utc + timedelta(days=interval_days)).date().isoformat()
        newly_solved_delta = 1 if (not was_solved and attempt.is_correct) else 0

        if newly_solved_delta:
            conn.execute(
                "UPDATE training_stats SET total_problems = ? WHERE user_id = ?",
                (total_problems + 1, user_id),
            )

        conn.execute(
            "UPDATE problem_stats SET attempts = ?, solved = ?, first_try_solved = ?, "
            "last_attempt = CURRENT_TIMESTAMP, mastery_level = ?, consecutive_correct = ?, "
            "next_review_date = ?, last_interval_days = ? WHERE user_id = ? AND problem_id = ?",
            (
                attempts, new_solved, first_try_solved, mastery_level,
                consecutive_correct, next_review_date, interval_days, user_id, attempt.problem_id,
            ),
        )

        correct_delta = 1 if attempt.is_correct else 0
        for cat_type, cat_val in (
            ("error_type", str(attempt.position.get("error_type", "")).lower()),
            ("player_color", str(attempt.position.get("player_color", ""))),
        ):
            if not cat_val:
                continue
            conn.execute(
                "INSERT OR IGNORE INTO category_stats "
                "(user_id, category_type, category_value, total, correct, attempts) "
                "VALUES (?, ?, ?, 0, 0, 0)",
                (user_id, cat_type, cat_val),
            )
            conn.execute(
                "UPDATE category_stats SET total = total + ?, correct = correct + ?, "
                "attempts = attempts + 1, last_update = CURRENT_TIMESTAMP "
                "WHERE user_id = ? AND category_type = ? AND category_value = ?",
                (newly_solved_delta, correct_delta, user_id, cat_type, cat_val),
            )

        today_iso = now_utc.date().isoformat()
        conn.execute(
            "INSERT OR IGNORE INTO daily_stats (user_id, date, problems, correct, attempts) "
            "VALUES (?, ?, 0, 0, 0)",
            (user_id, today_iso),
        )
        conn.execute(
            "UPDATE daily_stats SET problems = problems + ?, correct = correct + ?, "
            "attempts = attempts + 1 WHERE user_id = ? AND date = ?",
            (newly_solved_delta, correct_delta, user_id, today_iso),
        )
        conn.commit()
        return {"message": "Attempt recorded successfully"}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/api/sessions")
def create_session(
    session: TrainingSession, conn: DbConn, user_id: str = "default_user"
) -> dict[str, str]:
    """Create or update a training session without duplicating rows."""
    conn.execute(
        """
        INSERT INTO training_sessions
            (user_id, session_id, start_time, end_time, total_attempts,
             correct_answers, completed_problems, problems_data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, session_id) DO UPDATE SET
            start_time = excluded.start_time, end_time = excluded.end_time,
            total_attempts = excluded.total_attempts, correct_answers = excluded.correct_answers,
            completed_problems = excluded.completed_problems, problems_data = excluded.problems_data
        """,
        (
            user_id, session.session_id, session.start_time, session.end_time,
            session.total_attempts, session.correct_answers, session.completed_problems,
            json.dumps(session.problems),
        ),
    )
    conn.commit()
    return {"message": "Session saved successfully"}


@app.get("/api/sessions")
def get_sessions(
    conn: DbConn, user_id: str = "default_user", limit: int = 100
) -> list[dict[str, Any]]:
    """Get training sessions history."""
    rows = conn.execute(
        "SELECT session_id, start_time, end_time, total_attempts, correct_answers, "
        "completed_problems, problems_data FROM training_sessions "
        "WHERE user_id = ? ORDER BY start_time DESC LIMIT ?",
        (user_id, limit),
    ).fetchall()
    return [
        {
            "session_id": row["session_id"],
            "start_time": row["start_time"],
            "end_time": row["end_time"],
            "total_attempts": row["total_attempts"],
            "correct_answers": row["correct_answers"],
            "completed_problems": row["completed_problems"],
            "problems": json.loads(row["problems_data"]) if row["problems_data"] else [],
        }
        for row in rows
    ]


@app.delete("/api/stats/reset")
def reset_stats(conn: DbConn, user_id: str = "default_user") -> dict[str, str]:
    """Reset all statistics for a user."""
    try:
        conn.execute("BEGIN")
        conn.execute(
            "UPDATE training_stats SET total_problems = 0, total_correct = 0, total_attempts = 0, "
            "success_rate = 0.0, current_streak = 0, best_streak = 0, "
            "last_update = CURRENT_TIMESTAMP WHERE user_id = ?",
            (user_id,),
        )
        for query in RESET_USER_DELETE_QUERIES:
            conn.execute(query, (user_id,))
        conn.commit()
        return {"message": "Statistics reset successfully"}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.get("/api/datasets")
def list_datasets() -> dict[str, list[dict[str, Any]]]:
    """List available game analysis datasets from game_analysis/ with stat-keyed caching."""
    if not GAME_ANALYSIS_DIR.is_dir():
        return {"datasets": []}
    datasets = [
        meta
        for file_path in sorted(GAME_ANALYSIS_DIR.glob("*_analysis.json"), key=lambda p: p.name)
        if file_path.is_file() and (meta := _read_dataset_metadata(file_path)) is not None
    ]
    return {"datasets": datasets}


@app.get("/api/datasets/{dataset_id}")
def get_dataset(dataset_id: str) -> list[Any]:
    """Serve a specific game analysis dataset by ID."""
    if "/" in dataset_id or "\\" in dataset_id or ".." in dataset_id or not DATASET_ID_PATTERN.fullmatch(dataset_id):
        raise HTTPException(status_code=400, detail="Invalid dataset_id")

    base_dir = GAME_ANALYSIS_DIR.resolve()
    target_path = (base_dir / f"{dataset_id}.json").resolve()
    try:
        target_path.relative_to(base_dir)
    except ValueError as e:
        raise HTTPException(status_code=400, detail="Invalid dataset_id") from e

    if not target_path.is_file():
        raise HTTPException(status_code=404, detail="Dataset not found")
    try:
        with target_path.open("r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        raise HTTPException(status_code=500, detail=f"Failed to read dataset: {e}") from e
    if not isinstance(data, list):
        raise HTTPException(status_code=500, detail="Dataset file does not contain a JSON array")
    return data


@app.get("/api/export")
def export_data(conn: DbConn, user_id: str = "default_user") -> dict[str, Any]:
    """Export all user data."""
    stats = get_stats(conn=conn, user_id=user_id)
    sessions = get_sessions(conn=conn, user_id=user_id)
    return {
        "stats": stats.model_dump(),
        "sessions": sessions,
        "export_date": datetime.now(UTC).isoformat(),
        "user_id": user_id,
    }


@app.post("/api/import")
def import_data(
    payload: ImportPayload, conn: DbConn, user_id: str = "default_user"
) -> dict[str, Any]:
    """Import exported training statistics and sessions for a user in a single transaction."""
    target_user = user_id if user_id != "default_user" else (payload.user_id or "default_user")
    stats = payload.stats or {}
    sessions = payload.sessions or []

    try:
        conn.execute("BEGIN")
        now_ts = datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S")
        for query in ALL_USER_DELETE_QUERIES:
            conn.execute(query, (target_user,))

        conn.execute(
            "INSERT INTO training_stats (user_id, total_problems, total_correct, total_attempts, "
            "success_rate, current_streak, best_streak, last_update) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                target_user,
                int(stats.get("total_problems", 0) or 0),
                int(stats.get("total_correct", 0) or 0),
                int(stats.get("total_attempts", 0) or 0),
                float(stats.get("success_rate", 0.0) or 0.0),
                int(stats.get("streak", stats.get("current_streak", 0)) or 0),
                int(stats.get("best_streak", 0) or 0),
                stats.get("last_update") or now_ts,
            ),
        )

        problem_rows = [
            (
                target_user, str(pid), int(p.get("attempts", 0) or 0),
                bool(p.get("solved", False)), bool(p.get("first_try_solved", False)),
                p.get("last_attempt") or now_ts, int(p.get("mastery_level", 0) or 0),
                int(p.get("consecutive_correct", 0) or 0), p.get("next_review_date"),
                int(p.get("last_interval_days", 0) or 0),
            )
            for pid, p in (stats.get("problem_stats") or {}).items()
            if isinstance(p, dict)
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO problem_stats "
            "(user_id, problem_id, attempts, solved, first_try_solved, last_attempt, "
            "mastery_level, consecutive_correct, next_review_date, last_interval_days) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            problem_rows,
        )

        category_rows = [
            (
                target_user, str(ctype), str(cval),
                int(c.get("total", 0) or 0), int(c.get("correct", 0) or 0), int(c.get("attempts", 0) or 0),
            )
            for ctype, vals in (stats.get("category_stats") or {}).items()
            if isinstance(vals, dict)
            for cval, c in vals.items()
            if isinstance(c, dict)
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO category_stats "
            "(user_id, category_type, category_value, total, correct, attempts) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            category_rows,
        )

        daily_rows = [
            (
                target_user, str(day),
                int(d.get("problems", 0) or 0), int(d.get("correct", 0) or 0), int(d.get("attempts", 0) or 0),
            )
            for day, d in (stats.get("daily_stats") or {}).items()
            if isinstance(d, dict)
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO daily_stats (user_id, date, problems, correct, attempts) "
            "VALUES (?, ?, ?, ?, ?)",
            daily_rows,
        )

        session_rows = [
            (
                target_user, str(s.get("session_id", "")), s.get("start_time") or now_ts,
                s.get("end_time"), int(s.get("total_attempts", 0) or 0),
                int(s.get("correct_answers", 0) or 0), int(s.get("completed_problems", 0) or 0),
                json.dumps(s.get("problems", [])),
            )
            for s in sessions
            if isinstance(s, dict)
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO training_sessions "
            "(user_id, session_id, start_time, end_time, total_attempts, "
            "correct_answers, completed_problems, problems_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            session_rows,
        )

        conn.commit()
        return {
            "message": "Data imported successfully",
            "imported_problems": len(problem_rows),
            "imported_sessions": len(session_rows),
        }
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=f"Import failed: {e}") from e


@app.get("/api/spaced-repetition/queue")
def get_spaced_repetition_queue(
    conn: DbConn, user_id: str = "default_user", max_problems: int = 50
) -> dict[str, Any]:
    """Get problems scheduled for spaced repetition review."""
    try:
        rows = conn.execute(
            "SELECT problem_id, attempts, solved, first_try_solved, last_attempt, "
            "mastery_level, consecutive_correct, next_review_date, last_interval_days, "
            "JULIANDAY('now') - JULIANDAY(last_attempt) AS days_since_last_attempt "
            "FROM problem_stats WHERE user_id = ? "
            "ORDER BY next_review_date ASC NULLS FIRST, last_attempt ASC",
            (user_id,),
        ).fetchall()

        today = datetime.now(UTC).date()
        problem_stats: list[dict[str, Any]] = []
        for row in rows:
            attempts = row["attempts"] or 0
            solved = bool(row["solved"])
            mastery_level = row["mastery_level"] or 0
            consecutive_correct = row["consecutive_correct"] or 0
            next_review_raw = row["next_review_date"]
            review_date = (
                datetime.strptime(str(next_review_raw)[:10], "%Y-%m-%d").date()
                if next_review_raw
                else today
            )
            priority = 100
            if review_date < today:
                priority += (today - review_date).days * 15
            if not solved or mastery_level == 0:
                priority += 50
            if attempts > consecutive_correct:
                priority += (attempts - consecutive_correct) * 10
            priority += random.randint(-5, 5) - mastery_level * 10

            problem_stats.append(
                {
                    "problem_id": row["problem_id"],
                    "attempts": attempts,
                    "solved": solved,
                    "first_try_solved": bool(row["first_try_solved"]),
                    "last_attempt": row["last_attempt"],
                    "days_since_last_attempt": row["days_since_last_attempt"] or 0,
                    "mastery_level": mastery_level,
                    "consecutive_correct": consecutive_correct,
                    "next_review_date": next_review_raw,
                    "last_interval_days": row["last_interval_days"] or 0,
                    "is_due": review_date <= today or mastery_level == 0,
                    "priority": priority,
                    "days_overdue": max(0, (today - review_date).days) if next_review_raw else 0,
                }
            )

        problem_stats.sort(key=lambda item: item["priority"], reverse=True)
        all_due = [p for p in problem_stats if p["is_due"]]
        return {
            "due_problems": all_due[: max(0, max_problems)],
            "total_problems": len(problem_stats),
            "due_count": len(all_due),
            "mastered_count": sum(1 for p in problem_stats if p["mastery_level"] >= 5),
            "new_problems": sum(1 for p in problem_stats if p["mastery_level"] == 0),
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database error: {e}") from e


@app.get("/api/database/content")
def get_database_content(conn: DbConn) -> dict[str, list[dict[str, Any]]]:
    """Get all database table contents for viewing."""
    try:
        return {
            table: [dict(row) for row in conn.execute(query).fetchall()]
            for table, query in TABLE_SELECT_QUERIES.items()
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database error: {e}") from e


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
