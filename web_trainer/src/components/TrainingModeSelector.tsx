import { useMemo } from "react";
import type { ChessPosition, TrainingMode } from "../types";

interface TrainingModeSelectorProps {
  positions: ChessPosition[];
  onModeSelect: (filteredPositions: ChessPosition[], mode: TrainingMode) => void;
}

function fisherYatesShuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export default function TrainingModeSelector({
  positions,
  onModeSelect,
}: TrainingModeSelectorProps) {
  const counts = useMemo(() => {
    let blunders = 0;
    let mistakes = 0;
    let white = 0;
    let black = 0;
    for (const pos of positions) {
      if (pos.error_type === "Blunder") blunders++;
      if (pos.error_type === "Mistake") mistakes++;
      if (pos.player_color === "white") white++;
      if (pos.player_color === "black") black++;
    }
    return { blunders, mistakes, white, black };
  }, [positions]);

  const modes: TrainingMode[] = [
    {
      id: "all",
      title: "All Positions",
      description: "Train on all your mistakes and blunders",
      count: positions.length,
      icon: "🎯",
      accent: "border-blue-200 hover:border-blue-500 text-blue-700",
    },
    {
      id: "blunders",
      title: "Blunders Only",
      description: "Focus on your biggest mistakes (200+ centipawn loss)",
      count: counts.blunders,
      icon: "💥",
      accent: "border-rose-200 hover:border-rose-500 text-rose-700",
    },
    {
      id: "mistakes",
      title: "Mistakes Only",
      description: "Work on medium-sized errors (100-199 centipawn loss)",
      count: counts.mistakes,
      icon: "⚠️",
      accent: "border-amber-200 hover:border-amber-500 text-amber-800",
    },
    {
      id: "white",
      title: "White Pieces",
      description: "Practice positions where you played as White",
      count: counts.white,
      icon: "⚪",
      accent: "border-slate-200 hover:border-slate-500 text-slate-700",
    },
    {
      id: "black",
      title: "Black Pieces",
      description: "Practice positions where you played as Black",
      count: counts.black,
      icon: "⚫",
      accent: "border-slate-300 hover:border-slate-700 text-slate-900",
    },
    {
      id: "random",
      title: "Random Selection",
      description: "Get a shuffled mix of 20 positions for variety",
      count: Math.min(20, positions.length),
      icon: "🎲",
      accent: "border-emerald-200 hover:border-emerald-500 text-emerald-700",
    },
  ];

  const handleSelect = (mode: TrainingMode) => {
    let filtered: ChessPosition[];
    switch (mode.id) {
      case "blunders":
        filtered = positions.filter((p) => p.error_type === "Blunder");
        break;
      case "mistakes":
        filtered = positions.filter((p) => p.error_type === "Mistake");
        break;
      case "white":
        filtered = positions.filter((p) => p.player_color === "white");
        break;
      case "black":
        filtered = positions.filter((p) => p.player_color === "black");
        break;
      case "random":
        filtered = fisherYatesShuffle(positions).slice(0, 20);
        break;
      default:
        filtered = [...positions];
    }
    onModeSelect(filtered, mode);
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <div className="mb-8 text-center">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Chess Training Modes</h1>
        <p className="mt-2 text-slate-600">
          Choose how you want to practice and improve your chess skills
        </p>
      </div>

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {modes.map((mode) => (
          <button
            key={mode.id}
            type="button"
            disabled={mode.count === 0}
            onClick={() => handleSelect(mode)}
            className={`group flex flex-col justify-between rounded-xl border-2 bg-white p-5 text-left shadow-xs transition hover:-translate-y-0.5 hover:shadow-md disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${mode.accent}`}
          >
            <div>
              <div className="mb-3 flex items-center gap-2.5">
                <span className="text-2xl">{mode.icon}</span>
                <h2 className="text-lg font-bold">{mode.title}</h2>
              </div>
              <p className="text-sm text-slate-600">{mode.description}</p>
            </div>
            <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3">
              <span className="text-sm font-bold">{mode.count} positions</span>
              <span className="rounded-md bg-slate-900 px-3 py-1 text-xs font-semibold text-white group-hover:bg-blue-600 transition">
                Start →
              </span>
            </div>
          </button>
        ))}
      </div>

      <div className="mt-10 grid grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-white p-5 text-center shadow-xs sm:grid-cols-4">
        <div>
          <div className="text-2xl font-bold text-blue-600">{positions.length}</div>
          <div className="text-xs text-slate-500">Total Positions</div>
        </div>
        <div>
          <div className="text-2xl font-bold text-rose-600">{counts.blunders}</div>
          <div className="text-xs text-slate-500">Blunders</div>
        </div>
        <div>
          <div className="text-2xl font-bold text-amber-600">{counts.mistakes}</div>
          <div className="text-xs text-slate-500">Mistakes</div>
        </div>
        <div>
          <div className="text-2xl font-bold text-emerald-600">
            {counts.blunders + counts.mistakes}
          </div>
          <div className="text-xs text-slate-500">Total Errors</div>
        </div>
      </div>
    </div>
  );
}
