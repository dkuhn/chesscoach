import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess, type Square } from "chess.js";
import api, { getDefaultStats, getProblemId } from "../api";
import type { BoardArrow, ChessPosition, TrainingStats } from "../types";
import ChessgroundBoard from "./ChessgroundBoard";

export interface PuzzleTrainerProps {
  positions: ChessPosition[];
  initialIndex?: number;
  solved: boolean[];
  setSolved: React.Dispatch<React.SetStateAction<boolean[]>>;
  onIncorrectAttempt?: () => void;
  showSolutionOverride?: boolean;
  recordAttempts?: boolean;
  hideNavigation?: boolean;
}

interface PendingPromotion {
  from: string;
  to: string;
  color: "w" | "b";
}

function getPositionBeforeMove(pos: ChessPosition | undefined): string {
  if (!pos) return "start";
  if (pos.fen_before) return pos.fen_before;
  if (!pos.fen || !pos.player_move || pos.player_move.length < 4) {
    return pos.fen || "start";
  }

  try {
    const chess = new Chess(pos.fen);
    const from = pos.player_move.slice(0, 2) as Square;
    const to = pos.player_move.slice(2, 4) as Square;
    const piece = chess.get(to);
    if (!piece) return pos.fen;
    chess.remove(to);
    chess.put(piece, from);
    const parts = chess.fen().split(" ");
    parts[1] = pos.player_color === "black" ? "b" : "w";
    if (pos.player_color === "black") {
      parts[5] = Math.max(1, parseInt(parts[5], 10) - 1).toString();
    }
    return parts.join(" ");
  } catch {
    return pos.fen;
  }
}

function isLegalPromotion(chess: Chess, from: string, to: string): boolean {
  const piece = chess.get(from as Square);
  if (!piece || piece.type !== "p") return false;
  const promoRank = (piece.color === "w" && to[1] === "8") || (piece.color === "b" && to[1] === "1");
  if (!promoRank) return false;
  return chess
    .moves({ square: from as Square, verbose: true })
    .some((m) => m.to === to && (m.flags.includes("p") || Boolean(m.promotion)));
}

const PIECE_NAMES: Record<string, string> = {
  p: "pawn",
  r: "rook",
  n: "knight",
  b: "bishop",
  q: "queen",
  k: "king",
};

export default function PuzzleTrainer({
  positions,
  initialIndex = 0,
  solved,
  setSolved,
  onIncorrectAttempt,
  showSolutionOverride = false,
  recordAttempts = true,
  hideNavigation = false,
}: PuzzleTrainerProps) {
  const [current, setCurrent] = useState(initialIndex);
  const [boardFen, setBoardFen] = useState(() => getPositionBeforeMove(positions[initialIndex]));
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "neutral" | "success" | "error" | "info"; text: string }>({
    tone: "neutral",
    text: "",
  });
  const [attempts, setAttempts] = useState(0);
  const [showHint, setShowHint] = useState(false);
  const [showSolution, setShowSolution] = useState(false);
  const [showPlayerMove, setShowPlayerMove] = useState(false);
  const [pendingPromotion, setPendingPromotion] = useState<PendingPromotion | null>(null);
  const [pvStep, setPvStep] = useState(0);
  const [stats, setStats] = useState<TrainingStats>(getDefaultStats);
  const [isBackendAvailable, setIsBackendAvailable] = useState(true);

  const chessRef = useRef<Chess>(new Chess());
  const pos = positions[current];
  const isSolved = Boolean(solved[current]);

  useEffect(() => {
    let active = true;
    (async () => {
      const ok = await api.healthCheck();
      if (!active) return;
      setIsBackendAvailable(ok);
      if (ok) {
        try {
          const data = await api.getStats();
          if (active) setStats(data);
        } catch {
          if (active) setIsBackendAvailable(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setCurrent(initialIndex);
  }, [initialIndex, positions]);

  useEffect(() => {
    const startFen = getPositionBeforeMove(pos);
    chessRef.current = startFen === "start" ? new Chess() : new Chess(startFen);
    setBoardFen(startFen);
    setLastMove(null);
    setFeedback({ tone: "neutral", text: "" });
    setAttempts(0);
    setShowHint(false);
    setShowSolution(false);
    setShowPlayerMove(false);
    setPendingPromotion(null);
    setPvStep(0);
  }, [current, pos, positions]);

  const resetPosition = useCallback(() => {
    if (!pos) return;
    const startFen = getPositionBeforeMove(pos);
    chessRef.current = startFen === "start" ? new Chess() : new Chess(startFen);
    setBoardFen(startFen);
    setLastMove(null);
    setFeedback({ tone: "neutral", text: "" });
    setPendingPromotion(null);
    setPvStep(0);
  }, [pos]);

  const prev = useCallback(() => {
    setCurrent((c) => Math.max(0, c - 1));
  }, []);

  const next = useCallback(() => {
    setCurrent((c) => Math.min(positions.length - 1, c + 1));
  }, [positions.length]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }

      if (e.key === "h" || e.key === "H") {
        setShowHint((v) => !v);
      } else if (e.key === "s" || e.key === "S") {
        setShowSolution((v) => !v);
      } else if (e.key === "r" || e.key === "R") {
        resetPosition();
      } else if (!hideNavigation && e.key === "ArrowLeft") {
        e.preventDefault();
        prev();
      } else if (!hideNavigation && e.key === "ArrowRight") {
        e.preventDefault();
        next();
      } else if (e.key === "Escape") {
        setPendingPromotion(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hideNavigation, next, prev, resetPosition]);

  const stepToPvPly = useCallback(
    (targetPly: number) => {
      if (!pos?.best_line_uci?.length) return;
      const clamped = Math.max(0, Math.min(pos.best_line_uci.length, targetPly));
      const startFen = getPositionBeforeMove(pos);
      const replay = startFen === "start" ? new Chess() : new Chess(startFen);

      let applied = 0;
      let latestMove: [string, string] | null = null;
      for (let i = 0; i < clamped; i++) {
        const uci = pos.best_line_uci[i];
        if (!uci || uci.length < 4) break;
        const from = uci.slice(0, 2);
        const to = uci.slice(2, 4);
        const promotion = uci.length >= 5 ? uci.slice(4, 5) : undefined;
        try {
          const played = replay.move(promotion ? { from, to, promotion } : { from, to });
          if (!played) break;
          applied += 1;
          latestMove = [from, to];
        } catch {
          break;
        }
      }

      setBoardFen(replay.fen());
      setLastMove(latestMove);
      setPvStep(applied);
      setPendingPromotion(null);
    },
    [pos]
  );

  const executeMove = useCallback(
    (from: string, to: string, promotionPiece?: string) => {
      if (!pos) return;
      const expectedFen = getPositionBeforeMove(pos);
      if (chessRef.current.fen() !== expectedFen) {
        chessRef.current = expectedFen === "start" ? new Chess() : new Chess(expectedFen);
      }

      const chess = chessRef.current;
      const needsPromo = isLegalPromotion(chess, from, to);

      let played;
      try {
        played = chess.move(
          needsPromo ? { from, to, promotion: promotionPiece || "q" } : { from, to }
        );
      } catch {
        played = null;
      }

      if (!played) {
        setBoardFen(expectedFen);
        setFeedback({ tone: "error", text: "Invalid move. Please try again." });
        return;
      }

      setBoardFen(chess.fen());
      setLastMove([from, to]);

      const nextAttempts = attempts + 1;
      setAttempts(nextAttempts);

      const userUci = needsPromo
        ? `${from}${to}${played.promotion || promotionPiece || "q"}`
        : `${from}${to}`;
      const acceptable = pos.acceptable_moves ?? [];
      const isBest = userUci === pos.best_move;
      const isCorrect = isBest || acceptable.includes(userUci);
      const problemId = getProblemId(pos);

      if (isCorrect) {
        setFeedback({
          tone: "success",
          text: isBest
            ? "Excellent! You found the best move!"
            : `Great move! Equally strong alternative (engine #1: ${pos.best_move_san || pos.best_move}).`,
        });
        setSolved((prevSolved) => {
          const copy = [...prevSolved];
          copy[current] = true;
          return copy;
        });
        setPvStep(pos.best_line_uci?.[0] === userUci ? 1 : 0);

        if (recordAttempts && isBackendAvailable) {
          api
            .recordAttempt(problemId, pos, true, nextAttempts)
            .then(setStats)
            .catch(() => setIsBackendAvailable(false));
        }
      } else {
        const evalLoss = Math.abs((pos.eval_before_move_cp ?? 0) - (pos.eval_after_move_cp ?? 0));
        if (onIncorrectAttempt) {
          setFeedback({
            tone: "error",
            text: "Not the best move. Try again — the solution auto-reveals after 3 failed attempts.",
          });
          onIncorrectAttempt();
        } else {
          const bestLabel = pos.best_move_san
            ? `${pos.best_move_san} (${pos.best_move})`
            : pos.best_move;
          setFeedback({
            tone: "error",
            text: `Not the best move. Best was ${bestLabel} (saves ${evalLoss} cp).`,
          });
        }

        if (recordAttempts && isBackendAvailable) {
          api
            .recordAttempt(problemId, pos, false, nextAttempts)
            .then(setStats)
            .catch(() => setIsBackendAvailable(false));
        }
      }
    },
    [attempts, current, isBackendAvailable, onIncorrectAttempt, pos, recordAttempts, setSolved]
  );

  const handleBoardMove = useCallback(
    (from: string, to: string) => {
      if (!pos || isSolved || pendingPromotion) return;
      const expectedFen = getPositionBeforeMove(pos);
      if (chessRef.current.fen() !== expectedFen) {
        chessRef.current = expectedFen === "start" ? new Chess() : new Chess(expectedFen);
      }

      if (isLegalPromotion(chessRef.current, from, to)) {
        const piece = chessRef.current.get(from as Square);
        setPendingPromotion({ from, to, color: piece?.color === "b" ? "b" : "w" });
        return;
      }

      executeMove(from, to);
    },
    [executeMove, isSolved, pendingPromotion, pos]
  );

  // Plays the best move on the board as a study preview ONLY — never marks solved or records is_correct: true
  const handlePlayBestMove = useCallback(() => {
    if (!pos?.best_move || pos.best_move.length < 4) return;
    setPendingPromotion(null);
    const startFen = getPositionBeforeMove(pos);
    const replay = startFen === "start" ? new Chess() : new Chess(startFen);
    const from = pos.best_move.slice(0, 2);
    const to = pos.best_move.slice(2, 4);
    const promotion = pos.best_move.length >= 5 ? pos.best_move.slice(4, 5) : undefined;

    try {
      const move = replay.move(promotion ? { from, to, promotion } : { from, to });
      if (!move) {
        setFeedback({ tone: "error", text: "Could not play the best move on this board." });
        return;
      }
      chessRef.current = replay;
      setBoardFen(replay.fen());
      setLastMove([from, to]);
      setShowSolution(true);
      setPvStep(pos.best_line_uci?.[0] === pos.best_move ? 1 : 0);
      setFeedback({
        tone: "info",
        text: "Best move previewed (not counted as solved). Click Reset Position to try it yourself.",
      });
    } catch {
      setFeedback({ tone: "error", text: "Could not play the best move on this board." });
    }
  }, [pos]);

  const arrows = useMemo<BoardArrow[]>(() => {
    if (!pos) return [];
    const list: BoardArrow[] = [];
    if (showPlayerMove && pos.player_move?.length >= 4) {
      list.push({
        from: pos.player_move.slice(0, 2),
        to: pos.player_move.slice(2, 4),
        brush: "red",
      });
    }
    if ((showSolution || showSolutionOverride) && pos.best_move?.length >= 4) {
      list.push({
        from: pos.best_move.slice(0, 2),
        to: pos.best_move.slice(2, 4),
        brush: "green",
      });
    }
    return list;
  }, [pos, showPlayerMove, showSolution, showSolutionOverride]);

  const hintText = useMemo(() => {
    if (!pos?.best_move || pos.best_move.length < 4) {
      return "Look for the strongest tactical or positional move.";
    }
    const from = pos.best_move.slice(0, 2) as Square;
    const startFen = getPositionBeforeMove(pos);
    try {
      const startChess = startFen === "start" ? new Chess() : new Chess(startFen);
      const piece = startChess.get(from);
      const pieceName = piece ? PIECE_NAMES[piece.type] || "piece" : "piece";
      return `Try moving your ${pieceName} from ${from}.`;
    } catch {
      return `Look at the piece on ${from}.`;
    }
  }, [pos]);

  if (!pos) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">No training positions available</h2>
        <p className="mt-1 text-sm text-slate-600">Select a dataset or training mode to begin.</p>
      </div>
    );
  }

  const pvUci = pos.best_line_uci ?? [];
  const pvSan = pos.best_line_san ?? [];
  const canShowPvStepper = pvUci.length > 0 && (isSolved || showSolution || showSolutionOverride);
  const hasGameUrl = typeof pos.game_url === "string" && pos.game_url.startsWith("http");
  const evalLoss = Math.abs((pos.eval_before_move_cp ?? 0) - (pos.eval_after_move_cp ?? 0));

  const promotionOptions = [
    { key: "q", label: "Queen", symbol: pendingPromotion?.color === "b" ? "♛" : "♕" },
    { key: "r", label: "Rook", symbol: pendingPromotion?.color === "b" ? "♜" : "♖" },
    { key: "b", label: "Bishop", symbol: pendingPromotion?.color === "b" ? "♝" : "♗" },
    { key: "n", label: "Knight", symbol: pendingPromotion?.color === "b" ? "♞" : "♘" },
  ];

  const feedbackClass =
    feedback.tone === "success"
      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
      : feedback.tone === "error"
      ? "bg-rose-50 text-rose-800 border-rose-200"
      : feedback.tone === "info"
      ? "bg-sky-50 text-sky-800 border-sky-200"
      : "border-transparent text-slate-600";

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {/* Header & Position Metadata */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-900">
            Problem {current + 1} / {positions.length}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">
              Move {pos.move_number}
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 capitalize text-slate-700">
              {pos.player_color}
            </span>
            <span
              className={`rounded-full px-2.5 py-1 ${
                pos.error_type === "Blunder"
                  ? "bg-rose-100 text-rose-800"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {pos.error_type}
            </span>
            {hasGameUrl && (
              <a
                href={pos.game_url}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full bg-blue-50 px-2.5 py-1 text-blue-700 hover:bg-blue-100"
              >
                🔗 View Game
              </a>
            )}
          </div>
        </div>

        {(pos.opponent_name || pos.opening) && (
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
            {pos.opponent_name && (
              <span>
                <strong className="text-slate-800">Opponent:</strong> {pos.opponent_name}
              </span>
            )}
            {pos.opening && (
              <span>
                <strong className="text-slate-800">Opening:</strong> {pos.opening}
              </span>
            )}
          </div>
        )}

        <p className="mt-2 text-sm text-slate-600">
          Find the best move in this position.
          {showPlayerMove && (
            <span className="ml-2 font-semibold text-rose-700">
              Your move:{" "}
              <code className="rounded bg-rose-50 px-1.5 py-0.5">
                {pos.player_move_san ? `${pos.player_move_san} (${pos.player_move})` : pos.player_move}
              </code>
            </span>
          )}
        </p>
      </div>

      {/* Board */}
      <ChessgroundBoard
        fen={boardFen}
        orientation={pos.player_color}
        lastMove={lastMove}
        arrows={arrows}
        disabled={isSolved || Boolean(pendingPromotion)}
        onMove={handleBoardMove}
      />

      {/* Promotion Picker */}
      {pendingPromotion && (
        <div className="mx-auto max-w-[520px] rounded-xl border border-amber-300 bg-amber-50 p-3 text-center">
          <div className="mb-2 text-sm font-semibold text-amber-950">
            Promote pawn ({pendingPromotion.from} → {pendingPromotion.to}):
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {promotionOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  const { from, to } = pendingPromotion;
                  setPendingPromotion(null);
                  executeMove(from, to, opt.key);
                }}
                className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-amber-100 cursor-pointer"
              >
                {opt.symbol} {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPendingPromotion(null)}
              className="rounded-lg bg-slate-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback.text && (
        <div className={`mx-auto max-w-[520px] rounded-lg border px-4 py-2.5 text-center text-sm font-medium ${feedbackClass}`}>
          {feedback.text}
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={() => setShowPlayerMove((v) => !v)}
          className={`rounded-lg px-3.5 py-2 text-sm font-medium text-white transition cursor-pointer ${
            showPlayerMove ? "bg-rose-600 hover:bg-rose-700" : "bg-blue-600 hover:bg-blue-700"
          }`}
        >
          {showPlayerMove ? "Hide" : "Show"} Your Move
        </button>
        <button
          type="button"
          onClick={() => setShowHint((v) => !v)}
          className="rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700 transition cursor-pointer"
        >
          💡 {showHint ? "Hide" : "Show"} Hint
        </button>
        <button
          type="button"
          onClick={() => setShowSolution((v) => !v)}
          className="rounded-lg bg-amber-400 px-3.5 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-500 transition cursor-pointer"
        >
          🔍 {showSolution ? "Hide" : "Show"} Solution
        </button>
        <button
          type="button"
          onClick={handlePlayBestMove}
          className="rounded-lg bg-cyan-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-cyan-800 transition cursor-pointer"
        >
          🎓 Play Best Move
        </button>
        <button
          type="button"
          onClick={resetPosition}
          className="rounded-lg bg-slate-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-700 transition cursor-pointer"
        >
          🔄 Reset Position
        </button>
      </div>

      {/* Hint Box */}
      {showHint && (
        <div className="mx-auto max-w-[520px] rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-center text-sm text-emerald-900">
          <strong>Hint:</strong> {hintText}
        </div>
      )}

      {/* Solution & PV Continuation Stepper */}
      {(showSolution || showSolutionOverride || canShowPvStepper) && (
        <div
          className={`mx-auto max-w-[520px] rounded-xl border p-3.5 text-center text-sm ${
            showSolutionOverride
              ? "border-rose-300 bg-rose-50 text-rose-900"
              : showSolution
              ? "border-amber-300 bg-amber-50 text-amber-950"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          {(showSolution || showSolutionOverride) && (
            <div>
              <strong>{showSolutionOverride ? "Auto-Revealed Solution:" : "Best Move:"}</strong>{" "}
              <code className="rounded bg-white/80 px-1.5 py-0.5 font-semibold">
                {pos.best_move_san ? `${pos.best_move_san} (${pos.best_move})` : pos.best_move}
              </code>
              <div className="mt-1 text-xs opacity-80">
                {showSolutionOverride
                  ? "Revealed after 3 failed attempts — study this line carefully."
                  : `Saves ${evalLoss} centipawns`}
              </div>
            </div>
          )}

          {canShowPvStepper && (
            <div className="mt-3 border-t border-black/10 pt-3">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide opacity-80">
                Continuation ({pvStep} / {pvUci.length})
              </div>
              <div className="mb-2.5 flex justify-center gap-1.5">
                {[
                  { label: "⏮", title: "Start", target: 0, disabled: pvStep === 0 },
                  { label: "◀", title: "Previous", target: pvStep - 1, disabled: pvStep === 0 },
                  { label: "▶", title: "Next", target: pvStep + 1, disabled: pvStep >= pvUci.length },
                  { label: "⏭", title: "End", target: pvUci.length, disabled: pvStep >= pvUci.length },
                ].map((btn) => (
                  <button
                    key={btn.title}
                    type="button"
                    title={btn.title}
                    disabled={btn.disabled}
                    onClick={() => stepToPvPly(btn.target)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap justify-center gap-1.5">
                {pvUci.map((uci, idx) => {
                  const active = pvStep === idx + 1;
                  return (
                    <button
                      key={`${uci}-${idx}`}
                      type="button"
                      onClick={() => stepToPvPly(idx + 1)}
                      className={`rounded-full px-2.5 py-0.5 font-mono text-xs transition cursor-pointer ${
                        active
                          ? "bg-blue-600 font-bold text-white"
                          : "border border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                      }`}
                    >
                      {idx + 1}. {pvSan[idx] || uci}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Navigation */}
      {!hideNavigation && (
        <div className="flex justify-center gap-3">
          <button
            type="button"
            onClick={prev}
            disabled={current === 0}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            ← Previous
          </button>
          <button
            type="button"
            onClick={next}
            disabled={current >= positions.length - 1}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Next →
          </button>
        </div>
      )}

      {/* Shortcuts & Footer Stats */}
      <div className="space-y-2 text-center text-xs text-slate-500">
        <div>
          Shortcuts: <kbd className="rounded bg-slate-200 px-1">H</kbd> Hint •{" "}
          <kbd className="rounded bg-slate-200 px-1">S</kbd> Solution •{" "}
          <kbd className="rounded bg-slate-200 px-1">R</kbd> Reset
          {!hideNavigation && (
            <>
              {" "}• <kbd className="rounded bg-slate-200 px-1">←/→</kbd> Prev/Next
            </>
          )}
        </div>
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-slate-600">
          <span>
            <strong>Solved:</strong> {solved.filter(Boolean).length}/{positions.length}
          </span>
          <span>
            <strong>Attempts:</strong> {attempts}
          </span>
          <span>
            <strong>Eval:</strong>{" "}
            {pos.eval_before_move_cp > 0 ? `+${pos.eval_before_move_cp}` : pos.eval_before_move_cp} →{" "}
            {pos.eval_after_move_cp > 0 ? `+${pos.eval_after_move_cp}` : pos.eval_after_move_cp} cp
          </span>
          <span>
            <strong>Overall:</strong> {stats.success_rate.toFixed(1)}% • Streak {stats.streak} (Best{" "}
            {stats.best_streak})
          </span>
          <span className={isBackendAvailable ? "text-emerald-700" : "text-rose-700"}>
            {isBackendAvailable ? "🟢 Backend Connected" : "🔴 Offline"}
          </span>
        </div>
      </div>
    </div>
  );
}
