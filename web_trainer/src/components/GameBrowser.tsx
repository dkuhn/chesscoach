import { useMemo, useState } from "react";
import type { ChessPosition } from "../types";

interface GameBrowserProps {
  positions: ChessPosition[];
  onSelectPosition: (originalIndex: number) => void;
}

type SortBy = "evaluation_loss" | "move_number" | "error_type";

interface IndexedPosition extends ChessPosition {
  originalIndex: number;
  evalLoss: number;
}

export default function GameBrowser({ positions, onSelectPosition }: GameBrowserProps) {
  const [errorType, setErrorType] = useState("all");
  const [playerColor, setPlayerColor] = useState("all");
  const [sortBy, setSortBy] = useState<SortBy>("evaluation_loss");
  const [viewMode, setViewMode] = useState<"positions" | "games">("positions");

  const indexed = useMemo<IndexedPosition[]>(
    () =>
      positions.map((pos, originalIndex) => ({
        ...pos,
        originalIndex,
        evalLoss: Math.abs((pos.eval_before_move_cp ?? 0) - (pos.eval_after_move_cp ?? 0)),
      })),
    [positions]
  );

  const filteredPositions = useMemo(() => {
    return indexed
      .filter((pos) => {
        if (errorType !== "all" && pos.error_type !== errorType) return false;
        if (playerColor !== "all" && pos.player_color !== playerColor) return false;
        return true;
      })
      .sort((a, b) => {
        switch (sortBy) {
          case "evaluation_loss":
            // Descending: worst blunders first
            return b.evalLoss - a.evalLoss;
          case "move_number":
            return a.move_number - b.move_number;
          case "error_type":
            return a.error_type.localeCompare(b.error_type);
        }
      });
  }, [indexed, errorType, playerColor, sortBy]);

  const gameGroups = useMemo(() => {
    const groups = new Map<string, IndexedPosition[]>();
    for (const pos of filteredPositions) {
      const gameId = pos.game_url || `game-${Math.floor(pos.originalIndex / 20) + 1}`;
      const list = groups.get(gameId);
      if (list) list.push(pos);
      else groups.set(gameId, [pos]);
    }
    return Array.from(groups.entries());
  }, [filteredPositions]);

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-2xl font-bold text-slate-900">🏆 Game Analysis Browser</h2>
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 shadow-xs">
          <button
            type="button"
            onClick={() => setViewMode("positions")}
            className={`rounded-md px-3.5 py-1.5 text-sm font-semibold transition cursor-pointer ${
              viewMode === "positions"
                ? "bg-blue-600 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            📍 All Positions ({filteredPositions.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode("games")}
            className={`rounded-md px-3.5 py-1.5 text-sm font-semibold transition cursor-pointer ${
              viewMode === "games"
                ? "bg-blue-600 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            🎲 By Games ({gameGroups.length})
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
          Error Type
          <select
            value={errorType}
            onChange={(e) => setErrorType(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal text-slate-800"
          >
            <option value="all">All Types</option>
            <option value="Blunder">Blunders Only</option>
            <option value="Mistake">Mistakes Only</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
          Player Color
          <select
            value={playerColor}
            onChange={(e) => setPlayerColor(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal text-slate-800"
          >
            <option value="all">Both Colors</option>
            <option value="white">White Only</option>
            <option value="black">Black Only</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
          Sort By
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortBy)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal text-slate-800"
          >
            <option value="evaluation_loss">Evaluation Loss (Worst First)</option>
            <option value="move_number">Move Number</option>
            <option value="error_type">Error Type</option>
          </select>
        </label>
      </div>

      {/* Positions View */}
      {viewMode === "positions" && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="max-h-[540px] divide-y divide-slate-100 overflow-y-auto">
            {filteredPositions.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No positions match the current filters.
              </div>
            ) : (
              filteredPositions.map((pos) => (
                <button
                  key={pos.originalIndex}
                  type="button"
                  onClick={() => onSelectPosition(pos.originalIndex)}
                  className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition hover:bg-slate-50 cursor-pointer"
                >
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      Move {pos.move_number}{" "}
                      <span className="capitalize text-slate-500">({pos.player_color})</span>
                      {pos.opponent_name && (
                        <span className="ml-2 text-xs font-normal text-slate-500">
                          vs {pos.opponent_name}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-600">
                      Played:{" "}
                      <code className="rounded bg-slate-100 px-1">
                        {pos.player_move_san || pos.player_move}
                      </code>{" "}
                      → Best:{" "}
                      <code className="rounded bg-emerald-50 px-1 text-emerald-800">
                        {pos.best_move_san || pos.best_move}
                      </code>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div
                      className={`text-xs font-bold ${
                        pos.error_type === "Blunder" ? "text-rose-600" : "text-amber-700"
                      }`}
                    >
                      {pos.error_type}
                    </div>
                    <div className="text-xs font-mono text-slate-600">-{pos.evalLoss} cp</div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Games View */}
      {viewMode === "games" && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="max-h-[540px] divide-y divide-slate-100 overflow-y-auto">
            {gameGroups.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No games match the current filters.
              </div>
            ) : (
              gameGroups.map(([gameId, group]) => {
                const worst = group.reduce((a, b) => (b.evalLoss > a.evalLoss ? b : a), group[0]);
                return (
                  <button
                    key={gameId}
                    type="button"
                    onClick={() => onSelectPosition(worst.originalIndex)}
                    className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition hover:bg-slate-50 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-900">
                        {worst.opponent_name ? `vs ${worst.opponent_name}` : gameId}{" "}
                        <span className="font-normal text-slate-500">
                          • {group.length} error{group.length !== 1 ? "s" : ""}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-600">
                        Worst: Move {worst.move_number} ({worst.player_move_san || worst.player_move} →{" "}
                        {worst.best_move_san || worst.best_move})
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div
                        className={`text-xs font-bold ${
                          worst.error_type === "Blunder" ? "text-rose-600" : "text-amber-700"
                        }`}
                      >
                        {worst.error_type}
                      </div>
                      <div className="text-xs font-mono text-slate-600">-{worst.evalLoss} cp</div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
