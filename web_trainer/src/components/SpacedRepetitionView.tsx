import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import api, { getProblemId } from "../api";
import type { ChessPosition, SpacedRepetitionQueue, TrainingStats } from "../types";
import PuzzleTrainer from "./PuzzleTrainer";

interface SpacedRepetitionViewProps {
  positions: ChessPosition[];
}

type ErrorFilter = "all" | "blunder" | "mistake";

interface SessionStats {
  studied: number;
  correct: number;
  autoRevealed: number;
}

const MAX_NEW_PROBLEMS = 10;
const MAX_REVIEW_PROBLEMS = 50;
const MAX_ATTEMPTS = 3;

function buildQueueFromBackend(
  filtered: ChessPosition[],
  stats: TrainingStats,
  queue: SpacedRepetitionQueue
) {
  const positionMap = new Map<string, ChessPosition>();
  for (const pos of filtered) {
    const pid = getProblemId(pos);
    if (!positionMap.has(pid)) positionMap.set(pid, pos);
  }

  const duePositions: ChessPosition[] = [];
  const seenDue = new Set<string>();
  for (const item of queue.due_problems ?? []) {
    const pos = positionMap.get(item.problem_id);
    if (pos && !seenDue.has(item.problem_id)) {
      duePositions.push(pos);
      seenDue.add(item.problem_id);
    }
  }

  const problemStats = stats.problem_stats ?? {};
  const newPositions: ChessPosition[] = [];
  const seenNew = new Set<string>();
  for (const pos of filtered) {
    const pid = getProblemId(pos);
    if (!problemStats[pid] && !seenDue.has(pid) && !seenNew.has(pid)) {
      newPositions.push(pos);
      seenNew.add(pid);
    }
  }

  return {
    scheduled: [
      ...duePositions.slice(0, MAX_REVIEW_PROBLEMS),
      ...newPositions.slice(0, MAX_NEW_PROBLEMS),
    ],
    counts: {
      due: duePositions.length,
      newCount: newPositions.length,
      total: filtered.length,
    },
  };
}

export default function SpacedRepetitionView({ positions }: SpacedRepetitionViewProps) {
  const [errorFilter, setErrorFilter] = useState<ErrorFilter>("all");
  const [queuePositions, setQueuePositions] = useState<ChessPosition[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [solved, setSolved] = useState<boolean[]>([]);
  const [attempts, setAttempts] = useState<number[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isBackendAvailable, setIsBackendAvailable] = useState(true);
  const [showIntro, setShowIntro] = useState(true);
  const [autoRevealTriggered, setAutoRevealTriggered] = useState(false);
  const [sessionStats, setSessionStats] = useState<SessionStats>({
    studied: 0,
    correct: 0,
    autoRevealed: 0,
  });
  const [sessionComplete, setSessionComplete] = useState<SessionStats | null>(null);
  const [queueInfo, setQueueInfo] = useState({ due: 0, newCount: 0, total: 0 });

  const timersRef = useRef<Set<number>>(new Set());
  const completingIndexRef = useRef<number | null>(null);
  const prevSolvedRef = useRef(false);

  const clearAllTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current.clear();
  }, []);

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  useEffect(() => clearAllTimers, [clearAllTimers]);

  const filteredPositions = useMemo(() => {
    if (errorFilter === "all") return positions;
    return positions.filter((p) => p.error_type?.toLowerCase() === errorFilter);
  }, [positions, errorFilter]);

  const loadQueue = useCallback(async () => {
    clearAllTimers();
    completingIndexRef.current = null;
    prevSolvedRef.current = false;
    setIsLoading(true);
    setSessionComplete(null);
    setCurrentIndex(0);
    setAutoRevealTriggered(false);

    try {
      const ok = await api.healthCheck();
      setIsBackendAvailable(ok);

      if (!ok) {
        const fallback = filteredPositions.slice(0, 20);
        setQueuePositions(fallback);
        setSolved(Array(fallback.length).fill(false));
        setAttempts(Array(fallback.length).fill(0));
        setQueueInfo({ due: 0, newCount: filteredPositions.length, total: filteredPositions.length });
        return;
      }

      const [stats, queue] = await Promise.all([
        api.getStats(),
        api.getSpacedRepetitionQueue(200),
      ]);
      const { scheduled, counts } = buildQueueFromBackend(filteredPositions, stats, queue);
      setQueuePositions(scheduled);
      setSolved(Array(scheduled.length).fill(false));
      setAttempts(Array(scheduled.length).fill(0));
      setQueueInfo(counts);
    } catch {
      const fallback = filteredPositions.slice(0, 20);
      setQueuePositions(fallback);
      setSolved(Array(fallback.length).fill(false));
      setAttempts(Array(fallback.length).fill(0));
      setQueueInfo({ due: 0, newCount: filteredPositions.length, total: filteredPositions.length });
      setIsBackendAvailable(false);
    } finally {
      setIsLoading(false);
    }
  }, [clearAllTimers, filteredPositions]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const completeCurrent = useCallback(
    async (wasCorrect: boolean, wasAutoRevealed = false, immediate = false) => {
      if (completingIndexRef.current === currentIndex) return;
      completingIndexRef.current = currentIndex;
      clearAllTimers();

      const nextStats: SessionStats = {
        studied: sessionStats.studied + 1,
        correct: sessionStats.correct + (wasCorrect ? 1 : 0),
        autoRevealed: sessionStats.autoRevealed + (wasAutoRevealed ? 1 : 0),
      };
      setSessionStats(nextStats);

      const pos = queuePositions[currentIndex];
      if (isBackendAvailable && pos) {
        try {
          const updatedStats = await api.recordAttempt(
            getProblemId(pos),
            pos,
            wasCorrect,
            Math.max(1, attempts[currentIndex] || 1)
          );
          const updatedQueue = await api.getSpacedRepetitionQueue(200);
          const { counts } = buildQueueFromBackend(filteredPositions, updatedStats, updatedQueue);
          setQueueInfo(counts);
        } catch {
          setIsBackendAvailable(false);
        }
      }

      const advance = () => {
        setAutoRevealTriggered(false);
        prevSolvedRef.current = false;
        completingIndexRef.current = null;
        if (currentIndex < queuePositions.length - 1) {
          setCurrentIndex((i) => i + 1);
        } else {
          setSessionComplete(nextStats);
        }
      };

      if (immediate) {
        advance();
      } else {
        scheduleTimer(advance, wasAutoRevealed ? 2500 : 1200);
      }
    },
    [
      attempts,
      clearAllTimers,
      currentIndex,
      filteredPositions,
      isBackendAvailable,
      queuePositions,
      scheduleTimer,
      sessionStats,
    ]
  );

  // Advance automatically when PuzzleTrainer marks the current position solved
  useEffect(() => {
    const isNowSolved = Boolean(solved[currentIndex]);
    if (isNowSolved && !prevSolvedRef.current && !autoRevealTriggered) {
      prevSolvedRef.current = true;
      scheduleTimer(() => {
        void completeCurrent(true, false, true);
      }, 1500);
    } else if (!isNowSolved) {
      prevSolvedRef.current = false;
    }
  }, [autoRevealTriggered, completeCurrent, currentIndex, scheduleTimer, solved]);

  const handleIncorrectAttempt = useCallback(() => {
    const nextCount = (attempts[currentIndex] || 0) + 1;
    setAttempts((prev) => {
      const copy = [...prev];
      copy[currentIndex] = nextCount;
      return copy;
    });

    if (nextCount >= MAX_ATTEMPTS && !autoRevealTriggered) {
      setAutoRevealTriggered(true);
      scheduleTimer(() => {
        setSolved((prev) => {
          const copy = [...prev];
          copy[currentIndex] = true;
          return copy;
        });
        scheduleTimer(() => {
          void completeCurrent(false, true, true);
        }, 4000);
      }, 800);
    }
  }, [attempts, autoRevealTriggered, completeCurrent, currentIndex, scheduleTimer]);

  const handleStartNextSession = () => {
    setSessionStats({ studied: 0, correct: 0, autoRevealed: 0 });
    void loadQueue();
  };

  if (isLoading) {
    return (
      <div className="mx-auto max-w-2xl py-16 text-center">
        <h2 className="text-xl font-bold text-slate-900">Preparing Your Training Session...</h2>
        <p className="mt-2 text-sm text-slate-600">Calculating spaced repetition schedule...</p>
      </div>
    );
  }

  if (sessionComplete) {
    const accuracy =
      sessionComplete.studied > 0
        ? Math.round((sessionComplete.correct / sessionComplete.studied) * 100)
        : 0;
    return (
      <div className="mx-auto max-w-xl px-4 py-10">
        <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-8 text-center shadow-sm">
          <h2 className="text-2xl font-bold text-emerald-900">🎉 Session Complete!</h2>
          <p className="mt-1 text-sm text-emerald-800">
            Great work! Here is a summary of your spaced repetition session.
          </p>
          <div className="my-6 grid grid-cols-2 gap-4 rounded-xl border border-emerald-200 bg-white p-4 sm:grid-cols-4">
            <div>
              <div className="text-2xl font-bold text-blue-600">{sessionComplete.studied}</div>
              <div className="text-xs text-slate-600">Studied</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-emerald-600">{sessionComplete.correct}</div>
              <div className="text-xs text-slate-600">Correct</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-purple-600">{accuracy}%</div>
              <div className="text-xs text-slate-600">Accuracy</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-amber-600">{sessionComplete.autoRevealed}</div>
              <div className="text-xs text-slate-600">Auto-revealed</div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleStartNextSession}
            className="rounded-lg bg-emerald-700 px-6 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
          >
            🔄 Start Next Session
          </button>
        </div>
      </div>
    );
  }

  if (queuePositions.length === 0) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h2 className="text-2xl font-bold text-slate-900">🎉 All Caught Up!</h2>
        <p className="mt-2 text-sm text-slate-600">No positions are due for review right now.</p>
        <button
          type="button"
          onClick={() => void loadQueue()}
          className="mt-5 rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 cursor-pointer"
        >
          🔄 Check for New Problems
        </button>
      </div>
    );
  }

  const currentPos = queuePositions[currentIndex];
  const currentAttempts = attempts[currentIndex] || 0;
  const remainingAttempts = Math.max(0, MAX_ATTEMPTS - currentAttempts);
  const gameDate = currentPos?.game_date || currentPos?.date_played;
  const playerName = currentPos?.player_name || currentPos?.username;

  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 py-6">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-slate-700">Show:</span>
        <button
          type="button"
          onClick={() => setErrorFilter("all")}
          className={`rounded-lg border px-3.5 py-1.5 text-sm font-medium transition cursor-pointer ${
            errorFilter === "all"
              ? "border-blue-600 bg-blue-600 text-white"
              : "border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100"
          }`}
        >
          All
        </button>
        <button
          type="button"
          onClick={() => setErrorFilter("blunder")}
          className={`rounded-lg border px-3.5 py-1.5 text-sm font-medium transition cursor-pointer ${
            errorFilter === "blunder"
              ? "border-rose-600 bg-rose-600 text-white"
              : "border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100"
          }`}
        >
          Blunders
        </button>
        <button
          type="button"
          onClick={() => setErrorFilter("mistake")}
          className={`rounded-lg border px-3.5 py-1.5 text-sm font-semibold transition cursor-pointer ${
            errorFilter === "mistake"
              ? "border-amber-500 bg-amber-400 text-amber-950"
              : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
          }`}
        >
          Mistakes
        </button>
      </div>

      {/* Collapsible Intro */}
      {showIntro && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-bold text-emerald-900">🧠 Spaced Repetition Training</h3>
              <p className="mt-1 text-emerald-800">
                Due reviews are prioritized first, followed by new positions. After {MAX_ATTEMPTS}{" "}
                missed attempts the best move is auto-revealed so you can study it.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowIntro(false)}
              className="shrink-0 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}

      {/* Queue & Session Summary Header */}
      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-blue-900">🧠 Spaced Repetition</h2>
          <span className={`text-xs font-medium ${isBackendAvailable ? "text-emerald-700" : "text-rose-700"}`}>
            {isBackendAvailable ? "🟢 Spaced repetition active" : "🔴 Offline fallback"}
          </span>
        </div>

        {(gameDate || playerName) && (
          <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-700">
            {gameDate && <span>🗓️ <strong>Date:</strong> {gameDate}</span>}
            {playerName && <span>👤 <strong>Player:</strong> {playerName}</span>}
          </div>
        )}

        <div className="mt-3 grid grid-cols-3 gap-3 rounded-lg bg-white p-3 text-center shadow-xs">
          <div>
            <div className="text-xl font-bold text-rose-600">{queueInfo.due}</div>
            <div className="text-xs text-slate-500">Due for Review</div>
          </div>
          <div>
            <div className="text-xl font-bold text-emerald-600">{queueInfo.newCount}</div>
            <div className="text-xs text-slate-500">New Problems</div>
          </div>
          <div>
            <div className="text-xl font-bold text-blue-600">
              {currentIndex + 1}/{queuePositions.length}
            </div>
            <div className="text-xs text-slate-500">Session Progress</div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap justify-center gap-4 text-xs text-slate-700">
          <span>📖 Studied: {sessionStats.studied}</span>
          <span>✅ Correct: {sessionStats.correct}</span>
          <span>
            📊 Accuracy:{" "}
            {sessionStats.studied > 0
              ? Math.round((sessionStats.correct / sessionStats.studied) * 100)
              : 0}
            %
          </span>
          {currentAttempts > 0 && (
            <span className={remainingAttempts === 1 ? "font-semibold text-rose-700" : ""}>
              Attempts: {currentAttempts}/{MAX_ATTEMPTS}
            </span>
          )}
        </div>
      </div>

      {/* Auto-reveal notice */}
      {autoRevealTriggered && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-center text-sm text-rose-900">
          <strong>🔍 Solution Auto-Revealed</strong> — Study the best move, then continue when ready.
        </div>
      )}

      {/* Trainer (single source of truth: navigation & recording owned by SpacedRepetitionView) */}
      <PuzzleTrainer
        positions={queuePositions}
        initialIndex={currentIndex}
        solved={solved}
        setSolved={setSolved}
        onIncorrectAttempt={handleIncorrectAttempt}
        showSolutionOverride={autoRevealTriggered}
        recordAttempts={false}
        hideNavigation={true}
      />

      {/* Session Controls */}
      <div className="flex flex-wrap justify-center gap-3 pt-1">
        {!autoRevealTriggered ? (
          <>
            <button
              type="button"
              onClick={() => void completeCurrent(false, false, true)}
              className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-600 cursor-pointer"
            >
              ⏭️ Skip Position
            </button>
            <button
              type="button"
              onClick={() => void completeCurrent(true, false, true)}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 cursor-pointer"
            >
              ✅ Mark as Correct
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => void completeCurrent(false, true, true)}
            className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
          >
            📚 Continue to Next
          </button>
        )}
      </div>
    </div>
  );
}
