#!/usr/bin/env python3
"""
Script to update the chess trainer with different analysis data.
Usage: python update_trainer_data.py [blitz|bullet|rapid|daily] [--username USERNAME]
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

from dotenv import load_dotenv

GAME_TYPES = ("blitz", "bullet", "rapid", "daily")


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Update the web chess trainer with analysis data from game_analysis/."
    )
    parser.add_argument(
        "game_type",
        nargs="?",
        type=str.lower,
        choices=GAME_TYPES,
        help="Optional game type to load (blitz, bullet, rapid, daily). Omit for interactive selection.",
    )
    parser.add_argument(
        "--username",
        "-u",
        default=None,
        help="Chess.com username (overrides CHESSCOM_USERNAME from .env/environment).",
    )
    return parser.parse_args(argv)


def resolve_source_file(game_analysis_dir: Path, game_type: str | None, username: str) -> Path | None:
    if game_type:
        if username:
            candidate = game_analysis_dir / f"{username}_{game_type}_analysis.json"
            if candidate.exists():
                return candidate
            print(f"Note: {candidate.name} not found; searching for *_{game_type}_analysis.json...")

        matches = sorted(game_analysis_dir.glob(f"*_{game_type}_analysis.json"))
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            print(f"Multiple analysis files found for '{game_type}':")
            for file in matches:
                print(f"  {file.name}")
            print("Specify --username <name> or set CHESSCOM_USERNAME in .env, or run without arguments for interactive selection.")
            return None

        print(f"Error: No analysis file found for game type '{game_type}' in {game_analysis_dir}")
        available = sorted(game_analysis_dir.glob("*_analysis.json"))
        if available:
            print("Available files:")
            for file in available:
                print(f"  {file.name}")
        return None

    # Interactive selection when no game_type is passed
    analysis_files = sorted(game_analysis_dir.glob("*_analysis.json"))
    if not analysis_files:
        print("No analysis files found in game_analysis/")
        return None

    print("Available analysis files:")
    for i, file in enumerate(analysis_files):
        print(f"  {i + 1}. {file.name}")

    try:
        choice = int(input("Select file (number): ")) - 1
        if 0 <= choice < len(analysis_files):
            return analysis_files[choice]
        print("Invalid choice")
        return None
    except (ValueError, KeyboardInterrupt):
        print("\nCancelled")
        return None


def print_dataset_summary(data: list[dict]) -> None:
    total_positions = len(data)
    unique_games = len({pos.get("game_url") for pos in data if pos.get("game_url")})
    print(f"📊 Loaded {total_positions} training positions across {unique_games} unique games")

    # Error type breakdown
    error_types: dict[str, int] = {}
    for pos in data:
        error_type = pos.get("error_type", "Unknown")
        error_types[error_type] = error_types.get(error_type, 0) + 1

    print("🎯 Error type breakdown:")
    for error_type, count in sorted(error_types.items()):
        print(f"   {error_type}: {count}")

    # Schema info (v2 format vs legacy)
    has_fen_before = sum(1 for pos in data if pos.get("fen_before"))
    has_acceptable_moves = sum(1 for pos in data if pos.get("acceptable_moves"))
    v2_count = sum(1 for pos in data if pos.get("fen_before") and pos.get("acceptable_moves"))
    legacy_count = total_positions - v2_count

    print("🧩 Schema info:")
    print(f"   fen_before: {has_fen_before}/{total_positions}")
    print(f"   acceptable_moves: {has_acceptable_moves}/{total_positions}")
    print(f"   Format: {v2_count} v2, {legacy_count} legacy")


def main(argv=None):
    # Get the script directory (chess coach root)
    root_dir = Path(__file__).parent

    # Load environment variables from .env
    load_dotenv()
    load_dotenv(root_dir / ".env")

    args = parse_args(argv)
    username = (args.username if args.username is not None else os.getenv("CHESSCOM_USERNAME", "")).strip()

    game_analysis_dir = root_dir / "game_analysis"
    web_trainer_public = root_dir / "web_trainer" / "public"

    # Check if directories exist
    if not game_analysis_dir.exists():
        print(f"Error: {game_analysis_dir} does not exist")
        return 1

    if not web_trainer_public.exists():
        print(f"Error: {web_trainer_public} does not exist")
        return 1

    source_file = resolve_source_file(game_analysis_dir, args.game_type, username)
    if source_file is None:
        return 1

    # Copy the file
    dest_file = web_trainer_public / "analysis_results.json"

    try:
        shutil.copy2(source_file, dest_file)
        print(f"✅ Successfully updated trainer with {source_file.name}")

        with open(dest_file, encoding="utf-8") as f:
            data = json.load(f)

        if isinstance(data, list):
            print_dataset_summary(data)
        else:
            print(f"⚠️  Unexpected JSON root type: {type(data).__name__}")

    except Exception as e:
        print(f"Error copying file: {e}")
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
