import type { DatasetInfo, TrainingProgress, ViewName } from "../types";

interface NavigationBarProps {
  currentView: ViewName;
  onViewChange: (view: ViewName) => void;
  trainingProgress: TrainingProgress | null;
  datasets: DatasetInfo[];
  selectedDataset: string | null;
  onDatasetChange: (datasetId: string) => void;
}

const VIEWS: { id: ViewName; label: string; icon: string }[] = [
  { id: "training-modes", label: "Training Modes", icon: "🎯" },
  { id: "spaced-repetition", label: "Spaced Repetition", icon: "🧠" },
  { id: "practice", label: "Practice", icon: "♟️" },
  { id: "browse", label: "Browse Games", icon: "📚" },
  { id: "stats", label: "Statistics", icon: "📊" },
  { id: "database", label: "Database", icon: "🗄️" },
];

export default function NavigationBar({
  currentView,
  onViewChange,
  trainingProgress,
  datasets,
  selectedDataset,
  onDatasetChange,
}: NavigationBarProps) {
  return (
    <nav className="bg-slate-900 text-white shadow-sm">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <span aria-hidden="true">♔</span>
          <span>ChessCoach</span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {VIEWS.map((view) => {
            const active = currentView === view.id;
            return (
              <button
                key={view.id}
                type="button"
                onClick={() => onViewChange(view.id)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm transition cursor-pointer ${
                  active
                    ? "bg-blue-600 font-semibold text-white"
                    : "text-slate-200 hover:bg-slate-800 hover:text-white"
                }`}
              >
                <span aria-hidden="true">{view.icon}</span>
                <span>{view.label}</span>
              </button>
            );
          })}
        </div>

        {(trainingProgress || datasets.length > 0) && (
          <div className="flex items-center gap-3">
            {datasets.length > 0 && (
              <select
                aria-label="Select dataset"
                value={selectedDataset ?? ""}
                onChange={(e) => onDatasetChange(e.target.value)}
                className="max-w-[230px] rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none cursor-pointer"
              >
                {datasets.map((ds) => {
                  const id = ds.dataset_id || ds.id || "";
                  const label = ds.name || ds.display_name || id;
                  const count = ds.position_count ?? ds.count;
                  return (
                    <option key={id} value={id} className="bg-slate-900 text-white">
                      {count != null ? `${label} (${count})` : label}
                    </option>
                  );
                })}
              </select>
            )}

            {trainingProgress && (
              <div className="flex items-center gap-1.5 text-xs text-slate-300">
                <span>Progress:</span>
                <span className="rounded bg-slate-800 px-2 py-1 font-bold text-white">
                  {trainingProgress.solved}/{trainingProgress.total}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </nav>
  );
}
