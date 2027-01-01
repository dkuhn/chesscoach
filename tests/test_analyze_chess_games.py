"""Unit tests for analyze_chess_games.py using deterministic mocks."""

from concurrent.futures import Future

import chess
import chess.engine
import httpx
import pytest

import analyze_chess_games as acg


class MockSimpleEngine:
    """Lightweight deterministic mock for chess.engine.SimpleEngine."""

    def __init__(self, eval_by_ply, multipv_by_fen=None, fail_on_analyse=False):
        self.eval_by_ply = list(eval_by_ply)
        self.multipv_by_fen = multipv_by_fen or {}
        self.fail_on_analyse = fail_on_analyse
        self.single_pv_calls = 0
        self.multipv_calls = 0
        self.configured_options = None
        self.closed = False

    def configure(self, options):
        self.configured_options = dict(options)

    def analyse(self, board, limit, multipv=None):
        if self.fail_on_analyse:
            raise chess.engine.EngineTerminatedError("Stockfish crashed")

        if multipv and multipv > 1:
            self.multipv_calls += 1
            entries = self.multipv_by_fen.get(board.fen())
            if entries is None:
                first_legal = next(iter(board.legal_moves))
                entries = [(0, [first_legal.uci()])]
            results = []
            for cp, uci_line in entries:
                pv = [chess.Move.from_uci(u) for u in uci_line]
                results.append(
                    {
                        "score": chess.engine.PovScore(chess.engine.Cp(cp), board.turn),
                        "pv": pv,
                    }
                )
            return results

        idx = self.single_pv_calls
        self.single_pv_calls += 1
        cp = self.eval_by_ply[idx] if idx < len(self.eval_by_ply) else 0
        pv = []
        if not board.is_game_over():
            pv = [next(iter(board.legal_moves))]
        return {
            "score": chess.engine.PovScore(chess.engine.Cp(cp), board.turn),
            "pv": pv,
        }

    def quit(self):
        self.closed = True


def _build_pgn(moves_text, headers=None):
    default_headers = {
        "Event": "Live Chess",
        "Site": "Chess.com",
        "Link": "https://www.chess.com/game/live/123456789",
        "UTCDate": "2026.03.15",
        "Date": "2026.03.15",
        "White": "HeroPlayer",
        "Black": "RivalPlayer",
        "WhiteElo": "1650",
        "BlackElo": "1620",
        "TimeControl": "180+2",
        "Result": "0-1",
        "ECOUrl": "https://www.chess.com/openings/Scandinavian-Defense-Mieses-Kotrc-Variation",
    }
    if headers:
        default_headers.update(headers)
    header_lines = [f'[{k} "{v}"]' for k, v in default_headers.items()]
    return "\n".join(header_lines) + "\n\n" + moves_text + "\n"


def _patch_engine(monkeypatch, mock_engine):
    monkeypatch.setattr(
        chess.engine.SimpleEngine,
        "popen_uci",
        classmethod(lambda cls, path: mock_engine),
    )


def test_evaluation_reuse_calls_single_pv_once_per_ply_plus_initial(monkeypatch):
    pgn = _build_pgn("1. e4 e5 2. Nf3 Nc6")
    engine = MockSimpleEngine(eval_by_ply=[20, -20, 20, -20, 20])
    _patch_engine(monkeypatch, engine)

    problems = acg.analyze_game_with_engine(
        pgn,
        engine_path="/fake/stockfish",
        username_to_analyze="HeroPlayer",
    )

    assert problems == []
    assert engine.single_pv_calls == 5
    assert engine.multipv_calls == 0
    assert engine.closed is True


def test_borrowed_engine_is_not_closed_by_analyze_game():
    pgn = _build_pgn("1. e4 e5")
    engine = MockSimpleEngine(eval_by_ply=[20, -20, 20])

    problems = acg.analyze_game_with_engine(
        pgn,
        username_to_analyze="HeroPlayer",
        engine=engine,
    )

    assert problems == []
    assert engine.single_pv_calls == 3
    assert engine.closed is False


def test_capture_fen_before_vs_fen_move_number_multipv_lines_and_metadata(monkeypatch):
    pgn = _build_pgn("1. e4 d5 2. exd5 Qxd5")

    board = chess.Board()
    board.push_san("e4")
    board.push_san("d5")
    expected_fen_before = board.fen()
    board_after = board.copy()
    board_after.push_san("exd5")
    expected_fen_after = board_after.fen()

    best_pv_uci = ["g1f3", "d5e4", "f3g5", "g8f6", "b1c3", "c8f5"]
    alt_within_tolerance_uci = ["b1c3", "d5d4"]
    alt_duplicate_uci = ["g1f3", "d5e4"]
    alt_outside_tolerance_uci = ["d2d3", "d5e4"]

    engine = MockSimpleEngine(
        eval_by_ply=[20, -20, 50, 200, -200],
        multipv_by_fen={
            expected_fen_before: [
                (50, best_pv_uci),
                (20, alt_within_tolerance_uci),
                (50, alt_duplicate_uci),
                (19, alt_outside_tolerance_uci),
            ]
        },
    )
    _patch_engine(monkeypatch, engine)

    problems = acg.analyze_game_with_engine(
        pgn,
        engine_path="/fake/stockfish",
        username_to_analyze="HeroPlayer",
    )

    assert len(problems) == 1
    assert engine.single_pv_calls == 5
    assert engine.multipv_calls == 1

    prob = problems[0]
    assert prob["fen_before"] == expected_fen_before
    assert prob["fen"] == expected_fen_after
    before_board = chess.Board(prob["fen_before"])
    after_board = chess.Board(prob["fen"])
    assert before_board.piece_at(chess.D5) == chess.Piece(chess.PAWN, chess.BLACK)
    assert after_board.piece_at(chess.D5) == chess.Piece(chess.PAWN, chess.WHITE)
    assert before_board.piece_at(chess.E4) == chess.Piece(chess.PAWN, chess.WHITE)
    assert after_board.piece_at(chess.E4) is None

    assert prob["move_number"] == 2
    assert prob["player_color"] == "white"
    assert prob["player_move"] == "e4d5"
    assert prob["player_move_san"] == "exd5"
    assert prob["error_type"] == "Blunder"
    assert prob["eval_before_move_cp"] == 50
    assert prob["eval_after_move_cp"] == -200

    assert prob["best_move"] == "g1f3"
    assert prob["best_move_san"] == "Nf3"
    assert prob["acceptable_moves"] == ["g1f3", "b1c3"]

    expected_top5_moves = [chess.Move.from_uci(u) for u in best_pv_uci[:5]]
    assert prob["best_line_uci"] == best_pv_uci[:5]
    assert prob["best_line_san"] == before_board.copy().variation_san(expected_top5_moves).split()

    assert prob["opening"] == "Scandinavian Defense Mieses Kotrc Variation"
    assert prob["game_date"] == "2026.03.15"
    assert prob["white"] == "HeroPlayer"
    assert prob["black"] == "RivalPlayer"
    assert prob["opponent_name"] == "RivalPlayer"
    assert prob["player_rating"] == 1650
    assert prob["opponent_rating"] == 1620
    assert prob["time_control"] == "180+2"
    assert prob["result"] == "0-1"
    assert prob["game_url"] == "https://www.chess.com/game/live/123456789"


def test_fullmove_number_for_black_player_mistakes(monkeypatch):
    pgn = _build_pgn("1. e4 e5 2. Nf3 Nc6")
    engine = MockSimpleEngine(eval_by_ply=[0, 0, 150, -100, 350])
    _patch_engine(monkeypatch, engine)

    problems = acg.analyze_game_with_engine(
        pgn,
        engine_path="/fake/stockfish",
        username_to_analyze="RivalPlayer",
    )

    assert len(problems) == 2
    assert problems[0]["move_number"] == 1
    assert problems[0]["player_color"] == "black"
    assert problems[0]["error_type"] == "Mistake"
    assert problems[0]["opponent_name"] == "HeroPlayer"
    assert problems[0]["player_rating"] == 1620
    assert problems[0]["opponent_rating"] == 1650

    assert problems[1]["move_number"] == 2
    assert problems[1]["player_color"] == "black"
    assert problems[1]["error_type"] == "Blunder"


def test_noise_filter_skips_already_decided_positions_with_zero_multipv(monkeypatch):
    pgn = _build_pgn("1. e4 e5 2. Nf3 Nc6")
    engine = MockSimpleEngine(eval_by_ply=[600, -200, -600, 900, -900])
    _patch_engine(monkeypatch, engine)

    problems = acg.analyze_game_with_engine(
        pgn,
        engine_path="/fake/stockfish",
        username_to_analyze="HeroPlayer",
        max_eval_cp=500,
    )

    assert problems == []
    assert engine.single_pv_calls == 5
    assert engine.multipv_calls == 0


def test_engine_error_returns_none_and_is_not_persisted_to_cache(monkeypatch, tmp_path):
    pgn = _build_pgn("1. e4 e5 2. Nf3 Nc6")
    failing_engine = MockSimpleEngine(eval_by_ply=[], fail_on_analyse=True)
    _patch_engine(monkeypatch, failing_engine)

    result = acg.analyze_game_with_engine(
        pgn,
        engine_path="/fake/stockfish",
        username_to_analyze="HeroPlayer",
    )
    assert result is None
    assert failing_engine.closed is True

    db_path = tmp_path / "cache.db"
    with acg.AnalysisCache(db_path) as cache:
        with pytest.raises(ValueError):
            cache.set("k1", None)  # type: ignore[arg-type]

    class _ImmediateExecutor:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def submit(self, fn, task):
            fut = Future()
            fut.set_result(None)
            return fut

    monkeypatch.setattr(acg, "ProcessPoolExecutor", _ImmediateExecutor)
    positions = acg.analyze_games_in_parallel(
        [pgn],
        stockfish_path="/fake/stockfish",
        time_limit=0.1,
        username="HeroPlayer",
        game_type="blitz",
        cache_db_path=db_path,
    )
    assert positions == []

    cache_key = acg.make_cache_key(
        acg.get_game_hash(pgn),
        "HeroPlayer",
        "blitz",
        time_limit=0.1,
        analysis_depth=acg.ANALYSIS_DEPTH,
        max_eval_cp=acg.MAX_EVAL_FOR_TRAINING_CP,
    )
    with acg.AnalysisCache(db_path) as cache:
        assert cache.get(cache_key) is None


def test_analysis_cache_separates_keys_on_max_eval_and_depth(tmp_path):
    assert acg.CACHE_VERSION == "v3"
    db_path = tmp_path / "cache.db"
    game_hash = "abcdef1234567890"

    key_base = acg.make_cache_key(
        game_hash,
        "HeroPlayer",
        "blitz",
        time_limit=0.1,
        analysis_depth=0,
        max_eval_cp=500,
    )
    key_diff_max_eval = acg.make_cache_key(
        game_hash,
        "HeroPlayer",
        "blitz",
        time_limit=0.1,
        analysis_depth=0,
        max_eval_cp=800,
    )
    key_diff_depth = acg.make_cache_key(
        game_hash,
        "HeroPlayer",
        "blitz",
        time_limit=0.1,
        analysis_depth=14,
        max_eval_cp=500,
    )

    assert key_base != key_diff_max_eval
    assert key_base != key_diff_depth
    assert key_diff_max_eval != key_diff_depth

    sample_entry = [{"move_number": 2, "error_type": "Blunder"}]
    with acg.AnalysisCache(db_path) as cache:
        cache.set(key_base, sample_entry)
        assert cache.get(key_base) == sample_entry
        assert cache.get(key_diff_max_eval) is None
        assert cache.get(key_diff_depth) is None

    # Verify clear_cache removes SQLite DB and legacy JSON files
    legacy_file = tmp_path / "v2_HeroPlayer_blitz_old.json"
    legacy_file.write_text("[]", encoding="utf-8")
    acg.clear_cache(cache_dir=tmp_path, db_path=db_path)
    assert not db_path.exists()
    assert not legacy_file.exists()


def test_httpx_retry_backoff_on_429_succeeds(monkeypatch):
    attempts = 0
    sleep_delays = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "2"})
        if attempts == 2:
            return httpx.Response(429)
        return httpx.Response(
            200,
            json={"archives": ["https://api.chess.com/pub/player/heroplayer/games/2026/03"]},
        )

    monkeypatch.setattr(acg.time, "sleep", lambda delay: sleep_delays.append(delay))

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as client:
        archives = acg.fetch_chesscom_archives("HeroPlayer", client=client)

    assert attempts == 3
    assert sleep_delays == [2.0, 2.0]
    assert archives == ["https://api.chess.com/pub/player/heroplayer/games/2026/03"]
