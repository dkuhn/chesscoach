import { useCallback, useEffect, useRef, useState } from "react";
import api from "../api";
import type { DatabaseContent, DatabaseTableName } from "../types";

const EMPTY_DB: DatabaseContent = {
  training_stats: [],
  problem_stats: [],
  category_stats: [],
  daily_stats: [],
  training_sessions: [],
};

const TABS: { key: DatabaseTableName; label: string; description: string }[] = [
  { key: "training_stats", label: "📊 Training Stats", description: "Overall user statistics" },
  { key: "problem_stats", label: "🎯 Problem Stats", description: "Individual problem performance" },
  { key: "category_stats", label: "📈 Category Stats", description: "Performance by category" },
  { key: "daily_stats", label: "📅 Daily Stats", description: "Daily training progress" },
  { key: "training_sessions", label: "🎮 Sessions", description: "Training session records" },
];

function formatCell(col: string, val: unknown): string {
  if (val === null || val === undefined) return "N/A";
  if (col.includes("time") || col.includes("date") || col === "last_update" || col === "created_at") {
    const parsed = new Date(String(val));
    return Number.isNaN(parsed.getTime()) ? String(val) : parsed.toLocaleString();
  }
  return String(val);
}

export default function DatabaseViewer() {
  const [data, setData] = useState<DatabaseContent>(EMPTY_DB);
  const [activeTab, setActiveTab] = useState<DatabaseTableName>("training_stats");
  const [isLoading, setIsLoading] = useState(true);
  const [isBackendAvailable, setIsBackendAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchContent = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const ok = await api.healthCheck();
      setIsBackendAvailable(ok);
      if (!ok) {
        setError("Backend is not available. Start the FastAPI server to inspect the database.");
        return;
      }
      const content = await api.getDatabaseContent();
      setData({ ...EMPTY_DB, ...content });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load database content.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchContent();
  }, [fetchContent]);

  const handleExport = async () => {
    setStatus(null);
    try {
      const exported = await api.exportData();
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `chess_training_export_${new Date().toISOString().split("T")[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setStatus({ type: "success", text: "Database backup exported successfully." });
    } catch (err) {
      setStatus({
        type: "error",
        text: `Failed to export data: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setStatus(null);
    setIsImporting(true);
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      await api.importData(parsed);
      setStatus({ type: "success", text: `Backup "${file.name}" imported successfully.` });
      await fetchContent();
    } catch (err) {
      setStatus({
        type: "error",
        text: `Failed to import backup: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleReset = async () => {
    if (!window.confirm("Clear all database statistics? This action cannot be undone.")) return;
    setStatus(null);
    try {
      await api.resetStats();
      setStatus({ type: "success", text: "Database cleared successfully." });
      await fetchContent();
    } catch (err) {
      setStatus({
        type: "error",
        text: `Failed to clear database: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-16 text-center">
        <h2 className="text-xl font-bold text-slate-900">Loading Database Content...</h2>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h2 className="text-xl font-bold text-rose-700">Error Loading Database</h2>
        <p className="mt-2 text-sm text-slate-600">{error}</p>
        <button
          type="button"
          onClick={() => void fetchContent()}
          className="mt-5 rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
        >
          🔄 Retry
        </button>
      </div>
    );
  }

  const rows = data[activeTab] ?? [];
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  const activeTabInfo = TABS.find((t) => t.key === activeTab);

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">🗄️ Database Viewer</h1>
          <p className="text-sm text-slate-600">
            Inspect, export, import, or reset backend SQLite training statistics.
          </p>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${
            isBackendAvailable ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
          }`}
        >
          {isBackendAvailable ? "🟢 Backend Connected" : "🔴 Backend Offline"}
        </span>
      </div>

      {status && (
        <div
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm ${
            status.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          <span>
            {status.type === "success" ? "✅ " : "❌ "}
            {status.text}
          </span>
          <button
            type="button"
            aria-label="Dismiss status message"
            onClick={() => setStatus(null)}
            className="text-lg font-bold leading-none opacity-70 hover:opacity-100 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void fetchContent()}
          className="rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700 cursor-pointer"
        >
          🔄 Refresh
        </button>
        <button
          type="button"
          disabled={!isBackendAvailable}
          onClick={() => void handleExport()}
          className="rounded-lg bg-cyan-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-cyan-800 disabled:opacity-50 cursor-pointer"
        >
          📥 Export Backup
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json"
          onChange={(e) => void handleImportFile(e)}
          className="hidden"
        />
        <button
          type="button"
          disabled={!isBackendAvailable || isImporting}
          onClick={() => fileInputRef.current?.click()}
          className="rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
        >
          {isImporting ? "⏳ Importing..." : "📤 Import Backup"}
        </button>
        <button
          type="button"
          disabled={!isBackendAvailable}
          onClick={() => void handleReset()}
          className="rounded-lg bg-rose-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
        >
          🗑️ Clear Database
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`rounded-t-lg px-4 py-2.5 text-sm font-medium transition cursor-pointer ${
              activeTab === tab.key
                ? "bg-blue-600 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="mb-3 text-xs text-slate-600">
          {activeTabInfo?.description}{" "}
          <span className="font-semibold text-slate-900">({rows.length} records)</span>
        </div>

        {rows.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">
            No records in {activeTab}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left uppercase text-slate-600">
                  {columns.map((col) => (
                    <th key={col} className="px-3 py-2 font-semibold">
                      {col.replace(/_/g, " ")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-50">
                    {columns.map((col) => (
                      <td key={col} className="max-w-xs break-words px-3 py-2 text-slate-800">
                        {col === "problems_data" && row[col] ? (
                          <details>
                            <summary className="cursor-pointer font-medium text-blue-700">
                              View JSON
                            </summary>
                            <pre className="mt-1 max-h-48 overflow-auto rounded bg-slate-100 p-2 text-[11px]">
                              {typeof row[col] === "string"
                                ? row[col]
                                : JSON.stringify(row[col], null, 2)}
                            </pre>
                          </details>
                        ) : (
                          formatCell(col, row[col])
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
