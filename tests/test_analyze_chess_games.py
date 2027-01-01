"""Unit tests for analyze_chess_games.py using a deterministic mocked UCI engine."""

import os
import chess
import chess.engine
import pytest

import analyze_chess_games as acg


class MockSimpleEngine:
    """Lightweight deterministic mock for chess.engine.SimpleEngine."""

    def __init__(self, eval_by_ply, multipv_by_fen=None):
        """
        Args:
            eval_by_ply: list of centipawn scores from the side-to-move's perspective
                for each sequential single-PV call (index 0 = initial position,
                index k = position after k-th ply).
            multipv_by_fen: optional dict mapping board.fen() -> list of (cp_score, [uci_moves])
                returned when multipv > 1 is requested.
        """
        self.eval_by_ply = list(eval_by_ply)
        self.multipv_by_fen = multipv_by_fen or {}
        self.single_pv_calls = 0
        self.multipv_calls = 0
        self.configured_options = None
        self.closed = False

    def configure(self, options):
        self.configured_options = dict(options)

    def analyse(self, board, limit, multipv=None):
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
    # 4-ply game with all equal evaluations (no errors)
    pgn = _build_pgn("1. e4 e5 2. Nf3 Nc6")
    engine = MockSimpleEngine(eval_by_ply=[20, -20, 20, -20, 20])
    _patch_engine(monkeypatch, engine)

    problems = acg.analyze_game_with_engine(
        pgn,
        engine_path="/fake/stockfish",
        username_to_analyze="HeroPlayer",
    )

    assert problems == []
    # 1 initial position + 4 plies = 5 single-PV calls (NOT 2 * 4 = 8)
    assert engine.single_pv_calls == 5
    assert engine.multipv_calls == 0
    assert engine.closed is True


def test_capture_fen_before_vs_fen_move_number_multipv_lines_and_metadata(monkeypatch):
    # 1. e4 d5 2. exd5 Qxd5 (4 plies)
    # HeroPlayer (White) blunders on move 2: exd5 (a capture of Black's d5 pawn!)
    # Ply 0 (before 1. e4): White +20
    # Ply 1 (after 1. e4, Black to move): -20  -> White eval_after = +20 (drop 0)
    # Ply 2 (after 1... d5, White to move): +50  -> Black eval_after = -50
    # Ply 3 (after 2. exd5, Black to move): +200 -> White eval_after = -200 -> drop = 50 - (-200) = 250 (Blunder!)
    # Ply 4 (after 2... Qxd5, White to move): -200
    pgn = _build_pgn("1. e4 d5 2. exd5 Qxd5")

    board = chess.Board()
    board.push_san("e4")
    board.push_san("d5")
    expected_fen_before = board.fen()
    board_after = board.copy()
    board_after.push_san("exd5")
    expected_fen_after = board_after.fen()

    # Build a 6-ply best continuation starting from expected_fen_before:
    # 2. Nf3 dxe4 3. Ng5 Nf6 4. Nc3 Bf5
    best_pv_uci = ["g1f3", "d5e4", "f3g5", "g8f6", "b1c3", "c8f5"]
    alt_within_tolerance_uci = ["b1c3", "d5d4"]   # 50 - 20 = 30 cp (boundary: INCLUDED)
    alt_duplicate_uci = ["g1f3", "d5e4"]          # duplicate of #1 (must be deduplicated)
    alt_outside_tolerance_uci = ["d2d3", "d5e4"]  # 50 - 19 = 31 cp (EXCLUDED)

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
    assert engine.single_pv_calls == 5  # 1 + 4 plies
    assert engine.multipv_calls == 1

    prob = problems[0]

    # Exact fen_before vs fen around the capture move
    assert prob["fen_before"] == expected_fen_before
    assert prob["fen"] == expected_fen_after
    before_board = chess.Board(prob["fen_before"])
    after_board = chess.Board(prob["fen"])
    assert before_board.piece_at(chess.D5) == chess.Piece(chess.PAWN, chess.BLACK)
    assert after_board.piece_at(chess.D5) == chess.Piece(chess.PAWN, chess.WHITE)
    assert before_board.piece_at(chess.E4) == chess.Piece(chess.PAWN, chess.WHITE)
    assert after_board.piece_at(chess.E4) is None

    # Fullmove number accuracy
    assert prob["move_number"] == 2
    assert prob["player_color"] == "white"
    assert prob["player_move"] == "e4d5"
    assert prob["player_move_san"] == "exd5"
    assert prob["error_type"] == "Blunder"
    assert prob["eval_before_move_cp"] == 50
    assert prob["eval_after_move_cp"] == -200

    # MultiPV=3 acceptable_moves (within 30cp tolerance, deduplicated, #1 first)
    assert prob["best_move"] == "g1f3"
    assert prob["best_move_san"] == "Nf3"
    assert prob["acceptable_moves"] == ["g1f3", "b1c3"]

    # Best continuation line (capped at 5 plies)
    expected_top5_moves = [chess.Move.from_uci(u) for u in best_pv_uci[:5]]
    assert prob["best_line_uci"] == best_pv_uci[:5]
    assert prob["best_line_san"] == before_board.copy().variation_san(expected_top5_moves).split()

    # Rich metadata extraction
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
    # RivalPlayer (Black) makes a Mistake on move 1 (1... e5) and a Blunder on move 2 (2... Nc6)
    pgn = _build_pgn("1. e4 e5 2. Nf3 Nc6")
    # Ply 0 (before 1. e4, W): 0
    # Ply 1 (after 1. e4, B to move): 0 -> before 1... e5, eval_before_B = 0
    # Ply 2 (after 1... e5, W to move): +150 -> eval_after_B = -150 -> drop = 150 (Mistake, move 1)
    # Ply 3 (after 2. Nf3, B to move): -100 -> before 2... Nc6, eval_before_B = -100
    # Ply 4 (after 2... Nc6, W to move): +350 -> eval_after_B = -350 -> drop = 250 (Blunder, move 2)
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
    # White is already +600 (> max_eval_cp=500) before 1. e4 and drops to +200 (drop=400),
    # and on move 2 is already -600 (|-600| > 500) and drops to -900 (drop=300).
    # Both must be skipped by the noise filter with 0 MultiPV calls.
    pgn = _build_pgn("1. e4 e5 2. Nf3 Nc6")
    # Ply 0 (W): +600
    # Ply 1 (B): -200 -> W eval_after = +200 (drop 400, but |600| > 500 -> skip)
    # Ply 2 (W): -600
    # Ply 3 (B): +900 -> W eval_after = -900 (drop 300, but |-600| > 500 -> skip)
    # Ply 4 (W): -900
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


def test_v2_cache_filename_versioning():
    game_hash = "abcdef1234567890"
    filename = acg.get_cache_filename(game_hash, "HeroPlayer", "blitz")
    assert acg.CACHE_VERSION == "v2"
    assert os.path.dirname(filename) == acg.CACHE_DIR
    assert os.path.basename(filename) == f"v2_HeroPlayer_blitz_{game_hash}.json"
