import { useEffect, useState } from "react";
import api from "./api";
import type { ChessPosition, DatasetInfo, TrainingMode, ViewName } from "./types";
import NavigationBar from "./components/NavigationBar";
import TrainingModeSelector from "./components/TrainingModeSelector";
import SpacedRepetitionView from "./components/SpacedRepetitionView";
import PuzzleTrainer from "./components/PuzzleTrainer";
import GameBrowser from "./components/GameBrowser";
import StatisticsView from "./components/StatisticsView";
import DatabaseViewer from "./components/DatabaseViewer";

const DATASET_STORAGE_KEY = "chesscoach_dataset_id";

export default function App() {
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [selectedDataset, setSelectedDataset] = useState<string | null>(null);
  const [allPositions, setAllPositions] = useState<ChessPosition[]>([]);
  const [currentPositions, setCurrentPositions] = useState<ChessPosition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentView, setCurrentView] = useState<ViewName>("training-modes");
  const [currentMode, setCurrentMode] = useState<TrainingMode | null>(null);
  const [currentPositionIndex, setCurrentPositionIndex] = useState(0);
  const [solved, setSolved] = useState<boolean[]>([]);

  useEffect(() => {
    let mounted = true;

    const loadInitialData = async () => {
      try {
        const available = await api.getDatasets();
        if (mounted && available.length > 0) {
          setDatasets(available);
          const savedId = localStorage.getItem(DATASET_STORAGE_KEY);
          const match = available.find((d) => (d.dataset_id || d.id) === savedId);
          const initial = match ?? available[0];
          const initialId = initial.dataset_id || initial.id || "";
          const positions = await api.getDataset(initialId);
          if (!mounted) return;
          localStorage.setItem(DATASET_STORAGE_KEY, initialId);
          setSelectedDataset(initialId);
          setAllPositions(positions);
          setLoading(false);
          return;
        }
      } catch {
        // Fallback to static analysis_results.json below
      }

      try {
        const res = await fetch("/analysis_results.json");
        if (!res.ok) throw new Error("Could not load /analysis_results.json");
        const data = (await res.json()) as ChessPosition[];
        if (!mounted) return;
        setAllPositions(data);
      } catch (err) {
        if (!mounted) return;
        setError(err instanceof Error ? err.message : "Failed to load training positions.");
      } finally {
        if (mounted) setLoading(false);
      }
    };

    void loadInitialData();
    return () => {
      mounted = false;
    };
  }, []);

  const handleDatasetChange = async (datasetId: string) => {
    if (!datasetId || datasetId === selectedDataset) return;
    setLoading(true);
    setError(null);
    try {
      const positions = await api.getDataset(datasetId);
      localStorage.setItem(DATASET_STORAGE_KEY, datasetId);
      setSelectedDataset(datasetId);
      setAllPositions(positions);
      setCurrentPositions([]);
      setCurrentPositionIndex(0);
      setSolved([]);
      setCurrentMode(null);
    } catch (err) {
      setError(
        `Failed to load dataset "${datasetId}": ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setLoading(false);
    }
  };

  const handleModeSelect = (filtered: ChessPosition[], mode: TrainingMode) => {
    setCurrentPositions(filtered);
    setCurrentMode(mode);
    setCurrentPositionIndex(0);
    setSolved(Array(filtered.length).fill(false));
    setCurrentView("practice");
  };

  const handlePositionSelect = (index: number) => {
    setCurrentPositions(allPositions);
    setCurrentMode(null);
    setCurrentPositionIndex(index);
    setSolved(Array(allPositions.length).fill(false));
    setCurrentView("practice");
  };

  const handleViewChange = (view: ViewName) => {
    setCurrentView(view);
    if (view === "training-modes") setCurrentMode(null);
  };

  const trainingProgress =
    currentPositions.length > 0
      ? { solved: solved.filter(Boolean).length, total: currentPositions.length }
      : null;

  const renderMain = () => {
    if (loading) {
      return (
        <div className="mx-auto max-w-xl px-4 py-16 text-center">
          <h1 className="text-2xl font-bold text-slate-900">ChessCoach</h1>
          <p className="mt-2 text-sm text-slate-600">Loading training positions...</p>
        </div>
      );
    }

    if (error) {
      return (
        <div className="mx-auto max-w-xl px-4 py-16 text-center">
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-rose-800">
            <div className="font-bold">Error loading training data</div>
            <p className="mt-1 text-sm">{error}</p>
            <p className="mt-2 text-xs text-rose-700">
              Start the FastAPI backend or place <code>analysis_results.json</code> in{" "}
              <code>public/</code>.
            </p>
          </div>
        </div>
      );
    }

    if (allPositions.length === 0 && currentView !== "database") {
      return (
        <div className="mx-auto max-w-xl px-4 py-16 text-center">
          <h1 className="text-xl font-bold text-slate-900">No Training Positions Found</h1>
          <p className="mt-2 text-sm text-slate-600">
            Run the analyzer to generate positions, or choose another dataset.
          </p>
        </div>
      );
    }

    switch (currentView) {
      case "training-modes":
        return <TrainingModeSelector positions={allPositions} onModeSelect={handleModeSelect} />;
      case "spaced-repetition":
        return <SpacedRepetitionView positions={allPositions} />;
      case "practice":
        if (currentPositions.length === 0) {
          return (
            <div className="mx-auto max-w-xl px-4 py-16 text-center">
              <h2 className="text-xl font-bold text-slate-900">No Training Mode Selected</h2>
              <p className="mt-2 text-sm text-slate-600">Choose a training mode to start practicing.</p>
              <button
                type="button"
                onClick={() => setCurrentView("training-modes")}
                className="mt-4 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
              >
                Choose Training Mode
              </button>
            </div>
          );
        }
        return (
          <div className="mx-auto max-w-3xl space-y-4 px-4 py-6">
            {currentMode && (
              <div className="rounded-xl border border-slate-200 bg-white p-4 text-center shadow-xs">
                <h3 className="text-lg font-bold text-slate-900">
                  {currentMode.icon} {currentMode.title}
                </h3>
                <p className="text-sm text-slate-600">{currentMode.description}</p>
              </div>
            )}
            <PuzzleTrainer
              positions={currentPositions}
              initialIndex={currentPositionIndex}
              solved={solved}
              setSolved={setSolved}
            />
          </div>
        );
      case "browse":
        return <GameBrowser positions={allPositions} onSelectPosition={handlePositionSelect} />;
      case "stats":
        return <StatisticsView positions={allPositions} />;
      case "database":
        return <DatabaseViewer />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <NavigationBar
        currentView={currentView}
        onViewChange={handleViewChange}
        trainingProgress={trainingProgress}
        datasets={datasets}
        selectedDataset={selectedDataset}
        onDatasetChange={(id) => void handleDatasetChange(id)}
      />
      <main>{renderMain()}</main>
    </div>
  );
}
