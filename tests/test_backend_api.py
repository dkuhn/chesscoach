"""Comprehensive tests for the FastAPI chess training statistics backend."""

import json
import sqlite3
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

import backend.app as backend_app


@pytest.fixture
def isolated_env(tmp_path, monkeypatch):
    """Isolate DATABASE_PATH and GAME_ANALYSIS_DIR to tmp_path so real files are never touched."""
    db_path = tmp_path / "test_chess_training.db"
    analysis_dir = tmp_path / "game_analysis"
    analysis_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(backend_app, "DATABASE_PATH", str(db_path))
    monkeypatch.setattr(backend_app, "GAME_ANALYSIS_DIR", analysis_dir)
    monkeypatch.setattr(backend_app, "_DATASET_METADATA_CACHE", {})

    with TestClient(backend_app.app) as client:
        yield {
            "client": client,
            "db_path": db_path,
            "analysis_dir": analysis_dir,
        }


def _sample_position(error_type="Blunder", player_color="white"):
    return {
        "fen_before": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        "fen": "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        "error_type": error_type,
        "player_color": player_color,
        "best_move": "g1f3",
    }


def test_health_check_and_initial_stats_schema(isolated_env):
    client = isolated_env["client"]

    root_resp = client.get("/")
    assert root_resp.status_code == 200
    assert root_resp.json() == {"message": "Chess Training Statistics API"}

    stats_resp = client.get("/api/stats")
    assert stats_resp.status_code == 200
    data = stats_resp.json()

    expected_keys = {
        "total_problems",
        "total_correct",
        "total_attempts",
        "success_rate",
        "streak",
        "best_streak",
        "last_update",
        "problem_stats",
        "category_stats",
        "daily_stats",
    }
    assert set(data.keys()) == expected_keys
    assert data["total_problems"] == 0
    assert data["total_correct"] == 0
    assert data["total_attempts"] == 0
    assert data["success_rate"] == 0.0
    assert data["streak"] == 0
    assert data["best_streak"] == 0
    assert data["problem_stats"] == {}
    assert data["category_stats"] == {}
    assert data["daily_stats"] == {}


def test_record_attempt_mastery_first_try_streak_and_categories(isolated_env):
    client = isolated_env["client"]

    # 1. Solve prob_1 on first try -> +2 mastery bonus, first_try_solved=True, streak=1
    r1 = client.post(
        "/api/record-attempt",
        json={
            "problem_id": "prob_1",
            "position": _sample_position("Blunder", "white"),
            "is_correct": True,
            "attempt_number": 1,
        },
    )
    assert r1.status_code == 200

    stats = client.get("/api/stats").json()
    p1 = stats["problem_stats"]["prob_1"]
    assert p1["attempts"] == 1
    assert p1["solved"] is True
    assert p1["first_try_solved"] is True
    assert p1["mastery_level"] == 2
    assert p1["consecutive_correct"] == 1
    assert p1["last_interval_days"] == 3
    assert stats["total_problems"] == 1
    assert stats["total_correct"] == 1
    assert stats["total_attempts"] == 1
    assert stats["streak"] == 1
    assert stats["best_streak"] == 1

    # 2. Solve prob_2 on first try -> streak=2, best_streak=2
    r2 = client.post(
        "/api/record-attempt",
        json={
            "problem_id": "prob_2",
            "position": _sample_position("Mistake", "black"),
            "is_correct": True,
            "attempt_number": 1,
        },
    )
    assert r2.status_code == 200
    stats = client.get("/api/stats").json()
    assert stats["streak"] == 2
    assert stats["best_streak"] == 2

    # 3. Fail prob_1 on a subsequent review -> first_try_solved MUST remain True!
    r3 = client.post(
        "/api/record-attempt",
        json={
            "problem_id": "prob_1",
            "position": _sample_position("Blunder", "white"),
            "is_correct": False,
            "attempt_number": 2,
        },
    )
    assert r3.status_code == 200

    stats = client.get("/api/stats").json()
    p1 = stats["problem_stats"]["prob_1"]
    assert p1["attempts"] == 2
    assert p1["solved"] is True
    assert p1["first_try_solved"] is True
    assert p1["mastery_level"] == 1
    assert p1["consecutive_correct"] == 0
    assert stats["streak"] == 0
    assert stats["best_streak"] == 2

    # 4. Fail prob_3 first, then solve it -> mastery +1 (not +2), first_try_solved=False
    client.post(
        "/api/record-attempt",
        json={
            "problem_id": "prob_3",
            "position": _sample_position("Blunder", "black"),
            "is_correct": False,
            "attempt_number": 1,
        },
    )
    client.post(
        "/api/record-attempt",
        json={
            "problem_id": "prob_3",
            "position": _sample_position("Blunder", "black"),
            "is_correct": True,
            "attempt_number": 2,
        },
    )

    stats = client.get("/api/stats").json()
    p3 = stats["problem_stats"]["prob_3"]
    assert p3["attempts"] == 2
    assert p3["solved"] is True
    assert p3["first_try_solved"] is False
    assert p3["mastery_level"] == 1
    assert p3["consecutive_correct"] == 1
    assert stats["streak"] == 1
    assert stats["best_streak"] == 2
    assert stats["total_problems"] == 3
    assert stats["total_correct"] == 3
    assert stats["total_attempts"] == 5

    # Verify category_stats updates
    cat = stats["category_stats"]
    assert cat["error_type"]["blunder"] == {"total": 2, "correct": 2, "attempts": 4}
    assert cat["error_type"]["mistake"] == {"total": 1, "correct": 1, "attempts": 1}
    assert cat["player_color"]["white"] == {"total": 1, "correct": 1, "attempts": 2}
    assert cat["player_color"]["black"] == {"total": 2, "correct": 2, "attempts": 3}

    # Verify daily_stats updates
    today_iso = datetime.now(UTC).date().isoformat()
    assert today_iso in stats["daily_stats"]
    assert stats["daily_stats"][today_iso] == {
        "problems": 3,
        "correct": 3,
        "attempts": 5,
    }


def test_record_attempt_unknown_user_returns_404(isolated_env):
    client = isolated_env["client"]

    resp = client.post(
        "/api/record-attempt?user_id=nonexistent_user",
        json={
            "problem_id": "prob_missing_user",
            "position": _sample_position("Blunder", "white"),
            "is_correct": True,
            "attempt_number": 1,
        },
    )
    assert resp.status_code == 404
    assert resp.json()["detail"] == "User stats not found"


def test_spaced_repetition_queue_ranking_counts_and_limit(isolated_env):
    client = isolated_env["client"]
    db_path = isolated_env["db_path"]

    today = datetime.now(UTC).date()
    overdue_far = (today - timedelta(days=20)).isoformat()
    overdue_near = (today - timedelta(days=2)).isoformat()
    due_today = today.isoformat()
    future_mastered = (today + timedelta(days=60)).isoformat()

    conn = sqlite3.connect(str(db_path))
    cursor = conn.cursor()
    rows = [
        ("default_user", "p_overdue_far", 2, 1, 0, 2, 1, overdue_far, 3),
        ("default_user", "p_overdue_near", 2, 1, 0, 2, 1, overdue_near, 3),
        ("default_user", "p_due_today", 2, 1, 0, 2, 1, due_today, 3),
        ("default_user", "p_new_zero", 1, 0, 0, 0, 0, due_today, 0),
        ("default_user", "p_mastered_future", 6, 1, 1, 6, 6, future_mastered, 90),
    ]
    cursor.executemany(
        """
        INSERT INTO problem_stats
            (user_id, problem_id, attempts, solved, first_try_solved,
             mastery_level, consecutive_correct, next_review_date, last_interval_days)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        rows,
    )
    conn.commit()
    conn.close()

    resp = client.get("/api/spaced-repetition/queue")
    assert resp.status_code == 200
    body = resp.json()

    assert body["total_problems"] == 5
    assert body["due_count"] == 4
    assert body["mastered_count"] == 1
    assert body["new_problems"] == 1

    due_ids = [p["problem_id"] for p in body["due_problems"]]
    assert "p_mastered_future" not in due_ids
    assert len(due_ids) == 4

    # 20-day overdue problem (+300 priority) must rank ahead of 2-day overdue (+30) and due-today (+0)
    assert due_ids.index("p_overdue_far") < due_ids.index("p_overdue_near")
    assert due_ids.index("p_overdue_near") < due_ids.index("p_due_today")

    # Verify max_problems caps returned list while preserving total due_count
    limited = client.get("/api/spaced-repetition/queue?max_problems=2").json()
    assert len(limited["due_problems"]) == 2
    assert limited["due_count"] == 4
    assert limited["total_problems"] == 5
    assert limited["mastered_count"] == 1


def test_sessions_create_and_list_snake_case(isolated_env):
    client = isolated_env["client"]

    s1 = {
        "session_id": "sess_001",
        "start_time": "2026-01-01T10:00:00Z",
        "end_time": "2026-01-01T10:15:00Z",
        "total_attempts": 5,
        "correct_answers": 4,
        "completed_problems": 3,
        "problems": [{"problem_id": "prob_1", "solved": True}],
    }
    s2 = {
        "session_id": "sess_002",
        "start_time": "2026-01-02T12:00:00Z",
        "end_time": "2026-01-02T12:20:00Z",
        "total_attempts": 8,
        "correct_answers": 6,
        "completed_problems": 5,
        "problems": [{"problem_id": "prob_2", "solved": False}],
    }

    assert client.post("/api/sessions", json=s1).status_code == 200
    assert client.post("/api/sessions", json=s2).status_code == 200

    resp = client.get("/api/sessions")
    assert resp.status_code == 200
    sessions = resp.json()
    assert len(sessions) == 2

    # Ordered by start_time DESC
    assert sessions[0]["session_id"] == "sess_002"
    assert sessions[1]["session_id"] == "sess_001"

    expected_keys = {
        "session_id",
        "start_time",
        "end_time",
        "total_attempts",
        "correct_answers",
        "completed_problems",
        "problems",
    }
    for sess in sessions:
        assert set(sess.keys()) == expected_keys
    assert sessions[0]["total_attempts"] == 8
    assert sessions[0]["correct_answers"] == 6
    assert sessions[0]["completed_problems"] == 5
    assert sessions[0]["problems"] == [{"problem_id": "prob_2", "solved": False}]


def test_sessions_upsert_does_not_duplicate_rows(isolated_env):
    client = isolated_env["client"]
    db_path = isolated_env["db_path"]

    initial = {
        "session_id": "sess_upsert_1",
        "start_time": "2026-03-01T10:00:00Z",
        "end_time": None,
        "total_attempts": 2,
        "correct_answers": 1,
        "completed_problems": 1,
        "problems": [{"problem_id": "p1"}],
    }
    updated = {
        "session_id": "sess_upsert_1",
        "start_time": "2026-03-01T10:00:00Z",
        "end_time": "2026-03-01T10:30:00Z",
        "total_attempts": 6,
        "correct_answers": 5,
        "completed_problems": 4,
        "problems": [{"problem_id": "p1"}, {"problem_id": "p2"}],
    }

    assert client.post("/api/sessions", json=initial).status_code == 200
    assert client.post("/api/sessions", json=updated).status_code == 200

    sessions = client.get("/api/sessions").json()
    assert len(sessions) == 1
    assert sessions[0]["end_time"] == "2026-03-01T10:30:00Z"
    assert sessions[0]["total_attempts"] == 6
    assert sessions[0]["correct_answers"] == 5
    assert sessions[0]["completed_problems"] == 4
    assert len(sessions[0]["problems"]) == 2

    conn = sqlite3.connect(str(db_path))
    count = conn.execute(
        "SELECT COUNT(*) FROM training_sessions WHERE session_id = ?",
        ("sess_upsert_1",),
    ).fetchone()[0]
    conn.close()
    assert count == 1


def test_export_reset_import_round_trip(isolated_env):
    client = isolated_env["client"]

    # Populate stats and a session
    client.post(
        "/api/record-attempt",
        json={
            "problem_id": "rt_prob_1",
            "position": _sample_position("Blunder", "white"),
            "is_correct": True,
            "attempt_number": 1,
        },
    )
    client.post(
        "/api/record-attempt",
        json={
            "problem_id": "rt_prob_2",
            "position": _sample_position("Mistake", "black"),
            "is_correct": False,
            "attempt_number": 1,
        },
    )
    client.post(
        "/api/sessions",
        json={
            "session_id": "rt_sess_1",
            "start_time": "2026-02-01T09:00:00Z",
            "end_time": "2026-02-01T09:30:00Z",
            "total_attempts": 2,
            "correct_answers": 1,
            "completed_problems": 1,
            "problems": [{"problem_id": "rt_prob_1"}],
        },
    )

    stats_before = client.get("/api/stats").json()
    sessions_before = client.get("/api/sessions").json()

    export_resp = client.get("/api/export")
    assert export_resp.status_code == 200
    exported = export_resp.json()
    assert "stats" in exported and "sessions" in exported

    # Reset everything
    reset_resp = client.delete("/api/stats/reset")
    assert reset_resp.status_code == 200

    stats_after_reset = client.get("/api/stats").json()
    assert stats_after_reset["total_problems"] == 0
    assert stats_after_reset["total_attempts"] == 0
    assert stats_after_reset["problem_stats"] == {}
    assert stats_after_reset["category_stats"] == {}
    assert stats_after_reset["daily_stats"] == {}
    assert client.get("/api/sessions").json() == []

    # Import back
    import_resp = client.post("/api/import", json=exported)
    assert import_resp.status_code == 200
    import_result = import_resp.json()
    assert import_result["imported_problems"] == 2
    assert import_result["imported_sessions"] == 1

    # Verify full restoration
    stats_restored = client.get("/api/stats").json()
    sessions_restored = client.get("/api/sessions").json()

    for key in (
        "total_problems",
        "total_correct",
        "total_attempts",
        "success_rate",
        "streak",
        "best_streak",
        "problem_stats",
        "category_stats",
        "daily_stats",
    ):
        assert stats_restored[key] == stats_before[key]
    assert sessions_restored == sessions_before


def test_datasets_listing_fetching_and_security(isolated_env):
    client = isolated_env["client"]
    analysis_dir = isolated_env["analysis_dir"]

    v2_data = [
        {
            "fen_before": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            "error_type": "Blunder",
        },
        {
            "fen_before": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            "fen": "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
            "error_type": "Mistake",
        },
    ]
    legacy_data = [
        {
            "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            "error_type": "Blunder",
        }
    ]

    (analysis_dir / "alice_blitz_analysis.json").write_text(json.dumps(v2_data), encoding="utf-8")
    (analysis_dir / "bob_rapid_analysis.json").write_text(json.dumps(legacy_data), encoding="utf-8")
    # Non-matching filename and corrupted JSON should be ignored by listing
    (analysis_dir / "notes.json").write_text(json.dumps(legacy_data), encoding="utf-8")
    (analysis_dir / "broken_blitz_analysis.json").write_text("{not valid json", encoding="utf-8")

    list_resp = client.get("/api/datasets")
    assert list_resp.status_code == 200
    datasets = list_resp.json()["datasets"]
    assert len(datasets) == 2

    by_id = {d["id"]: d for d in datasets}
    assert set(by_id.keys()) == {"alice_blitz_analysis", "bob_rapid_analysis"}

    alice = by_id["alice_blitz_analysis"]
    assert alice["filename"] == "alice_blitz_analysis.json"
    assert alice["position_count"] == 2
    assert alice["blunders"] == 1
    assert alice["mistakes"] == 1
    assert alice["has_v2_fields"] is True
    assert "modified_at" in alice

    bob = by_id["bob_rapid_analysis"]
    assert bob["filename"] == "bob_rapid_analysis.json"
    assert bob["position_count"] == 1
    assert bob["blunders"] == 1
    assert bob["mistakes"] == 0
    assert bob["has_v2_fields"] is False

    # Fetch valid dataset
    get_resp = client.get("/api/datasets/alice_blitz_analysis")
    assert get_resp.status_code == 200
    assert get_resp.json() == v2_data

    # Unknown dataset ID -> 404
    missing_resp = client.get("/api/datasets/does_not_exist_analysis")
    assert missing_resp.status_code == 404

    # Path traversal and invalid IDs -> 400 or 404
    for bad_id in ("../secret", "..%2Fsecret", "foo/bar", "foo%2Fbar", "bad.id"):
        resp = client.get(f"/api/datasets/{bad_id}")
        assert resp.status_code in (400, 404), f"Unexpected status {resp.status_code} for {bad_id}"


def test_datasets_metadata_cache_avoids_reparsing(isolated_env, monkeypatch):
    client = isolated_env["client"]
    analysis_dir = isolated_env["analysis_dir"]

    data = [{"fen_before": "start", "error_type": "Blunder"}]
    dataset_file = analysis_dir / "cached_blitz_analysis.json"
    dataset_file.write_text(json.dumps(data), encoding="utf-8")

    parse_calls = 0
    real_json_load = json.load

    def counting_json_load(*args, **kwargs):
        nonlocal parse_calls
        parse_calls += 1
        return real_json_load(*args, **kwargs)

    monkeypatch.setattr(backend_app.json, "load", counting_json_load)

    first = client.get("/api/datasets")
    second = client.get("/api/datasets")

    assert first.status_code == 200
    assert second.status_code == 200
    assert first.json() == second.json()
    assert parse_calls == 1

    # Modifying the file invalidates the (path, mtime_ns, size) cache key
    updated_data = [*data, {"fen_before": "next", "error_type": "Mistake"}]
    dataset_file.write_text(json.dumps(updated_data), encoding="utf-8")

    third = client.get("/api/datasets")
    assert third.status_code == 200
    assert third.json()["datasets"][0]["position_count"] == 2
    assert parse_calls == 2


def test_database_content_returns_all_five_tables(isolated_env):
    client = isolated_env["client"]

    client.post(
        "/api/record-attempt",
        json={
            "problem_id": "db_prob_1",
            "position": _sample_position("Blunder", "white"),
            "is_correct": True,
            "attempt_number": 1,
        },
    )
    client.post(
        "/api/sessions",
        json={
            "session_id": "db_sess_1",
            "start_time": "2026-04-01T08:00:00Z",
            "end_time": "2026-04-01T08:10:00Z",
            "total_attempts": 1,
            "correct_answers": 1,
            "completed_problems": 1,
            "problems": [{"problem_id": "db_prob_1"}],
        },
    )

    resp = client.get("/api/database/content")
    assert resp.status_code == 200
    body = resp.json()

    expected_tables = {
        "training_stats",
        "problem_stats",
        "category_stats",
        "daily_stats",
        "training_sessions",
    }
    assert set(body.keys()) == expected_tables
    for table in expected_tables:
        assert isinstance(body[table], list)
        assert len(body[table]) >= 1
        assert all(isinstance(row, dict) for row in body[table])
    assert body["problem_stats"][0]["problem_id"] == "db_prob_1"
    assert body["training_sessions"][0]["session_id"] == "db_sess_1"
