import React, { useState, useEffect, useRef } from "react";
import ChessboardTrainer from "./ChessboardTrainer";
import ChessTrainingAPI, { getProblemId } from "../utils/ChessTrainingAPI";

const MAX_NEW_PROBLEMS = 10;
const MAX_REVIEW_PROBLEMS = 50;

function SpacedRepetitionTrainer({ positions }) {
  // Filter state: 'all', 'blunder', 'mistake'
  const [errorTypeFilter, setErrorTypeFilter] = useState('all');
  const [currentPositions, setCurrentPositions] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [solved, setSolved] = useState([]);
  const [attempts, setAttempts] = useState([]); // Track attempts per position
  const [isLoading, setIsLoading] = useState(true);
  const [sessionStats, setSessionStats] = useState({
    studied: 0,
    correct: 0,
    newProblems: 0,
    reviewProblems: 0,
    autoRevealed: 0
  });
  const [sessionCompleteSummary, setSessionCompleteSummary] = useState(null);
  const [queueInfo, setQueueInfo] = useState({
    due: 0,
    new: 0,
    total: 0
  });
  const [isBackendAvailable, setIsBackendAvailable] = useState(true);
  const [showIntroduction, setShowIntroduction] = useState(true);
  const [autoRevealTriggered, setAutoRevealTriggered] = useState(false);
  
  const apiService = useRef(new ChessTrainingAPI());

  const MAX_ATTEMPTS = 3; // Auto-reveal after 3 failed attempts

  useEffect(() => {
    initializeSpacedRepetition();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, errorTypeFilter]);

  // Filter positions by error type
  const getFilteredPositions = () => {
    if (errorTypeFilter === 'all') return positions;
    return positions.filter(pos =>
      pos.error_type && pos.error_type.toLowerCase() === (errorTypeFilter === 'blunder' ? 'blunder' : 'mistake')
    );
  };

  // Build queue and counts using backend /api/spaced-repetition/queue as the single source of truth
  const buildQueueFromBackend = (filteredPositions, currentStats, queueData) => {
    const positionMap = new Map();
    for (const pos of filteredPositions) {
      const pid = getProblemId(pos);
      if (!positionMap.has(pid)) {
        positionMap.set(pid, pos);
      }
    }

    // Collect due positions in the exact priority order returned by backend
    const duePositions = [];
    const seenDueIds = new Set();
    const backendDue = Array.isArray(queueData?.due_problems) ? queueData.due_problems : [];
    for (const item of backendDue) {
      const pid = item.problem_id;
      if (positionMap.has(pid) && !seenDueIds.has(pid)) {
        duePositions.push(positionMap.get(pid));
        seenDueIds.add(pid);
      }
    }

    // Collect unseen ("new") positions in filteredPositions not in problem_stats
    const problemStats = currentStats?.problem_stats || {};
    const newPositions = [];
    const seenNewIds = new Set();
    for (const pos of filteredPositions) {
      const pid = getProblemId(pos);
      if (!problemStats[pid] && !seenDueIds.has(pid) && !seenNewIds.has(pid)) {
        newPositions.push(pos);
        seenNewIds.add(pid);
      }
    }

    const selectedDue = duePositions.slice(0, MAX_REVIEW_PROBLEMS);
    const selectedNew = newPositions.slice(0, MAX_NEW_PROBLEMS);

    // Keep highest-priority due problems first, followed by new problems
    const scheduledPositions = [...selectedDue, ...selectedNew];

    return {
      scheduledPositions,
      queueCounts: {
        due: duePositions.length,
        new: newPositions.length,
        total: filteredPositions.length
      }
    };
  };

  const initializeSpacedRepetition = async () => {
    setIsLoading(true);
    setSessionCompleteSummary(null);
    setCurrentIndex(0);
    setAutoRevealTriggered(false);
    
    const filteredPositions = getFilteredPositions();

    try {
      // Check backend availability
      const backendAvailable = await apiService.current.checkBackendAvailability();
      setIsBackendAvailable(backendAvailable);

      if (!backendAvailable) {
        // Graceful offline fallback
        const fallbackPositions = filteredPositions.slice(0, 20);
        setCurrentPositions(fallbackPositions);
        setSolved(new Array(fallbackPositions.length).fill(false));
        setAttempts(new Array(fallbackPositions.length).fill(0));
        setQueueInfo({
          due: 0,
          new: filteredPositions.length,
          total: filteredPositions.length
        });
        setIsLoading(false);
        return;
      }

      // Fetch stats and backend spaced-repetition queue in parallel
      const [currentStats, queueData] = await Promise.all([
        apiService.current.getStats(),
        apiService.current.getSpacedRepetitionQueue(200)
      ]);

      const { scheduledPositions, queueCounts } = buildQueueFromBackend(
        filteredPositions,
        currentStats,
        queueData
      );

      setQueueInfo(queueCounts);
      setCurrentPositions(scheduledPositions);
      setSolved(new Array(scheduledPositions.length).fill(false));
      setAttempts(new Array(scheduledPositions.length).fill(0));
      
    } catch (error) {
      console.error('Error initializing spaced repetition:', error);
      // Graceful offline fallback on error
      const fallbackPositions = filteredPositions.slice(0, 20);
      setCurrentPositions(fallbackPositions);
      setSolved(new Array(fallbackPositions.length).fill(false));
      setAttempts(new Array(fallbackPositions.length).fill(0));
      setQueueInfo({
        due: 0,
        new: filteredPositions.length,
        total: filteredPositions.length
      });
      setIsBackendAvailable(false);
    } finally {
      setIsLoading(false);
    }
  };

  const handleStartNextSession = () => {
    setSessionCompleteSummary(null);
    setSessionStats({
      studied: 0,
      correct: 0,
      newProblems: 0,
      reviewProblems: 0,
      autoRevealed: 0
    });
    setCurrentIndex(0);
    initializeSpacedRepetition();
  };

  const handlePositionComplete = async (wasCorrect, wasAutoRevealed = false) => {
    const nextStudied = sessionStats.studied + 1;
    const nextCorrect = sessionStats.correct + (wasCorrect ? 1 : 0);
    const nextAutoRevealed = sessionStats.autoRevealed + (wasAutoRevealed ? 1 : 0);

    // Update session stats
    setSessionStats(prev => ({
      ...prev,
      studied: prev.studied + 1,
      correct: prev.correct + (wasCorrect ? 1 : 0),
      autoRevealed: prev.autoRevealed + (wasAutoRevealed ? 1 : 0)
    }));

    // Store result in backend DB and refresh queue info from backend
    try {
      if (isBackendAvailable && currentPositions[currentIndex]) {
        const position = currentPositions[currentIndex];
        const problemId = getProblemId(position);
        const updatedStats = await apiService.current.recordAttempt(
          problemId,
          position,
          wasCorrect,
          (attempts[currentIndex] || 1)
        );
        const updatedQueue = await apiService.current.getSpacedRepetitionQueue(200);
        const { queueCounts } = buildQueueFromBackend(
          getFilteredPositions(),
          updatedStats,
          updatedQueue
        );
        setQueueInfo(queueCounts);
      }
    } catch (err) {
      console.error('Error recording spaced repetition attempt:', err);
    }

    // Reset auto-reveal state for next position
    setAutoRevealTriggered(false);

    // Move to next position after a delay
    setTimeout(() => {
      if (currentIndex < currentPositions.length - 1) {
        setCurrentIndex(prev => prev + 1);
      } else {
        // Session complete - show inline summary card
        setSessionCompleteSummary({
          studied: nextStudied,
          correct: nextCorrect,
          auto_revealed: nextAutoRevealed
        });
      }
    }, wasAutoRevealed ? 3000 : 1500); // Longer delay for auto-revealed to read solution
  };

  const handleIncorrectAttempt = () => {
    // Increment attempts for current position
    const newAttempts = [...attempts];
    newAttempts[currentIndex] = (newAttempts[currentIndex] || 0) + 1;
    setAttempts(newAttempts);
    
    // Check if we've reached the maximum attempts
    if (newAttempts[currentIndex] >= MAX_ATTEMPTS && !autoRevealTriggered) {
      setAutoRevealTriggered(true);
      
      // Auto-reveal the solution and mark as completed (but incorrect)
      setTimeout(() => {
        // Mark position as "solved" to trigger solution display
        const newSolved = [...solved];
        newSolved[currentIndex] = true;
        setSolved(newSolved);
        
        // Complete the position as incorrect but studied
        setTimeout(() => {
          handlePositionComplete(false, true);
        }, 4000); // Give time to see and understand the solution
        
      }, 1000); // Small delay before showing solution
    }
    
    return newAttempts[currentIndex];
  };

  if (isLoading) {
    return (
      <div style={{ textAlign: "center", padding: "50px" }}>
        <h2>Preparing Your Training Session...</h2>
        <div style={{ fontSize: "18px" }}>📚 Calculating spaced repetition schedule...</div>
      </div>
    );
  }

  if (sessionCompleteSummary) {
    const accuracy = sessionCompleteSummary.studied > 0
      ? Math.round((sessionCompleteSummary.correct / sessionCompleteSummary.studied) * 100)
      : 0;

    return (
      <div style={{ maxWidth: "600px", margin: "40px auto", padding: "20px" }}>
        <div style={{
          backgroundColor: "#e8f5e9",
          border: "1px solid #4caf50",
          borderRadius: "12px",
          padding: "30px",
          textAlign: "center",
          boxShadow: "0 2px 8px rgba(0, 0, 0, 0.08)"
        }}>
          <h2 style={{ margin: "0 0 10px 0", color: "#2e7d32" }}>
            🎉 Session Complete!
          </h2>
          <p style={{ margin: "0 0 24px 0", color: "#555", fontSize: "15px" }}>
            Great work! Here is a summary of your spaced repetition session.
          </p>

          <div style={{
            display: "flex",
            justifyContent: "space-around",
            flexWrap: "wrap",
            gap: "16px",
            marginBottom: "24px",
            backgroundColor: "#ffffff",
            borderRadius: "8px",
            padding: "16px",
            border: "1px solid #c8e6c9"
          }}>
            <div>
              <div style={{ fontSize: "26px", fontWeight: "bold", color: "#1976d2" }}>
                {sessionCompleteSummary.studied}
              </div>
              <div style={{ fontSize: "12px", color: "#666" }}>📖 Studied</div>
            </div>
            <div>
              <div style={{ fontSize: "26px", fontWeight: "bold", color: "#2e7d32" }}>
                {sessionCompleteSummary.correct}
              </div>
              <div style={{ fontSize: "12px", color: "#666" }}>✅ Correct</div>
            </div>
            <div>
              <div style={{ fontSize: "26px", fontWeight: "bold", color: "#7b1fa2" }}>
                {accuracy}%
              </div>
              <div style={{ fontSize: "12px", color: "#666" }}>🎯 Accuracy</div>
            </div>
            <div>
              <div style={{ fontSize: "26px", fontWeight: "bold", color: "#f57c00" }}>
                {sessionCompleteSummary.auto_revealed}
              </div>
              <div style={{ fontSize: "12px", color: "#666" }}>🔍 Auto-revealed</div>
            </div>
          </div>

          <button
            onClick={handleStartNextSession}
            style={{
              padding: "12px 24px",
              backgroundColor: "#2e7d32",
              color: "white",
              border: "none",
              borderRadius: "6px",
              cursor: "pointer",
              fontSize: "16px",
              fontWeight: 600
            }}
          >
            🔄 Start Next Session
          </button>
        </div>
      </div>
    );
  }

  if (currentPositions.length === 0) {
    return (
      <div style={{ textAlign: "center", padding: "50px" }}>
        <h2>🎉 All Caught Up!</h2>
        <p>No positions are due for review right now.</p>
        <div style={{ marginTop: "20px" }}>
          <button 
            onClick={initializeSpacedRepetition}
            style={{
              padding: "10px 20px",
              backgroundColor: "#28a745",
              color: "white",
              border: "none",
              borderRadius: "6px",
              cursor: "pointer",
              fontSize: "16px"
            }}
          >
            🔄 Check for New Problems
          </button>
        </div>
      </div>
    );
  }

  // Helper to get current position's metadata
  const currentPosition = currentPositions[currentIndex] || {};
  const gameDate = currentPosition.game_date || currentPosition.date_played || '';
  const playerName = currentPosition.player_name || currentPosition.username || '';

  return (
    <div style={{ maxWidth: "800px", margin: "0 auto", padding: "20px" }}>
      {/* Filter Bar */}
      <div style={{ marginBottom: "18px", display: "flex", gap: "10px", alignItems: "center" }}>
        <span style={{ fontWeight: 500 }}>Show:</span>
        <button
          onClick={() => setErrorTypeFilter('all')}
          style={{
            backgroundColor: errorTypeFilter === 'all' ? '#1976d2' : '#e3f2fd',
            color: errorTypeFilter === 'all' ? 'white' : '#1976d2',
            border: '1px solid #1976d2',
            borderRadius: '4px',
            padding: '6px 14px',
            cursor: 'pointer',
            fontWeight: errorTypeFilter === 'all' ? 600 : 400
          }}
        >
          All
        </button>
        <button
          onClick={() => setErrorTypeFilter('blunder')}
          style={{
            backgroundColor: errorTypeFilter === 'blunder' ? '#d32f2f' : '#ffebee',
            color: errorTypeFilter === 'blunder' ? 'white' : '#d32f2f',
            border: '1px solid #d32f2f',
            borderRadius: '4px',
            padding: '6px 14px',
            cursor: 'pointer',
            fontWeight: errorTypeFilter === 'blunder' ? 600 : 400
          }}
        >
          Blunders
        </button>
        <button
          onClick={() => setErrorTypeFilter('mistake')}
          style={{
            backgroundColor: errorTypeFilter === 'mistake' ? '#fbc02d' : '#fffde7',
            color: errorTypeFilter === 'mistake' ? '#fff' : '#fbc02d',
            border: '1px solid #fbc02d',
            borderRadius: '4px',
            padding: '6px 14px',
            cursor: 'pointer',
            fontWeight: errorTypeFilter === 'mistake' ? 600 : 400
          }}
        >
          Mistakes
        </button>
      </div>

      {/* Introduction Card */}
      {showIntroduction && (
        <div style={{
          backgroundColor: "#e8f5e8",
          padding: "20px",
          borderRadius: "12px",
          marginBottom: "20px",
          border: "1px solid #4caf50"
        }}>
          <h3 style={{ margin: "0 0 15px 0", color: "#2e7d32" }}>
            🧠 Welcome to Spaced Repetition Training!
          </h3>
          <p style={{ margin: "0 0 10px 0", fontSize: "14px", lineHeight: "1.5" }}>
            This training mode uses the <strong>spaced repetition algorithm</strong> (similar to Anki flashcards) 
            to help you learn chess positions more effectively:
          </p>
          <ul style={{ margin: "0 0 15px 20px", fontSize: "14px", lineHeight: "1.5" }}>
            <li><strong>New positions</strong> appear frequently until you solve them correctly</li>
            <li><strong>Correctly solved positions</strong> appear less often over time</li>
            <li><strong>Difficult positions</strong> (ones you get wrong) appear more frequently</li>
            <li><strong>Auto-reveal</strong>: After 3 failed attempts, the solution is shown automatically</li>
            <li><strong>Mastered positions</strong> may not appear for weeks or months</li>
          </ul>
          <p style={{ margin: "0 0 15px 0", fontSize: "14px", fontStyle: "italic", color: "#666" }}>
            This method maximizes learning efficiency by focusing your time on positions you need to practice most.
          </p>
          <button
            onClick={() => setShowIntroduction(false)}
            style={{
              padding: "8px 16px",
              backgroundColor: "#4caf50",
              color: "white",
              border: "none",
              borderRadius: "4px",
              cursor: "pointer",
              fontSize: "14px"
            }}
          >
            Got it! Start Training 🚀
          </button>
        </div>
      )}

      {/* Spaced Repetition Header */}
      <div style={{
        backgroundColor: "#e3f2fd",
        padding: "20px",
        borderRadius: "12px",
        marginBottom: "20px",
        border: "1px solid #2196f3"
      }}>
        <h2 style={{ margin: "0 0 15px 0", color: "#1976d2" }}>
          🧠 Spaced Repetition Training
        </h2>

        {/* Game Metadata Header */}
        {(gameDate || playerName) && (
          <div style={{
            background: '#f5f5f5',
            borderRadius: '8px',
            padding: '10px 16px',
            marginBottom: '12px',
            fontSize: '15px',
            color: '#333',
            fontWeight: 500
          }}>
            {gameDate && (
              <span style={{ marginRight: 18 }}>🗓️ <b>Date:</b> {gameDate}</span>
            )}
            {playerName && (
              <span>👤 <b>Player:</b> {playerName}</span>
            )}
          </div>
        )}

        {/* Queue Information */}
        <div style={{ 
          display: "flex", 
          justifyContent: "space-around", 
          marginBottom: "15px",
          flexWrap: "wrap",
          gap: "10px"
        }}>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: "24px", fontWeight: "bold", color: "#d32f2f" }}>
              {queueInfo.due}
            </div>
            <div style={{ fontSize: "12px", color: "#666" }}>Due for Review</div>
          </div>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: "24px", fontWeight: "bold", color: "#2e7d32" }}>
              {queueInfo.new}
            </div>
            <div style={{ fontSize: "12px", color: "#666" }}>New Problems</div>
          </div>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: "24px", fontWeight: "bold", color: "#1976d2" }}>
              {currentIndex + 1}/{currentPositions.length}
            </div>
            <div style={{ fontSize: "12px", color: "#666" }}>Session Progress</div>
          </div>
        </div>

        {/* Session Stats */}
        <div style={{
          display: "flex",
          justifyContent: "center",
          gap: "20px",
          fontSize: "14px",
          color: "#666",
          flexWrap: "wrap"
        }}>
          <span>📖 Studied: {sessionStats.studied}</span>
          <span>✅ Correct: {sessionStats.correct}</span>
          <span>📊 Accuracy: {sessionStats.studied > 0 ? Math.round((sessionStats.correct / sessionStats.studied) * 100) : 0}%</span>
          {sessionStats.autoRevealed > 0 && (
            <span style={{ color: "#ff9800" }}>🔍 Auto-revealed: {sessionStats.autoRevealed}</span>
          )}
        </div>

        {/* Backend Status */}
        <div style={{
          marginTop: "10px",
          textAlign: "center",
          fontSize: "12px",
          color: isBackendAvailable ? "#2e7d32" : "#d32f2f"
        }}>
          {isBackendAvailable ? "🟢 Spaced repetition active" : "🔴 Showing random selection (backend offline)"}
        </div>
      </div>

      {/* Enhanced Chessboard Trainer */}
      <SpacedRepetitionChessboard
        positions={currentPositions}
        initialIndex={currentIndex}
        solved={solved}
        setSolved={setSolved}
        attempts={attempts}
        onPositionComplete={handlePositionComplete}
        onIncorrectAttempt={handleIncorrectAttempt}
        autoRevealTriggered={autoRevealTriggered}
        maxAttempts={MAX_ATTEMPTS}
        isSpacedRepetition={true}
      />
    </div>
  );
}

// Enhanced ChessboardTrainer for spaced repetition
function SpacedRepetitionChessboard({ 
  positions, 
  initialIndex, 
  solved, 
  setSolved, 
  attempts,
  onPositionComplete, 
  onIncorrectAttempt,
  autoRevealTriggered,
  maxAttempts,
  isSpacedRepetition 
}) {
  const [previousSolvedState, setPreviousSolvedState] = useState(false);
  const [showAutoRevealMessage, setShowAutoRevealMessage] = useState(false);
  
  // Monitor when a position gets solved
  useEffect(() => {
    const currentSolved = solved[initialIndex];
    if (currentSolved && !previousSolvedState) {
      // Position was just solved
      if (autoRevealTriggered) {
        setShowAutoRevealMessage(true);
        // Don't auto-advance for auto-revealed - let the parent handle timing
      } else {
        // Normal solve - advance after showing success
        setTimeout(() => {
          onPositionComplete(true, false);
        }, 2000);
      }
    }
    setPreviousSolvedState(currentSolved);
  }, [solved, initialIndex, previousSolvedState, onPositionComplete, autoRevealTriggered]);

  // Reset auto-reveal message when position changes
  useEffect(() => {
    setShowAutoRevealMessage(false);
  }, [initialIndex]);

  const currentAttempts = attempts[initialIndex] || 0;
  const remainingAttempts = Math.max(0, maxAttempts - currentAttempts);

  return (
    <div>
      {isSpacedRepetition && (
        <div style={{
          backgroundColor: "#fff3e0",
          padding: "10px",
          borderRadius: "6px",
          marginBottom: "15px",
          textAlign: "center",
          fontSize: "14px",
          color: "#ef6c00"
        }}>
          💡 This position was selected based on your learning progress and spaced repetition algorithm
          
          {/* Attempt counter */}
          <div style={{ marginTop: "8px", fontSize: "12px", color: "#666" }}>
            {currentAttempts > 0 && (
              <span>
                Attempts: {currentAttempts}/{maxAttempts}
                {remainingAttempts > 0 && (
                  <span style={{ color: remainingAttempts === 1 ? "#d32f2f" : "#666" }}>
                    {" "}• {remainingAttempts} remaining before auto-reveal
                  </span>
                )}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Auto-reveal message */}
      {showAutoRevealMessage && (
        <div style={{
          backgroundColor: "#ffebee",
          padding: "15px",
          borderRadius: "8px",
          marginBottom: "15px",
          textAlign: "center",
          border: "1px solid #f44336",
          color: "#c62828"
        }}>
          <div style={{ fontSize: "16px", fontWeight: "bold", marginBottom: "8px" }}>
            🔍 Solution Auto-Revealed
          </div>
          <div style={{ fontSize: "14px" }}>
            After {maxAttempts} attempts, the correct move is being shown. 
            Study it carefully to improve next time!
          </div>
        </div>
      )}
      
      <ChessboardTrainer
        positions={positions}
        initialIndex={initialIndex}
        solved={solved}
        setSolved={setSolved}
        onIncorrectAttempt={onIncorrectAttempt}
        showSolutionOverride={autoRevealTriggered}
        recordAttempts={false}
      />
      
      {isSpacedRepetition && (
        <div style={{
          marginTop: "15px",
          textAlign: "center",
          display: "flex",
          gap: "10px",
          justifyContent: "center",
          flexWrap: "wrap"
        }}>
          <button
            onClick={() => onPositionComplete(false, false)}
            disabled={autoRevealTriggered}
            style={{
              padding: "8px 16px",
              backgroundColor: autoRevealTriggered ? "#ccc" : "#ff9800",
              color: "white",
              border: "none",
              borderRadius: "4px",
              cursor: autoRevealTriggered ? "not-allowed" : "pointer",
              fontSize: "14px"
            }}
          >
            ⏭️ Skip Position
          </button>
          
          <button
            onClick={() => onPositionComplete(true, false)}
            disabled={autoRevealTriggered}
            style={{
              padding: "8px 16px",
              backgroundColor: autoRevealTriggered ? "#ccc" : "#4caf50",
              color: "white",
              border: "none",
              borderRadius: "4px",
              cursor: autoRevealTriggered ? "not-allowed" : "pointer",
              fontSize: "14px"
            }}
          >
            ✅ Mark as Correct
          </button>

          {autoRevealTriggered && (
            <button
              onClick={() => onPositionComplete(false, true)}
              style={{
                padding: "8px 16px",
                backgroundColor: "#2196f3",
                color: "white",
                border: "none",
                borderRadius: "4px",
                cursor: "pointer",
                fontSize: "14px"
              }}
            >
              📚 Continue to Next
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default SpacedRepetitionTrainer;
