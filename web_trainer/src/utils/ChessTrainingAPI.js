// Deterministic, index-independent problem ID
export function getProblemId(position) {
  if (!position) return '';
  const fen = position.fen_before || position.fen || '';
  const move = position.player_move || '';
  const moveNumber = position.move_number ?? '';
  return `${fen}|${move}|${moveNumber}`;
}

// API Service for Chess Training Statistics (snake_case contract)
class ChessTrainingAPI {
  constructor(baseURL = 'http://localhost:8000/api') {
    this.baseURL = baseURL;
    this.userId = 'default_user'; // Can be extended to support multiple users
  }

  // Helper method for API calls
  async apiCall(endpoint, options = {}) {
    const url = `${this.baseURL}${endpoint}`;
    const config = {
      headers: {
        'Content-Type': 'application/json',
        ...options.headers
      },
      ...options
    };

    try {
      const response = await fetch(url, config);
      
      if (!response.ok) {
        throw new Error(`API call failed: ${response.status} ${response.statusText}`);
      }
      
      return await response.json();
    } catch (error) {
      console.error(`API call to ${url} failed:`, error);
      throw error;
    }
  }

  // Get current statistics (snake_case)
  async getStats() {
    try {
      const stats = await this.apiCall(`/stats?user_id=${this.userId}`);
      
      // Ensure all required properties exist with default values
      return {
        total_problems: stats.total_problems || 0,
        total_correct: stats.total_correct || 0,
        total_attempts: stats.total_attempts || 0,
        success_rate: stats.success_rate || 0,
        streak: stats.streak || 0,
        best_streak: stats.best_streak || 0,
        last_update: stats.last_update || new Date().toISOString(),
        problem_stats: stats.problem_stats || {},
        category_stats: stats.category_stats || {},
        daily_stats: stats.daily_stats || {}
      };
    } catch (error) {
      console.error('Error loading stats:', error);
      return this.getDefaultStats();
    }
  }

  // Get default statistics structure (fallback, snake_case)
  getDefaultStats() {
    return {
      total_problems: 0,
      total_correct: 0,
      total_attempts: 0,
      success_rate: 0,
      streak: 0,
      best_streak: 0,
      last_update: new Date().toISOString(),
      problem_stats: {},
      category_stats: {
        error_type: {},
        player_color: {}
      },
      daily_stats: {}
    };
  }

  // Record a training attempt
  async recordAttempt(problemId, position, isCorrect, attemptNumber = 1) {
    try {
      const response = await this.apiCall(`/record-attempt?user_id=${this.userId}`, {
        method: 'POST',
        body: JSON.stringify({
          problem_id: problemId,
          position: {
            error_type: position.error_type,
            player_color: position.player_color,
            move_number: position.move_number,
            player_move: position.player_move,
            best_move: position.best_move,
            eval_before_move_cp: position.eval_before_move_cp,
            eval_after_move_cp: position.eval_after_move_cp
          },
          is_correct: isCorrect,
          attempt_number: attemptNumber
        })
      });

      // Return updated stats
      return await this.getStats();
    } catch (error) {
      console.error('Error recording attempt:', error);
      throw error;
    }
  }

  // Get training sessions history
  async getSessions(limit = 100) {
    try {
      return await this.apiCall(`/sessions?user_id=${this.userId}&limit=${limit}`);
    } catch (error) {
      console.error('Error loading sessions:', error);
      return [];
    }
  }

  // Get spaced repetition queue from backend
  async getSpacedRepetitionQueue(maxProblems = 50) {
    try {
      return await this.apiCall(`/spaced-repetition/queue?user_id=${this.userId}&max_problems=${maxProblems}`);
    } catch (error) {
      console.error('Error loading spaced repetition queue:', error);
      throw error;
    }
  }

  // Create or update a training session
  async saveSession(session) {
    try {
      return await this.apiCall(`/sessions?user_id=${this.userId}`, {
        method: 'POST',
        body: JSON.stringify({
          session_id: (session.session_id || session.id).toString(),
          start_time: session.start_time,
          end_time: session.end_time,
          problems: session.problems || [],
          total_attempts: session.total_attempts || 0,
          correct_answers: session.correct_answers || 0,
          completed_problems: session.completed_problems || 0
        })
      });
    } catch (error) {
      console.error('Error saving session:', error);
      throw error;
    }
  }

  // Start a new training session (snake_case)
  startSession() {
    return {
      session_id: Date.now().toString(),
      start_time: new Date().toISOString(),
      end_time: null,
      problems: [],
      total_attempts: 0,
      correct_answers: 0,
      completed_problems: 0
    };
  }

  // End and save a training session
  async endSession(session) {
    session.end_time = new Date().toISOString();
    await this.saveSession(session);
    return session;
  }

  // Clear all data (for reset functionality)
  async clearAllData() {
    try {
      return await this.apiCall(`/stats/reset?user_id=${this.userId}`, {
        method: 'DELETE'
      });
    } catch (error) {
      console.error('Error clearing data:', error);
      throw error;
    }
  }

  // Export data for backup
  async exportData() {
    try {
      return await this.apiCall(`/export?user_id=${this.userId}`);
    } catch (error) {
      console.error('Error exporting data:', error);
      throw error;
    }
  }

  // Import data from backup (if we implement this endpoint)
  async importData(data) {
    try {
      return await this.apiCall(`/import?user_id=${this.userId}`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    } catch (error) {
      console.error('Error importing data:', error);
      throw error;
    }
  }

  // List available analysis datasets
  async getDatasets() {
    try {
      const data = await this.apiCall('/datasets');
      return data.datasets || [];
    } catch (error) {
      console.error('Error loading datasets:', error);
      throw error;
    }
  }

  // Get positions for a specific dataset
  async getDataset(datasetId) {
    try {
      const data = await this.apiCall(`/datasets/${encodeURIComponent(datasetId)}`);
      return Array.isArray(data) ? data : (data.positions || []);
    } catch (error) {
      console.error(`Error loading dataset ${datasetId}:`, error);
      throw error;
    }
  }

  // Health check to verify backend connectivity
  async healthCheck() {
    try {
      const response = await fetch(`${this.baseURL.replace('/api', '')}/`);
      return response.ok;
    } catch (error) {
      console.error('Backend health check failed:', error);
      return false;
    }
  }

  // Check if backend is available and switch to fallback if needed
  async checkBackendAvailability() {
    const isAvailable = await this.healthCheck();
    if (!isAvailable) {
      console.warn('Backend not available, falling back to localStorage');
      // Could implement localStorage fallback here
    }
    return isAvailable;
  }
}

export default ChessTrainingAPI;
