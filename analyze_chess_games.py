"""Download Chess.com games and analyze player blunders/mistakes with Stockfish."""

from __future__ import annotations

import argparse
import atexit
import contextlib
import hashlib
import io
import json
import logging
import multiprocessing
import os
import shutil
import sqlite3
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import chess
import chess.engine
import chess.pgn
import httpx
from dotenv import load_dotenv
from tqdm import tqdm

load_dotenv()

logger = logging.getLogger(__name__)

# --- Configuration ---
CHESSCOM_USERNAME = os.getenv("CHESSCOM_USERNAME", "")
CHESSCOM_CONTACT = os.getenv("CHESSCOM_CONTACT", "contact@example.com")
STOCKFISH_PATH = os.getenv("STOCKFISH_PATH", "/opt/homebrew/bin/stockfish")
OUTPUT_DIR = "game_analysis"
CACHE_DIR = "game_cache"
CACHE_DB_PATH = str(Path(CACHE_DIR) / "cache.db")
CACHE_VERSION = "v3"

ENGINE_TIME_LIMIT = float(os.getenv("ENGINE_TIME_LIMIT", "0.1"))
ANALYSIS_DEPTH = int(os.getenv("ANALYSIS_DEPTH", "0"))
MAX_WORKERS = min(multiprocessing.cpu_count(), 8)

BLUNDER_THRESHOLD_CP = 200
MISTAKE_THRESHOLD_CP = 100
MAX_EVAL_FOR_TRAINING_CP = int(os.getenv("MAX_EVAL_FOR_TRAINING_CP", "500"))
ACCEPTABLE_MOVE_TOLERANCE_CP = 30

_RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}
_COMMON_STOCKFISH_PATHS = (
    "/opt/homebrew/bin/stockfish",
    "/usr/local/bin/stockfish",
    "/usr/games/stockfish",
    "/usr/bin/stockfish",
)

_WORKER_ENGINE: chess.engine.SimpleEngine | None = None


def _build_http_client(timeout: float = 30.0) -> httpx.Client:
    contact = os.getenv("CHESSCOM_CONTACT", CHESSCOM_CONTACT)
    headers = {
        "User-Agent": f"ChessTrainer/1.0 (https://github.com/chess-trainer; {contact})",
        "Accept": "application/json",
    }
    return httpx.Client(headers=headers, timeout=timeout, follow_redirects=True)


def _request_json_with_retry(
    client: httpx.Client,
    url: str,
    *,
    timeout: float = 30.0,
    max_retries: int = 4,
    base_delay: float = 1.0,
) -> dict[str, Any] | None:
    """GET JSON with exponential backoff on HTTP 429, 5xx, and transient network errors."""
    for attempt in range(max_retries + 1):
        try:
            response = client.get(url, timeout=timeout)
            if response.status_code in _RETRYABLE_STATUS_CODES:
                if attempt == max_retries:
                    logger.error("HTTP %s from %s after %d retries", response.status_code, url, max_retries)
                    return None
                retry_after = response.headers.get("Retry-After")
                delay = float(retry_after) if retry_after and retry_after.isdigit() else base_delay * (2**attempt)
                logger.warning("HTTP %s from %s; retrying in %.2fs", response.status_code, url, delay)
                time.sleep(delay)
                continue
            response.raise_for_status()
            return response.json()
        except httpx.RequestError as exc:
            if attempt == max_retries:
                logger.error("Request error fetching %s after %d retries: %s", url, max_retries, exc)
                return None
            delay = base_delay * (2**attempt)
            logger.warning("Transient error fetching %s (%s); retrying in %.2fs", url, exc, delay)
            time.sleep(delay)
        except httpx.HTTPStatusError as exc:
            logger.error("HTTP error fetching %s: %s", url, exc)
            return None
    return None


def _fetch_json(url: str, timeout: float, client: httpx.Client | None = None) -> dict[str, Any] | None:
    ctx = _build_http_client(timeout=timeout) if client is None else contextlib.nullcontext(client)
    with ctx as http_client:
        return _request_json_with_retry(http_client, url, timeout=timeout)


def fetch_chesscom_archives(username: str, client: httpx.Client | None = None) -> list[str]:
    """Fetch the list of monthly game archive URLs for a Chess.com user."""
    data = _fetch_json(f"https://api.chess.com/pub/player/{username}/games/archives", 15.0, client)
    return data.get("archives", []) if isinstance(data, dict) else []


def fetch_games_from_archive(archive_url: str, client: httpx.Client | None = None) -> list[dict[str, Any]]:
    """Fetch game records from a specific Chess.com monthly archive URL."""
    data = _fetch_json(archive_url, 30.0, client)
    return data.get("games", []) if isinstance(data, dict) else []


def download_games_by_type(
    username: str,
    game_type: str = "blitz",
    max_games: int | None = None,
    client: httpx.Client | None = None,
) -> list[str]:
    """Download PGNs of a given time class for a Chess.com user using a pooled HTTP client."""
    all_pgns: list[str] = []
    ctx = _build_http_client(timeout=30.0) if client is None else contextlib.nullcontext(client)
    with ctx as http_client:
        archives = fetch_chesscom_archives(username, client=http_client)
        if not archives:
            logger.warning("No archives found for %s.", username)
            return []
        for i, archive_url in enumerate(reversed(archives), start=1):
            logger.info("(%d/%d) Fetching %s", i, len(archives), archive_url)
            for game_data in fetch_games_from_archive(archive_url, client=http_client):
                if game_data.get("time_class") == game_type and (pgn := game_data.get("pgn")):
                    all_pgns.append(pgn)
                    if max_games and len(all_pgns) >= max_games:
                        return all_pgns
    return all_pgns


def get_game_hash(pgn_string: str) -> str:
    return hashlib.sha256(" ".join(pgn_string.split()).encode("utf-8")).hexdigest()


def make_cache_key(
    game_hash: str,
    username: str,
    game_type: str,
    time_limit: float = ENGINE_TIME_LIMIT,
    analysis_depth: int = ANALYSIS_DEPTH,
    max_eval_cp: int = MAX_EVAL_FOR_TRAINING_CP,
    acceptable_tolerance_cp: int = ACCEPTABLE_MOVE_TOLERANCE_CP,
) -> str:
    return (
        f"{CACHE_VERSION}|{username.lower()}|{game_type}|{game_hash}|"
        f"time={time_limit}|depth={analysis_depth}|max_eval={max_eval_cp}|tol={acceptable_tolerance_cp}"
    )


class AnalysisCache:
    """SQLite-backed (WAL mode) cache for per-game analysis results."""

    def __init__(self, db_path: str | Path = CACHE_DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self.db_path)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS analysis_cache ("
            "cache_key TEXT PRIMARY KEY, results_json TEXT NOT NULL, created_at TEXT NOT NULL)"
        )
        self._conn.commit()

    def get(self, cache_key: str) -> list[dict[str, Any]] | None:
        row = self._conn.execute("SELECT results_json FROM analysis_cache WHERE cache_key = ?", (cache_key,)).fetchone()
        if row is None:
            return None
        try:
            data = json.loads(row[0])
            return data if isinstance(data, list) else None
        except json.JSONDecodeError:
            self._conn.execute("DELETE FROM analysis_cache WHERE cache_key = ?", (cache_key,))
            self._conn.commit()
            return None

    def set(self, cache_key: str, results: list[dict[str, Any]]) -> None:
        if results is None:
            raise ValueError("Refusing to cache None analysis result.")
        self._conn.execute(
            "INSERT OR REPLACE INTO analysis_cache (cache_key, results_json, created_at) VALUES (?, ?, ?)",
            (cache_key, json.dumps(results), datetime.now(UTC).isoformat()),
        )
        self._conn.commit()

    def clear(self) -> None:
        self._conn.execute("DELETE FROM analysis_cache")
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> AnalysisCache:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()


def clear_cache(cache_dir: str | Path = CACHE_DIR, db_path: str | Path | None = None) -> None:
    """Delete the SQLite cache database and any legacy JSON cache files."""
    cache_path = Path(cache_dir)
    target_db = Path(db_path) if db_path is not None else cache_path / "cache.db"
    for suffix in ("", "-wal", "-shm"):
        Path(f"{target_db}{suffix}").unlink(missing_ok=True)
    if cache_path.exists():
        for legacy_json in cache_path.glob("*.json"):
            legacy_json.unlink(missing_ok=True)


def resolve_stockfish_path(configured_path: str | None = None) -> str | None:
    """Locate a Stockfish executable via explicit path, PATH lookup, or common defaults."""
    for candidate in (configured_path, STOCKFISH_PATH, "stockfish", *_COMMON_STOCKFISH_PATHS):
        if not candidate:
            continue
        if Path(candidate).is_file():
            return candidate
        if found := shutil.which(candidate):
            return found
    return None


def _extract_opening_name(headers: chess.pgn.Headers) -> str:
    if eco_url := headers.get("ECOUrl", "").strip():
        if slug := eco_url.split("?")[0].split("#")[0].rstrip("/").rsplit("/", 1)[-1]:
            return slug.replace("-", " ")
    return headers.get("Opening", "").strip() or headers.get("ECO", "").strip()


def _parse_rating(value: Any) -> int | None:
    text = str(value).strip() if value is not None else ""
    return int(text) if text.isdigit() else None


def _build_engine_limit(time_limit: float, analysis_depth: int) -> chess.engine.Limit:
    return chess.engine.Limit(depth=analysis_depth) if analysis_depth and analysis_depth > 0 else chess.engine.Limit(time=time_limit)


def _close_worker() -> None:
    global _WORKER_ENGINE
    if _WORKER_ENGINE is not None:
        with contextlib.suppress(Exception):
            _WORKER_ENGINE.quit()
        _WORKER_ENGINE = None


def _init_worker(stockfish_path: str) -> None:
    """Initialize one persistent Stockfish process per worker."""
    global _WORKER_ENGINE
    _WORKER_ENGINE = chess.engine.SimpleEngine.popen_uci(stockfish_path)
    _WORKER_ENGINE.configure({"Threads": 1, "Hash": 16})
    atexit.register(_close_worker)


def _extract_multipv_details(
    board: chess.Board,
    move: chess.Move,
    engine: chess.engine.SimpleEngine,
    limit: chess.engine.Limit,
    info_before: dict[str, Any],
) -> tuple[str, str, str, list[str], list[str], list[str]]:
    """Run MultiPV=3 on the pre-move board to extract SAN, acceptable moves, and best line."""
    best_move_uci, best_move_san = "N/A", ""
    acceptable_moves: list[str] = []
    best_line_uci: list[str] = []
    best_line_san: list[str] = []
    player_move_san = board.san(move)

    multipv_infos = engine.analyse(board, limit, multipv=3)
    if isinstance(multipv_infos, dict):
        multipv_infos = [multipv_infos]
    valid_lines = [info for info in multipv_infos if info.get("pv")]
    if not valid_lines and info_before.get("pv"):
        valid_lines = [info_before]

    if valid_lines:
        top_info = valid_lines[0]
        top_pv = top_info["pv"]
        best_move_uci = top_pv[0].uci()
        best_move_san = board.san(top_pv[0])
        top_score = top_info["score"].relative.score(mate_score=10000)
        acceptable_moves = [best_move_uci]
        for pv_info in valid_lines[1:]:
            cand_uci = pv_info["pv"][0].uci()
            cand_score = pv_info["score"].relative.score(mate_score=10000)
            if top_score - cand_score <= ACCEPTABLE_MOVE_TOLERANCE_CP and cand_uci not in acceptable_moves:
                acceptable_moves.append(cand_uci)
        best_line_moves = top_pv[:5]
        best_line_uci = [m.uci() for m in best_line_moves]
        best_line_san = board.copy().variation_san(best_line_moves).split()

    return player_move_san, best_move_uci, best_move_san, acceptable_moves, best_line_uci, best_line_san


def analyze_game_with_engine(
    pgn_string: str,
    engine_path: str | None = None,
    time_limit: float = ENGINE_TIME_LIMIT,
    username_to_analyze: str = CHESSCOM_USERNAME,
    max_eval_cp: int = MAX_EVAL_FOR_TRAINING_CP,
    analysis_depth: int = ANALYSIS_DEPTH,
    engine: chess.engine.SimpleEngine | None = None,
) -> list[dict[str, Any]] | None:
    """Analyze a single PGN game for player blunders/mistakes; returns None on engine error."""
    problematic_positions: list[dict[str, Any]] = []
    owns_engine = engine is None
    active_engine = engine
    try:
        if owns_engine:
            if not engine_path:
                raise ValueError("engine_path is required when engine is not provided.")
            active_engine = chess.engine.SimpleEngine.popen_uci(engine_path)
            active_engine.configure({"Threads": 1, "Hash": 16})

        game = chess.pgn.read_game(io.StringIO(pgn_string))
        if not game:
            logger.warning("Could not parse PGN; skipping game.")
            return []

        headers = game.headers
        white_name, black_name = headers.get("White", ""), headers.get("Black", "")
        target_lower = username_to_analyze.lower()
        if white_name.lower() != target_lower and black_name.lower() != target_lower:
            return []

        white_rating = _parse_rating(headers.get("WhiteElo"))
        black_rating = _parse_rating(headers.get("BlackElo"))
        meta = {
            "game_url": headers.get("Link") or headers.get("Site", "N/A"),
            "game_date": headers.get("UTCDate") or headers.get("Date", ""),
            "white": white_name,
            "black": black_name,
            "time_control": headers.get("TimeControl", ""),
            "result": headers.get("Result", ""),
            "opening": _extract_opening_name(headers),
        }

        limit = _build_engine_limit(time_limit, analysis_depth)
        board = game.board()
        info_before: dict[str, Any] | None = None

        for move in game.mainline_moves():
            if info_before is None:
                info_before = active_engine.analyse(board, limit)

            is_white = board.turn == chess.WHITE
            player_who_moved = white_name if is_white else black_name
            move_number = board.fullmove_number
            fen_before = board.fen()
            eval_before = info_before["score"].relative.score(mate_score=10000)

            board.push(move)
            info_after = active_engine.analyse(board, limit)
            eval_after = info_after["score"].relative.score(mate_score=10000) * -1
            eval_drop = eval_before - eval_after

            if player_who_moved and player_who_moved.lower() == target_lower and abs(eval_before) <= max_eval_cp:
                error_type = (
                    "Blunder" if eval_drop >= BLUNDER_THRESHOLD_CP
                    else "Mistake" if eval_drop >= MISTAKE_THRESHOLD_CP
                    else None
                )
                if error_type:
                    fen_after = board.fen()
                    board.pop()
                    try:
                        p_san, b_uci, b_san, acc, line_uci, line_san = _extract_multipv_details(
                            board, move, active_engine, limit, info_before
                        )
                    finally:
                        board.push(move)

                    problematic_positions.append({
                        **meta,
                        "fen_before": fen_before,
                        "fen": fen_after,
                        "move_number": move_number,
                        "player_color": "white" if is_white else "black",
                        "player_move": move.uci(),
                        "player_move_san": p_san,
                        "eval_before_move_cp": eval_before,
                        "eval_after_move_cp": eval_after,
                        "best_move": b_uci,
                        "best_move_san": b_san,
                        "acceptable_moves": acc,
                        "best_line_uci": line_uci,
                        "best_line_san": line_san,
                        "error_type": error_type,
                        "player_name": player_who_moved or username_to_analyze,
                        "opponent_name": black_name if is_white else white_name,
                        "player_rating": white_rating if is_white else black_rating,
                        "opponent_rating": black_rating if is_white else white_rating,
                    })

            info_before = info_after

    except (chess.engine.EngineError, Exception) as exc:
        logger.error("Game analysis failed: %s", exc)
        return None
    finally:
        if owns_engine and active_engine is not None:
            active_engine.quit()

    return problematic_positions


def _analyze_worker(task: tuple[str, float, str, int, int]) -> list[dict[str, Any]] | None:
    pgn_string, time_limit, username, max_eval_cp, analysis_depth = task
    return analyze_game_with_engine(
        pgn_string,
        time_limit=time_limit,
        username_to_analyze=username,
        max_eval_cp=max_eval_cp,
        analysis_depth=analysis_depth,
        engine=_WORKER_ENGINE,
    )


def analyze_games_in_parallel(
    pgns: list[str],
    stockfish_path: str,
    time_limit: float,
    username: str,
    game_type: str,
    max_workers: int = MAX_WORKERS,
    max_eval_cp: int = MAX_EVAL_FOR_TRAINING_CP,
    analysis_depth: int = ANALYSIS_DEPTH,
    cache_db_path: str | Path = CACHE_DB_PATH,
) -> list[dict[str, Any]]:
    """Check SQLite cache in the main process, then analyze uncached PGNs via persistent workers."""
    all_positions: list[dict[str, Any]] = []
    uncached: list[tuple[str, str]] = []

    with AnalysisCache(cache_db_path) as cache:
        for pgn in pgns:
            key = make_cache_key(
                get_game_hash(pgn), username, game_type,
                time_limit=time_limit, analysis_depth=analysis_depth, max_eval_cp=max_eval_cp,
            )
            cached = cache.get(key)
            if cached is not None:
                all_positions.extend(cached)
            else:
                uncached.append((key, pgn))

        if not uncached:
            return all_positions

        worker_count = max(1, min(max_workers, len(uncached)))
        with ProcessPoolExecutor(max_workers=worker_count, initializer=_init_worker, initargs=(stockfish_path,)) as ex:
            future_to_key = {
                ex.submit(_analyze_worker, (pgn, time_limit, username, max_eval_cp, analysis_depth)): key
                for key, pgn in uncached
            }
            with tqdm(total=len(future_to_key), desc="Analyzing games") as pbar:
                for future in as_completed(future_to_key):
                    key = future_to_key[future]
                    try:
                        game_problems = future.result()
                    except Exception as exc:
                        tqdm.write(f"Error analyzing game ({key[:16]}...): {exc}")
                        pbar.update(1)
                        continue
                    if game_problems is None:
                        tqdm.write(f"Skipping cache write for failed game ({key[:16]}...).")
                    else:
                        cache.set(key, game_problems)
                        all_positions.extend(game_problems)
                    pbar.update(1)

    return all_positions


def save_analysis_results(analysis_data: list[dict[str, Any]], filename: str | Path) -> None:
    output_path = Path(filename)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(analysis_data, indent=4), encoding="utf-8")
    logger.info("Analysis results saved to %s", output_path)


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Download and analyze Chess.com games for training purposes")
    parser.add_argument("--game-type", choices=["blitz", "bullet", "rapid", "daily"], default="blitz")
    parser.add_argument("--test", action="store_true", help="Analyze only the first 10 games")
    parser.add_argument("--max-games", type=int, help="Maximum number of games to download and analyze")
    parser.add_argument("--username", help="Chess.com username (overrides CHESSCOM_USERNAME)")
    parser.add_argument("--stockfish-path", help="Path to Stockfish executable (overrides STOCKFISH_PATH)")
    parser.add_argument("--clear-cache", action="store_true", help="Clear cached analysis results before running")
    parser.add_argument(
        "--max-eval",
        type=int,
        default=MAX_EVAL_FOR_TRAINING_CP,
        help=f"Skip flagging positions where |eval_before| exceeds this threshold (default: {MAX_EVAL_FOR_TRAINING_CP})",
    )
    return parser.parse_args()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    args = parse_arguments()
    username = args.username or CHESSCOM_USERNAME
    stockfish_path = resolve_stockfish_path(args.stockfish_path)
    max_games = args.max_games if args.max_games else (10 if args.test else None)

    if args.clear_cache:
        clear_cache()
        logger.info("Cache cleared.")
    if not username:
        logger.error("Missing Chess.com username. Set CHESSCOM_USERNAME or pass --username.")
        return
    if not stockfish_path:
        logger.error("Stockfish executable not found. Set STOCKFISH_PATH or pass --stockfish-path.")
        return

    pgns = download_games_by_type(username, args.game_type, max_games)
    if not pgns:
        logger.warning("No %s games downloaded. Exiting.", args.game_type)
        return

    positions = analyze_games_in_parallel(
        pgns, stockfish_path, ENGINE_TIME_LIMIT, username, args.game_type,
        max_workers=MAX_WORKERS, max_eval_cp=args.max_eval, analysis_depth=ANALYSIS_DEPTH,
    )
    output_filename = Path(OUTPUT_DIR) / f"{username}_{args.game_type}_analysis.json"
    save_analysis_results(positions, output_filename)
    logger.info("Identified %d problematic positions -> %s", len(positions), output_filename.resolve())


if __name__ == "__main__":
    main()
