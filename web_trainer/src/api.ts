import type {
  ChessPosition,
  DatabaseContent,
  DatasetInfo,
  SpacedRepetitionQueue,
  TrainingStats,
} from "./types";

const API_BASE_URL: string =
  import.meta.env.VITE_API_URL || "http://localhost:8000/api";

export function getProblemId(pos: ChessPosition | null | undefined): string {
  if (!pos) return "";
  const fen = pos.fen_before || pos.fen || "";
  const move = pos.player_move || "";
  const moveNumber = pos.move_number ?? "";
  return `${fen}|${move}|${moveNumber}`;
}

export function getDefaultStats(): TrainingStats {
  return {
    total_problems: 0,
    total_correct: 0,
    total_attempts: 0,
    success_rate: 0,
    streak: 0,
    best_streak: 0,
    last_update: new Date().toISOString(),
    problem_stats: {},
    category_stats: { error_type: {}, player_color: {} },
    daily_stats: {},
  };
}

class ChessTrainingAPI {
  private readonly baseUrl: string;
  private readonly userId: string;

  constructor(baseUrl = API_BASE_URL, userId = "default_user") {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.userId = userId;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const response = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options.headers,
      },
    });
    if (!response.ok) {
      throw new Error(`API ${response.status}: ${response.statusText}`);
    }
    return (await response.json()) as T;
  }

  async healthCheck(): Promise<boolean> {
    try {
      const rootUrl = this.baseUrl.replace(/\/api$/, "");
      const res = await fetch(`${rootUrl}/`);
      return res.ok;
    } catch {
      return false;
    }
  }

  async getDatasets(): Promise<DatasetInfo[]> {
    const data = await this.request<{ datasets?: DatasetInfo[] }>("/datasets");
    return data.datasets ?? [];
  }

  async getDataset(id: string): Promise<ChessPosition[]> {
    const data = await this.request<ChessPosition[] | { positions?: ChessPosition[] }>(
      `/datasets/${encodeURIComponent(id)}`
    );
    return Array.isArray(data) ? data : (data.positions ?? []);
  }

  async getStats(): Promise<TrainingStats> {
    const stats = await this.request<Partial<TrainingStats>>(
      `/stats?user_id=${encodeURIComponent(this.userId)}`
    );
    return {
      ...getDefaultStats(),
      ...stats,
      problem_stats: stats.problem_stats ?? {},
      category_stats: stats.category_stats ?? {},
      daily_stats: stats.daily_stats ?? {},
    };
  }

  async recordAttempt(
    problemId: string,
    position: ChessPosition,
    isCorrect: boolean,
    attemptNumber = 1
  ): Promise<TrainingStats> {
    await this.request(`/record-attempt?user_id=${encodeURIComponent(this.userId)}`, {
      method: "POST",
      body: JSON.stringify({
        problem_id: problemId,
        position: {
          error_type: position.error_type,
          player_color: position.player_color,
          move_number: position.move_number,
          player_move: position.player_move,
          best_move: position.best_move,
          eval_before_move_cp: position.eval_before_move_cp,
          eval_after_move_cp: position.eval_after_move_cp,
        },
        is_correct: isCorrect,
        attempt_number: attemptNumber,
      }),
    });
    return this.getStats();
  }

  async getSpacedRepetitionQueue(max = 200): Promise<SpacedRepetitionQueue> {
    return this.request<SpacedRepetitionQueue>(
      `/spaced-repetition/queue?user_id=${encodeURIComponent(this.userId)}&max_problems=${max}`
    );
  }

  async getDatabaseContent(): Promise<DatabaseContent> {
    return this.request<DatabaseContent>("/database/content");
  }

  async exportData(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/export?user_id=${encodeURIComponent(this.userId)}`
    );
  }

  async importData(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/import?user_id=${encodeURIComponent(this.userId)}`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
  }

  async resetStats(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/stats/reset?user_id=${encodeURIComponent(this.userId)}`,
      { method: "DELETE" }
    );
  }
}

export const api = new ChessTrainingAPI();
export default api;
