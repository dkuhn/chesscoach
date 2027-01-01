export type ViewName =
  | "training-modes"
  | "spaced-repetition"
  | "practice"
  | "browse"
  | "stats"
  | "database";

export type PlayerColor = "white" | "black";

export interface ChessPosition {
  fen_before?: string;
  fen?: string;
  player_move: string;
  player_move_san?: string;
  best_move: string;
  best_move_san?: string;
  acceptable_moves?: string[];
  best_line_uci?: string[];
  best_line_san?: string[];
  move_number: number;
  player_color: PlayerColor;
  error_type: string;
  eval_before_move_cp: number;
  eval_after_move_cp: number;
  game_url?: string;
  game_date?: string;
  date_played?: string;
  player_name?: string;
  username?: string;
  opponent_name?: string;
  opening?: string;
}

export interface DatasetInfo {
  dataset_id?: string;
  id?: string;
  name?: string;
  display_name?: string;
  position_count?: number;
  count?: number;
  filename?: string;
}

export interface ProblemStat {
  attempts: number;
  solved: boolean;
  first_try_solved: boolean;
  last_attempt: string;
  mastery_level: number;
  next_review_date: string | null;
  consecutive_correct: number;
  last_interval_days: number;
}

export interface CategoryStat {
  total: number;
  correct: number;
  attempts: number;
}

export interface DailyStat {
  problems: number;
  correct: number;
  attempts: number;
}

export interface TrainingStats {
  total_problems: number;
  total_correct: number;
  total_attempts: number;
  success_rate: number;
  streak: number;
  best_streak: number;
  last_update: string;
  problem_stats: Record<string, ProblemStat>;
  category_stats: Record<string, Record<string, CategoryStat>>;
  daily_stats: Record<string, DailyStat>;
}

export interface QueueProblem {
  problem_id: string;
  attempts: number;
  solved: boolean;
  mastery_level: number;
  next_review_date: string | null;
  consecutive_correct: number;
  last_interval_days: number;
  priority?: number;
}

export interface SpacedRepetitionQueue {
  due_problems: QueueProblem[];
  total_due?: number;
}

export type DatabaseTableName =
  | "training_stats"
  | "problem_stats"
  | "category_stats"
  | "daily_stats"
  | "training_sessions";

export type DatabaseContent = Record<DatabaseTableName, Record<string, unknown>[]>;

export interface TrainingMode {
  id: "all" | "blunders" | "mistakes" | "white" | "black" | "random";
  title: string;
  description: string;
  count: number;
  icon: string;
  accent: string;
}

export interface TrainingProgress {
  solved: number;
  total: number;
}

export interface BoardArrow {
  from: string;
  to: string;
  brush: "red" | "green" | "blue" | "yellow";
}
