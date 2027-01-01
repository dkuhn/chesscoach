"""Unit tests for update_trainer_data.py (resolve_source_file and print_dataset_summary)."""

from pathlib import Path
import sys
import types

import pytest


def _load_update_trainer_data():
    """Import update_trainer_data, with a Python 3.9 fallback for PEP 604 annotations."""
    try:
        import update_trainer_data as mod

        return mod
    except TypeError:
        if sys.version_info >= (3, 10):
            raise
        src_path = Path(__file__).resolve().parent.parent / "update_trainer_data.py"
        source = "from __future__ import annotations\n" + src_path.read_text(encoding="utf-8")
        mod = types.ModuleType("update_trainer_data")
        mod.__file__ = str(src_path)
        exec(compile(source, str(src_path), "exec"), mod.__dict__)
        return mod


utd = _load_update_trainer_data()


def test_resolve_source_file_explicit_username_match(tmp_path):
    alice_file = tmp_path / "alice_blitz_analysis.json"
    bob_file = tmp_path / "bob_blitz_analysis.json"
    alice_file.write_text("[]", encoding="utf-8")
    bob_file.write_text("[]", encoding="utf-8")

    result = utd.resolve_source_file(tmp_path, "blitz", "alice")
    assert result == alice_file


def test_resolve_source_file_unique_wildcard_fallback(tmp_path, capsys):
    only_file = tmp_path / "bob_rapid_analysis.json"
    only_file.write_text("[]", encoding="utf-8")

    # Even when explicit username doesn't match, unique *_{game_type}_analysis.json is returned
    result = utd.resolve_source_file(tmp_path, "rapid", "alice")
    assert result == only_file
    out = capsys.readouterr().out
    assert "alice_rapid_analysis.json not found" in out

    # Also works when username is empty
    result_empty_user = utd.resolve_source_file(tmp_path, "rapid", "")
    assert result_empty_user == only_file


def test_resolve_source_file_ambiguous_multiple_matches(tmp_path, capsys):
    (tmp_path / "alice_bullet_analysis.json").write_text("[]", encoding="utf-8")
    (tmp_path / "bob_bullet_analysis.json").write_text("[]", encoding="utf-8")

    result = utd.resolve_source_file(tmp_path, "bullet", "charlie")
    assert result is None
    out = capsys.readouterr().out
    assert "Multiple analysis files found for 'bullet'" in out
    assert "alice_bullet_analysis.json" in out
    assert "bob_bullet_analysis.json" in out


def test_resolve_source_file_missing(tmp_path, capsys):
    (tmp_path / "alice_blitz_analysis.json").write_text("[]", encoding="utf-8")

    result = utd.resolve_source_file(tmp_path, "daily", "alice")
    assert result is None
    out = capsys.readouterr().out
    assert "No analysis file found for game type 'daily'" in out
    assert "alice_blitz_analysis.json" in out


def test_print_dataset_summary_v2_vs_legacy_counts(capsys):
    mixed_data = [
        {
            "game_url": "https://chess.com/game/1",
            "error_type": "Blunder",
            "fen_before": "fen1",
            "acceptable_moves": ["e2e4"],
        },
        {
            "game_url": "https://chess.com/game/1",
            "error_type": "Mistake",
            "fen_before": "fen2",
            "acceptable_moves": ["d2d4", "g1f3"],
        },
        {
            "game_url": "https://chess.com/game/2",
            "error_type": "Blunder",
            "fen": "legacy_only_fen",
        },
    ]

    utd.print_dataset_summary(mixed_data)
    out = capsys.readouterr().out

    assert "Loaded 3 training positions across 2 unique games" in out
    assert "Blunder: 2" in out
    assert "Mistake: 1" in out
    assert "fen_before: 2/3" in out
    assert "acceptable_moves: 2/3" in out
    assert "Format: 2 v2, 1 legacy" in out


def test_print_dataset_summary_pure_legacy(capsys):
    legacy_data = [
        {"game_url": "https://chess.com/game/9", "error_type": "Mistake", "fen": "f1"},
        {"game_url": "https://chess.com/game/10", "error_type": "Blunder", "fen": "f2"},
    ]

    utd.print_dataset_summary(legacy_data)
    out = capsys.readouterr().out

    assert "Loaded 2 training positions across 2 unique games" in out
    assert "fen_before: 0/2" in out
    assert "acceptable_moves: 0/2" in out
    assert "Format: 0 v2, 2 legacy" in out
