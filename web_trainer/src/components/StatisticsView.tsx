import { useMemo } from "react";
import type { ChessPosition } from "../types";

interface StatisticsViewProps {
  positions: ChessPosition[];
}

interface StatCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  accentClass?: string;
}

function StatCard({ title, value, subtitle, accentClass = "text-blue-600" }: StatCardProps) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 text-center shadow-xs">
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</div>
      <div className={`mt-2 text-3xl font-bold ${accentClass}`}>{value}</div>
      {subtitle && <div className="mt-1 text-xs text-slate-500">{subtitle}</div>}
    </div>
  );
}

interface ChartBarProps {
  label: string;
  value: number;
  maxValue: number;
  barClass: string;
}

function ChartBar({ label, value, maxValue, barClass }: ChartBarProps) {
  const pct = maxValue > 0 ? Math.min(100, (value / maxValue) * 100) : 0;
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-sm">
        <span className="text-slate-700">{label}</span>
        <span className="font-semibold text-slate-900">{value}</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full transition-all ${barClass}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function StatisticsView({ positions }: StatisticsViewProps) {
  const stats = useMemo(() => {
    const byErrorType: Record<string, number> = {};
    const byColor: Record<string, number> = {};
    const byPhase: Record<string, number> = {};
    let totalEvalLoss = 0;

    for (const pos of positions) {
      byErrorType[pos.error_type] = (byErrorType[pos.error_type] || 0) + 1;
      byColor[pos.player_color] = (byColor[pos.player_color] || 0) + 1;
      const phase =
        pos.move_number <= 10
          ? "Opening (1-10)"
          : pos.move_number <= 25
          ? "Middlegame (11-25)"
          : "Endgame (26+)";
      byPhase[phase] = (byPhase[phase] || 0) + 1;
      totalEvalLoss += Math.abs((pos.eval_before_move_cp ?? 0) - (pos.eval_after_move_cp ?? 0));
    }

    const total = positions.length;
    const avgEvalLoss = total > 0 ? Math.round(totalEvalLoss / total) : 0;
    const worstBlunders = positions
      .map((pos) => ({
        ...pos,
        evalLoss: Math.abs((pos.eval_before_move_cp ?? 0) - (pos.eval_after_move_cp ?? 0)),
      }))
      .sort((a, b) => b.evalLoss - a.evalLoss)
      .slice(0, 10);

    return {
      total,
      byErrorType,
      byColor,
      byPhase,
      avgEvalLoss,
      worstBlunders,
      maxError: Math.max(0, ...Object.values(byErrorType)),
      maxColor: Math.max(0, ...Object.values(byColor)),
      maxPhase: Math.max(0, ...Object.values(byPhase)),
    };
  }, [positions]);

  if (stats.total === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center">
        <h2 className="text-xl font-bold text-slate-900">No Statistics Available</h2>
        <p className="mt-2 text-sm text-slate-600">Load a dataset with analyzed positions first.</p>
      </div>
    );
  }

  const blunders = stats.byErrorType["Blunder"] ?? 0;
  const mistakes = stats.byErrorType["Mistake"] ?? 0;
  const topPhase = Object.entries(stats.byPhase).sort((a, b) => b[1] - a[1])[0]?.[0];

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6">
      <h2 className="text-center text-2xl font-bold text-slate-900">📊 Training Statistics</h2>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatCard title="Total Positions" value={stats.total} subtitle="Analyzed errors" />
        <StatCard
          title="Average Loss"
          value={`${stats.avgEvalLoss} cp`}
          subtitle="Per error"
          accentClass="text-rose-600"
        />
        <StatCard
          title="Blunders"
          value={blunders}
          subtitle={`${Math.round((blunders / stats.total) * 100)}% of errors`}
          accentClass="text-rose-600"
        />
        <StatCard
          title="Mistakes"
          value={mistakes}
          subtitle={`${Math.round((mistakes / stats.total) * 100)}% of errors`}
          accentClass="text-amber-600"
        />
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="font-bold text-slate-900">Error Type Distribution</h3>
          {Object.entries(stats.byErrorType).map(([type, count]) => (
            <ChartBar
              key={type}
              label={type}
              value={count}
              maxValue={stats.maxError}
              barClass={type === "Blunder" ? "bg-rose-500" : "bg-amber-500"}
            />
          ))}
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="font-bold text-slate-900">Errors by Color</h3>
          {Object.entries(stats.byColor).map(([color, count]) => (
            <ChartBar
              key={color}
              label={`Playing as ${color}`}
              value={count}
              maxValue={stats.maxColor}
              barClass={color === "white" ? "bg-slate-400" : "bg-slate-800"}
            />
          ))}
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="font-bold text-slate-900">Errors by Game Phase</h3>
          {Object.entries(stats.byPhase).map(([phase, count]) => (
            <ChartBar
              key={phase}
              label={phase}
              value={count}
              maxValue={stats.maxPhase}
              barClass="bg-emerald-500"
            />
          ))}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="mb-3 font-bold text-slate-900">Improvement Focus</h3>
          <ul className="list-disc space-y-2 pl-5 text-sm text-slate-700">
            <li>
              {blunders >= mistakes
                ? "Prioritize blunder checks before moving (tactics & hanging pieces)."
                : "Focus on reducing positional and tactical mistakes."}
            </li>
            <li>
              {(stats.byColor["white"] ?? 0) >= (stats.byColor["black"] ?? 0)
                ? "More errors occur with White pieces — review White plans."
                : "More errors occur with Black pieces — review Black defenses."}
            </li>
            {topPhase && <li>Most errors occur in the {topPhase.toLowerCase()}.</li>}
          </ul>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <h3 className="mb-4 font-bold text-slate-900">Your Worst Blunders</h3>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase text-slate-600">
                <th className="px-3 py-2">Move</th>
                <th className="px-3 py-2">Color</th>
                <th className="px-3 py-2">Your Move</th>
                <th className="px-3 py-2">Best Move</th>
                <th className="px-3 py-2 text-right">Loss</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {stats.worstBlunders.map((b, i) => (
                <tr key={i}>
                  <td className="px-3 py-2">{b.move_number}</td>
                  <td className="px-3 py-2 capitalize">{b.player_color}</td>
                  <td className="px-3 py-2 font-mono">{b.player_move_san || b.player_move}</td>
                  <td className="px-3 py-2 font-mono text-emerald-700">
                    {b.best_move_san || b.best_move}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold text-rose-600">
                    -{b.evalLoss} cp
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
