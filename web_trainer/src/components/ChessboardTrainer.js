import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { Chessboard } from "react-chessboard";
import { Chess } from "chess.js";
import ChessTrainingAPI, { getProblemId } from "../utils/ChessTrainingAPI";

// Helper function to get the position before the player's move
const getPositionBeforeMove = (position) => {
  if (!position) return "start";

  // Prefer exact fen_before saved by the analyzer
  if (position.fen_before) {
    return position.fen_before;
  }

  if (!position.fen || !position.player_move) return "start";

  // Legacy fallback for analysis JSONs that only stored FEN after the move
  return reversePlayerMove(position);
};

// Helper function to manually reverse a move
const reversePlayerMove = (position) => {
  try {
    // Start with the position after the move
    const chess = new Chess(position.fen);

    // Parse the player move (UCI format: e2e4)
    const move = position.player_move;
    if (!move || move.length < 4) return position.fen;

    const fromSquare = move.substring(0, 2);
    const toSquare = move.substring(2, 4);

    // Get what piece is currently on the destination square
    const piece = chess.get(toSquare);
    if (!piece) {
      console.warn("No piece found on destination square, using original position");
      return position.fen;
    }

    // Remove the piece from the destination
    chess.remove(toSquare);

    // Put the piece back on the source square
    chess.put(piece, fromSquare);

    // Switch the turn to the player who should be moving
    // If the position says player_color is 'black', then it should be black's turn
    const fenParts = chess.fen().split(' ');
    fenParts[1] = position.player_color === 'black' ? 'b' : 'w';

    // Also need to adjust move numbers if it was black's move
    if (position.player_color === 'black') {
      const moveNumber = parseInt(fenParts[5], 10);
      fenParts[5] = Math.max(1, moveNumber - 1).toString();
    }

    const correctedFen = fenParts.join(' ');

    return correctedFen;

  } catch (error) {
    console.error("Error reversing move manually:", error);
    return position.fen;
  }
};

// Check whether moving from sourceSquare to targetSquare is a legal pawn promotion
const isLegalPromotionMove = (chess, sourceSquare, targetSquare) => {
  const piece = chess.get(sourceSquare);
  if (!piece || piece.type !== 'p') return false;
  const isPromotionRank =
    (piece.color === 'w' && targetSquare[1] === '8') ||
    (piece.color === 'b' && targetSquare[1] === '1');
  if (!isPromotionRank) return false;

  const legalMoves = chess.moves({ square: sourceSquare, verbose: true });
  return legalMoves.some((m) => m.to === targetSquare && (m.flags.includes('p') || Boolean(m.promotion)));
};

function ChessboardTrainer({
  positions,
  initialIndex = 0,
  solved,
  setSolved,
  onIncorrectAttempt,
  showSolutionOverride = false,
  recordAttempts = true
}) {
  const [current, setCurrent] = useState(initialIndex);
  const [feedback, setFeedback] = useState("");
  const [attempts, setAttempts] = useState(() => Array(positions.length).fill(0));
  const [boardFen, setBoardFen] = useState(() => {
    const pos = positions[initialIndex];
    return pos ? getPositionBeforeMove(pos) : "start";
  });
  const [showHint, setShowHint] = useState(false);
  const [showSolution, setShowSolution] = useState(false);
  const [showPlayerMove, setShowPlayerMove] = useState(false);
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [legalMoveSquares, setLegalMoveSquares] = useState({});
  const [pendingPromotion, setPendingPromotion] = useState(null);
  const [pvStep, setPvStep] = useState(0);
  const [currentSession, setCurrentSession] = useState(null);
  const [stats, setStats] = useState({
    total_problems: 0,
    total_correct: 0,
    total_attempts: 0,
    success_rate: 0,
    streak: 0,
    best_streak: 0,
    last_update: new Date().toISOString(),
    problem_stats: {},
    category_stats: {},
    daily_stats: {}
  });
  const [isBackendAvailable, setIsBackendAvailable] = useState(true);
  const chessRef = useRef();
  const apiService = useRef(new ChessTrainingAPI());

  const pos = positions[current];

  // Initialize session and stats on component mount
  useEffect(() => {
    const initializeStats = async () => {
      try {
        // Check backend availability
        const backendAvailable = await apiService.current.checkBackendAvailability();
        setIsBackendAvailable(backendAvailable);

        if (backendAvailable) {
          // Initialize session and load stats from backend
          const session = apiService.current.startSession();
          setCurrentSession(session);

          const currentStats = await apiService.current.getStats();
          setStats(currentStats);
        } else {
          // Fallback to default stats if backend unavailable
          const session = apiService.current.startSession();
          setCurrentSession(session);
          setStats(apiService.current.getDefaultStats());
        }
      } catch (error) {
        console.error('Error initializing stats:', error);
        // Fallback to default stats
        const session = apiService.current.startSession();
        setCurrentSession(session);
        setStats(apiService.current.getDefaultStats());
        setIsBackendAvailable(false);
      }
    };

    initializeStats();
  }, []);

  // Update when initialIndex changes (from external navigation)
  useEffect(() => {
    setCurrent(initialIndex);
    setShowHint(false);
    setShowSolution(false);
  }, [initialIndex]);

  // Reset board when changing problem
  useEffect(() => {
    if (pos && (pos.fen_before || pos.fen)) {
      const beforeMoveFen = getPositionBeforeMove(pos);

      chessRef.current = new Chess(beforeMoveFen);
      setBoardFen(beforeMoveFen);
    } else {
      chessRef.current = new Chess();
      setBoardFen("start");
    }
    setFeedback("");
    setShowHint(false);
    setShowSolution(false);
    setShowPlayerMove(false);
    setSelectedSquare(null);
    setLegalMoveSquares({});
    setPendingPromotion(null);
    setPvStep(0);
  }, [current, pos]);

  const clearSelection = useCallback(() => {
    setSelectedSquare(null);
    setLegalMoveSquares({});
  }, []);

  const resetPosition = useCallback(() => {
    if (!pos) return;
    const beforeMoveFen = getPositionBeforeMove(pos);
    chessRef.current = new Chess(beforeMoveFen);
    setBoardFen(beforeMoveFen);
    setFeedback("");
    clearSelection();
    setPendingPromotion(null);
    setPvStep(0);
  }, [pos, clearSelection]);

  const next = useCallback(() => {
    setCurrent((c) => Math.min(positions.length - 1, c + 1));
  }, [positions.length]);

  const prev = useCallback(() => {
    setCurrent((c) => Math.max(0, c - 1));
  }, []);

  // Keyboard shortcuts: H (Hint), S (Solution), R (Reset), Left/Right arrows (Prev/Next)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      const tagName = target && target.tagName ? target.tagName.toUpperCase() : "";
      if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT" || (target && target.isContentEditable)) {
        return;
      }

      if (e.key === "h" || e.key === "H") {
        setShowHint((prevVal) => !prevVal);
      } else if (e.key === "s" || e.key === "S") {
        setShowSolution((prevVal) => !prevVal);
      } else if (e.key === "r" || e.key === "R") {
        resetPosition();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        prev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        next();
      } else if (e.key === "Escape") {
        setPendingPromotion(null);
        clearSelection();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [resetPosition, prev, next, clearSelection]);

  // Step through PV continuation line up to targetPly (0 = starting position before best move)
  const stepToPvPly = useCallback((targetPly) => {
    if (!pos || !Array.isArray(pos.best_line_uci) || pos.best_line_uci.length === 0) return;
    const clampedPly = Math.max(0, Math.min(pos.best_line_uci.length, targetPly));
    const beforeMoveFen = getPositionBeforeMove(pos);
    const replayChess = new Chess(beforeMoveFen);

    let appliedPly = 0;
    for (let i = 0; i < clampedPly; i++) {
      const uci = pos.best_line_uci[i];
      if (!uci || uci.length < 4) break;
      const from = uci.substring(0, 2);
      const to = uci.substring(2, 4);
      const promotion = uci.length >= 5 ? uci.substring(4, 5) : undefined;
      try {
        const played = replayChess.move(promotion ? { from, to, promotion } : { from, to });
        if (!played) break;
        appliedPly += 1;
      } catch (error) {
        console.error("Error replaying PV move:", uci, error);
        break;
      }
    }

    setBoardFen(replayChess.fen());
    setPvStep(appliedPly);
    clearSelection();
    setPendingPromotion(null);
  }, [pos, clearSelection]);

  // Shared move execution helper used by both drag-and-drop and click-to-move
  const executeMove = useCallback((sourceSquare, targetSquare, promotionPiece = null) => {
    if (!pos) return false;
    if (!chessRef.current) {
      console.error("Chess instance not initialized");
      return false;
    }

    // Ensure the chess instance is in the correct position
    const expectedFen = getPositionBeforeMove(pos);
    if (chessRef.current.fen() !== expectedFen) {
      console.warn("Board state mismatch, resetting to correct position");
      chessRef.current = new Chess(expectedFen);
      setBoardFen(expectedFen);
    }

    const chess = chessRef.current;

    const piece = chess.get(sourceSquare);
    const needsPromotion = piece && piece.type === 'p' &&
      ((piece.color === 'w' && targetSquare[1] === '8') ||
       (piece.color === 'b' && targetSquare[1] === '1'));

    let move;
    try {
      if (needsPromotion) {
        move = chess.move({ from: sourceSquare, to: targetSquare, promotion: promotionPiece || 'q' });
      } else {
        move = chess.move({ from: sourceSquare, to: targetSquare });
      }
    } catch (error) {
      console.error("Error making move:", error);
      move = null;
    }

    if (!move) {
      console.error(`Invalid move: ${sourceSquare} to ${targetSquare}`);
      setFeedback("❌ Invalid move. Please try again.");
      return false;
    }

    setBoardFen(chess.fen());
    clearSelection();

    // Update attempts count
    const newAttempts = [...attempts];
    newAttempts[current] = (newAttempts[current] || 0) + 1;
    setAttempts(newAttempts);
    const currentAttempts = newAttempts[current];

    // Compare with best_move and acceptable_moves (in UCI format, including promotion piece if applicable)
    const userUci = needsPromotion
      ? `${sourceSquare}${targetSquare}${move.promotion || promotionPiece || 'q'}`
      : `${sourceSquare}${targetSquare}`;
    const hasAcceptableMoves = Array.isArray(pos.acceptable_moves) && pos.acceptable_moves.length > 0;
    const isBestMove = userUci === pos.best_move;
    const isCorrect = isBestMove || (hasAcceptableMoves && pos.acceptable_moves.includes(userUci));
    const problemId = getProblemId(pos);

    if (isCorrect) {
      if (isBestMove) {
        setFeedback("✅ Excellent! You found the best move!");
      } else {
        setFeedback(`✅ Great move! That's an equally strong alternative (engine #1: ${pos.best_move_san || pos.best_move}).`);
      }
      setSolved((s) => {
        const copy = [...s];
        copy[current] = true;
        return copy;
      });

      if (Array.isArray(pos.best_line_uci) && pos.best_line_uci.length > 0 && userUci === pos.best_line_uci[0]) {
        setPvStep(1);
      } else {
        setPvStep(0);
      }

      // Record successful attempt (skip if parent handles recording, e.g. SpacedRepetitionTrainer)
      if (recordAttempts && isBackendAvailable) {
        apiService.current.recordAttempt(problemId, pos, true, currentAttempts)
          .then((updatedStats) => setStats(updatedStats))
          .catch((error) => {
            console.error('Error recording successful attempt:', error);
            setIsBackendAvailable(false);
          });
      }

      // Update session
      if (currentSession) {
        currentSession.correct_answers++;
        currentSession.total_attempts++;
        if (currentAttempts === 1) {
          currentSession.completed_problems++;
        }
        currentSession.problems.push({
          problem_id: problemId,
          attempts: currentAttempts,
          solved: true,
          move: userUci,
          timestamp: new Date().toISOString()
        });
      }
    } else {
      const evalLoss = (pos.eval_before_move_cp != null && pos.eval_after_move_cp != null)
        ? pos.eval_before_move_cp - pos.eval_after_move_cp
        : 0;

      // Different feedback for spaced repetition vs regular practice
      if (onIncorrectAttempt) {
        // Spaced repetition mode - don't reveal the answer
        setFeedback("❌ Not the best move. Try again or the solution will be revealed after 3 attempts.");
      } else {
        // Regular practice mode - show the answer
        const bestMoveDisplay = pos.best_move_san ? `${pos.best_move_san} (${pos.best_move})` : pos.best_move;
        setFeedback(`❌ Not the best move. The best move was: ${bestMoveDisplay} (saves ${Math.abs(evalLoss)} centipawns)`);
      }

      // Record failed attempt (skip if parent handles recording, e.g. SpacedRepetitionTrainer)
      if (recordAttempts && isBackendAvailable) {
        apiService.current.recordAttempt(problemId, pos, false, currentAttempts)
          .then((updatedStats) => setStats(updatedStats))
          .catch((error) => {
            console.error('Error recording failed attempt:', error);
            setIsBackendAvailable(false);
          });
      }

      // Update session
      if (currentSession) {
        currentSession.total_attempts++;
        currentSession.problems.push({
          problem_id: problemId,
          attempts: currentAttempts,
          solved: false,
          move: userUci,
          timestamp: new Date().toISOString()
        });
      }

      // Callback for spaced repetition attempt tracking
      if (onIncorrectAttempt) {
        onIncorrectAttempt();
      }
    }

    return true;
  }, [
    pos,
    attempts,
    current,
    setSolved,
    recordAttempts,
    isBackendAvailable,
    currentSession,
    onIncorrectAttempt,
    clearSelection
  ]);

  // Compute custom square highlights for click-to-move and pending promotion
  const customSquareStyles = useMemo(() => {
    const styles = { ...legalMoveSquares };
    if (selectedSquare) {
      styles[selectedSquare] = { backgroundColor: "rgba(255, 255, 0, 0.4)" };
    }
    if (pendingPromotion) {
      styles[pendingPromotion.from] = { backgroundColor: "rgba(255, 193, 7, 0.45)" };
      styles[pendingPromotion.to] = { backgroundColor: "rgba(255, 193, 7, 0.65)" };
    }
    return styles;
  }, [legalMoveSquares, selectedSquare, pendingPromotion]);

  // Return early if no position is available - AFTER all hooks
  if (!pos) {
    return (
      <div style={{textAlign: "center", padding: "20px"}}>
        <h2>No training positions available</h2>
        <p>Please make sure training data is loaded properly.</p>
      </div>
    );
  }

  // Helper function to get piece name
  const getPieceName = (square) => {
    if (!chessRef.current) return "";
    const piece = chessRef.current.get(square);
    if (!piece) return "";
    const names = {
      'p': 'pawn', 'r': 'rook', 'n': 'knight',
      'b': 'bishop', 'q': 'queen', 'k': 'king'
    };
    return names[piece.type] || "";
  };

  const getHint = () => {
    if (!pos.best_move || pos.best_move.length < 4) return "Look for the best move in this position.";

    const fromSquare = pos.best_move.substring(0, 2);
    const pieceName = getPieceName(fromSquare);

    return `Try moving your ${pieceName} from ${fromSquare}.`;
  };

  const selectSquareForMove = (square, chess) => {
    const moves = chess.moves({ square, verbose: true });
    const nextStyles = {};
    moves.forEach((m) => {
      const isCapture = Boolean(chess.get(m.to)) || m.flags.includes('e');
      nextStyles[m.to] = isCapture
        ? {
            background: "radial-gradient(transparent 0%, transparent 70%, rgba(20, 120, 40, 0.5) 74%, rgba(20, 120, 40, 0.5) 100%)"
          }
        : {
            background: "radial-gradient(circle, rgba(20, 120, 40, 0.45) 22%, transparent 25%)"
          };
    });
    setSelectedSquare(square);
    setLegalMoveSquares(nextStyles);
  };

  const handleSquareClick = (square) => {
    if (solved[current] || pendingPromotion) return;

    const expectedFen = getPositionBeforeMove(pos);
    if (!chessRef.current || chessRef.current.fen() !== expectedFen) {
      chessRef.current = new Chess(expectedFen);
      setBoardFen(expectedFen);
    }

    const chess = chessRef.current;
    const clickedPiece = chess.get(square);

    if (selectedSquare) {
      if (square === selectedSquare) {
        clearSelection();
        return;
      }

      if (legalMoveSquares[square]) {
        const movingPiece = chess.get(selectedSquare);
        if (isLegalPromotionMove(chess, selectedSquare, square)) {
          setPendingPromotion({
            from: selectedSquare,
            to: square,
            color: movingPiece.color
          });
          clearSelection();
          return;
        }
        executeMove(selectedSquare, square);
        return;
      }

      if (clickedPiece && clickedPiece.color === chess.turn()) {
        selectSquareForMove(square, chess);
        return;
      }

      clearSelection();
      return;
    }

    if (clickedPiece && clickedPiece.color === chess.turn()) {
      selectSquareForMove(square, chess);
    } else {
      clearSelection();
    }
  };

  const handlePieceDrop = (sourceSquare, targetSquare) => {
    if (solved[current] || pendingPromotion) return false;

    const expectedFen = getPositionBeforeMove(pos);
    if (!chessRef.current || chessRef.current.fen() !== expectedFen) {
      chessRef.current = new Chess(expectedFen);
      setBoardFen(expectedFen);
    }

    const chess = chessRef.current;
    clearSelection();

    if (isLegalPromotionMove(chess, sourceSquare, targetSquare)) {
      const piece = chess.get(sourceSquare);
      setPendingPromotion({
        from: sourceSquare,
        to: targetSquare,
        color: piece.color
      });
      return false;
    }

    return executeMove(sourceSquare, targetSquare);
  };

  const handlePromotionChoice = (chosenPiece) => {
    if (!pendingPromotion) return;
    const { from, to } = pendingPromotion;
    setPendingPromotion(null);
    executeMove(from, to, chosenPiece);
  };

  const hasPvLine = Array.isArray(pos.best_line_uci) && pos.best_line_uci.length > 0;
  const canShowPvStepper = hasPvLine && (solved[current] || showSolution || showSolutionOverride);
  const hasGameUrl = typeof pos.game_url === 'string' && pos.game_url.startsWith('http');

  const renderPvStepper = () => {
    const pvUci = pos.best_line_uci;
    const pvSan = Array.isArray(pos.best_line_san) ? pos.best_line_san : [];

    return (
      <div style={{ marginTop: "8px", paddingTop: "8px", borderTop: "1px solid rgba(0, 0, 0, 0.12)" }}>
        <div style={{ fontSize: "13px", fontWeight: "bold", marginBottom: "6px" }}>
          Continuation ({pvStep} / {pvUci.length}):
        </div>
        <div style={{ display: "flex", justifyContent: "center", gap: "6px", marginBottom: "8px" }}>
          <button
            type="button"
            onClick={() => stepToPvPly(0)}
            disabled={pvStep === 0}
            title="Start position"
            style={{
              padding: "4px 8px",
              fontSize: "13px",
              cursor: pvStep === 0 ? "not-allowed" : "pointer",
              borderRadius: "4px",
              border: "1px solid #ccc",
              backgroundColor: "#fff"
            }}
          >
            ⏮
          </button>
          <button
            type="button"
            onClick={() => stepToPvPly(pvStep - 1)}
            disabled={pvStep === 0}
            title="Previous move"
            style={{
              padding: "4px 8px",
              fontSize: "13px",
              cursor: pvStep === 0 ? "not-allowed" : "pointer",
              borderRadius: "4px",
              border: "1px solid #ccc",
              backgroundColor: "#fff"
            }}
          >
            ◀
          </button>
          <button
            type="button"
            onClick={() => stepToPvPly(pvStep + 1)}
            disabled={pvStep >= pvUci.length}
            title="Next move"
            style={{
              padding: "4px 8px",
              fontSize: "13px",
              cursor: pvStep >= pvUci.length ? "not-allowed" : "pointer",
              borderRadius: "4px",
              border: "1px solid #ccc",
              backgroundColor: "#fff"
            }}
          >
            ▶
          </button>
          <button
            type="button"
            onClick={() => stepToPvPly(pvUci.length)}
            disabled={pvStep >= pvUci.length}
            title="End of line"
            style={{
              padding: "4px 8px",
              fontSize: "13px",
              cursor: pvStep >= pvUci.length ? "not-allowed" : "pointer",
              borderRadius: "4px",
              border: "1px solid #ccc",
              backgroundColor: "#fff"
            }}
          >
            ⏭
          </button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "4px" }}>
          {pvUci.map((uci, idx) => {
            const label = pvSan[idx] || uci;
            const isActive = pvStep === idx + 1;
            return (
              <button
                key={`${uci}-${idx}`}
                type="button"
                onClick={() => stepToPvPly(idx + 1)}
                style={{
                  padding: "3px 7px",
                  fontSize: "12px",
                  fontFamily: "monospace",
                  borderRadius: "12px",
                  border: isActive ? "1px solid #0056b3" : "1px solid rgba(0,0,0,0.2)",
                  backgroundColor: isActive ? "#007bff" : "#ffffff",
                  color: isActive ? "#ffffff" : "#212529",
                  fontWeight: isActive ? "bold" : "normal",
                  cursor: "pointer"
                }}
              >
                {idx + 1}. {label}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const promotionOptions = [
    { key: 'q', label: 'Queen', symbol: pendingPromotion && pendingPromotion.color === 'b' ? '♛' : '♕' },
    { key: 'r', label: 'Rook', symbol: pendingPromotion && pendingPromotion.color === 'b' ? '♜' : '♖' },
    { key: 'b', label: 'Bishop', symbol: pendingPromotion && pendingPromotion.color === 'b' ? '♝' : '♗' },
    { key: 'n', label: 'Knight', symbol: pendingPromotion && pendingPromotion.color === 'b' ? '♞' : '♘' }
  ];

  return (
    <div>
      <h2>Problem {current + 1} / {positions.length}</h2>
      <div style={{marginBottom: 15, padding: 10, backgroundColor: "#f5f5f5", borderRadius: 5}}>
        <div>
          <b>Move:</b> {pos.move_number} | <b>Playing as:</b> {pos.player_color} | <b>Error Type:</b> {pos.error_type}
          {hasGameUrl && (
            <>
              {" | "}
              <a
                href={pos.game_url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "#007bff", textDecoration: "none", fontWeight: "bold" }}
              >
                🔗 View Game
              </a>
            </>
          )}
        </div>
        {(pos.opponent_name || pos.opening) && (
          <div style={{marginTop: 4, fontSize: "13px", color: "#555"}}>
            {pos.opponent_name && (
              <span><b>Opponent:</b> {pos.opponent_name}</span>
            )}
            {pos.opponent_name && pos.opening && " | "}
            {pos.opening && (
              <span><b>Opening:</b> {pos.opening}</span>
            )}
          </div>
        )}
        <div style={{marginTop: 5, fontSize: "14px", color: "#666"}}>
          Find the best move in this position.
          {showPlayerMove && (
            <span style={{color: "#dc3545", fontWeight: "bold"}}> Your move was: <code>{pos.player_move_san ? `${pos.player_move_san} (${pos.player_move})` : pos.player_move}</code></span>
          )}
        </div>
      </div>

      <div style={{ width: 400, margin: "auto" }}>
        <Chessboard
          position={boardFen}
          boardWidth={400}
          id={"trainer-board-" + current}
          boardOrientation={pos.player_color}
          arePiecesDraggable={!solved[current] && !pendingPromotion}
          customSquareStyles={customSquareStyles}
          onSquareClick={handleSquareClick}
          customArrowColor="rgba(255, 0, 0, 0.8)"
          customArrows={[
            // Red arrow for player's move
            ...(showPlayerMove && pos.player_move && pos.player_move.length >= 4 ? [
              [pos.player_move.substring(0, 2), pos.player_move.substring(2, 4), 'rgba(255, 0, 0, 0.8)']
            ] : []),
            // Green arrow for best move
            ...((showSolution || showSolutionOverride) && pos.best_move && pos.best_move.length >= 4 ? [
              [pos.best_move.substring(0, 2), pos.best_move.substring(2, 4), 'rgba(0, 255, 0, 0.8)']
            ] : [])
          ]}
          onPieceDrop={handlePieceDrop}
        />
      </div>

      {/* Inline Promotion Picker */}
      {pendingPromotion && (
        <div style={{
          margin: "12px auto",
          padding: "10px 12px",
          backgroundColor: "#fff8e1",
          border: "1px solid #ffc107",
          borderRadius: "6px",
          maxWidth: "400px",
          textAlign: "center"
        }}>
          <div style={{ fontSize: "14px", fontWeight: "bold", marginBottom: "8px", color: "#5c4400" }}>
            Promote pawn ({pendingPromotion.from} → {pendingPromotion.to}):
          </div>
          <div style={{ display: "flex", justifyContent: "center", gap: "6px", flexWrap: "wrap" }}>
            {promotionOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => handlePromotionChoice(opt.key)}
                style={{
                  padding: "6px 10px",
                  fontSize: "14px",
                  backgroundColor: "#ffffff",
                  color: "#212529",
                  border: "1px solid #ccc",
                  borderRadius: "4px",
                  cursor: "pointer"
                }}
              >
                {opt.symbol} {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPendingPromotion(null)}
              style={{
                padding: "6px 10px",
                fontSize: "14px",
                backgroundColor: "#6c757d",
                color: "#ffffff",
                border: "none",
                borderRadius: "4px",
                cursor: "pointer"
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div style={{margin: "15px 0", minHeight: 30, textAlign: "center", fontSize: "16px"}}>
        {feedback}
      </div>

      {/* Action buttons */}
      <div style={{textAlign: "center", marginBottom: 15}}>
        <button
          onClick={() => setShowPlayerMove(!showPlayerMove)}
          style={{
            marginRight: 10,
            padding: "8px 16px",
            fontSize: "14px",
            backgroundColor: showPlayerMove ? "#dc3545" : "#007bff",
            color: "white",
            border: "none",
            borderRadius: "4px",
            cursor: "pointer"
          }}
        >
          {showPlayerMove ? "Hide" : "Show"} Your Move
        </button>

        <button
          onClick={() => setShowHint(!showHint)}
          style={{
            marginRight: 10,
            padding: "8px 16px",
            fontSize: "14px",
            backgroundColor: "#28a745",
            color: "white",
            border: "none",
            borderRadius: "4px",
            cursor: "pointer"
          }}
        >
          💡 {showHint ? "Hide" : "Show"} Hint
        </button>

        <button
          onClick={() => setShowSolution(!showSolution)}
          style={{
            marginRight: 10,
            padding: "8px 16px",
            fontSize: "14px",
            backgroundColor: "#ffc107",
            color: "black",
            border: "none",
            borderRadius: "4px",
            cursor: "pointer"
          }}
        >
          🔍 {showSolution ? "Hide" : "Show"} Solution
        </button>

        <button
          onClick={async () => {
            if (!pos.best_move) return;

            clearSelection();
            setPendingPromotion(null);

            // Reset to original position first
            const beforeMoveFen = getPositionBeforeMove(pos);
            chessRef.current = new Chess(beforeMoveFen);

            // Play the best move automatically using the same logic as user moves
            const fromSquare = pos.best_move.substring(0, 2);
            const toSquare = pos.best_move.substring(2, 4);

            const chess = chessRef.current;

            // Check if this is a pawn promotion move before attempting
            const piece = chess.get(fromSquare);
            const needsPromotion = piece && piece.type === 'p' &&
              ((piece.color === 'w' && toSquare[1] === '8') ||
               (piece.color === 'b' && toSquare[1] === '1'));

            // Try the move with appropriate parameters
            let move;
            try {
              if (needsPromotion) {
                const promotionPiece = pos.best_move.length >= 5 ? pos.best_move.substring(4, 5) : 'q';
                move = chess.move({ from: fromSquare, to: toSquare, promotion: promotionPiece });
              } else {
                // For regular moves, no promotion
                move = chess.move({ from: fromSquare, to: toSquare });
              }
            } catch (error) {
              console.error("Error playing best move:", error);
              move = null;
            }

            if (move) {
              setBoardFen(chess.fen());
              setFeedback("🎓 Best move played! This is what you should have done. Click 'Reset Position' to try again.");
              if (Array.isArray(pos.best_line_uci) && pos.best_line_uci.length > 0 && pos.best_move === pos.best_line_uci[0]) {
                setPvStep(1);
              } else {
                setPvStep(0);
              }

              // Mark as solved and update attempts
              setSolved(s => { const copy = [...s]; copy[current] = true; return copy; });
              const newAttempts = [...attempts];
              newAttempts[current] = (newAttempts[current] || 0) + 1;
              setAttempts(newAttempts);

              const problemId = getProblemId(pos);

              // Record as successful attempt in backend (skip if parent handles recording)
              if (recordAttempts && isBackendAvailable) {
                try {
                  const updatedStats = await apiService.current.recordAttempt(
                    problemId,
                    pos,
                    true,
                    newAttempts[current]
                  );
                  setStats(updatedStats);
                } catch (error) {
                  console.error('Error recording best move attempt:', error);
                  setIsBackendAvailable(false);
                }
              }

              // Update session with successful solve
              if (currentSession) {
                currentSession.correct_answers++;
                currentSession.total_attempts++;
                if (newAttempts[current] === 1) {
                  currentSession.completed_problems++;
                }
                currentSession.problems.push({
                  problem_id: problemId,
                  attempts: newAttempts[current],
                  solved: true,
                  move: pos.best_move,
                  assisted_solve: true, // Mark as assisted solve
                  timestamp: new Date().toISOString()
                });
              }
            } else {
              setFeedback("❌ Error playing the best move. Please try manually.");
            }
          }}
          style={{
            marginRight: 10,
            padding: "8px 16px",
            fontSize: "14px",
            backgroundColor: "#17a2b8",
            color: "white",
            border: "none",
            borderRadius: "4px",
            cursor: "pointer"
          }}
        >
          🎓 Play Best Move
        </button>

        <button
          onClick={resetPosition}
          style={{
            padding: "8px 16px",
            fontSize: "14px",
            backgroundColor: "#6c757d",
            color: "white",
            border: "none",
            borderRadius: "4px",
            cursor: "pointer"
          }}
        >
          🔄 Reset Position
        </button>
      </div>

      {/* Hint display */}
      {showHint && (
        <div style={{
          margin: "10px auto",
          padding: "10px",
          backgroundColor: "#d4edda",
          border: "1px solid #c3e6cb",
          borderRadius: "4px",
          maxWidth: "400px",
          textAlign: "center",
          color: "#155724"
        }}>
          <strong>Hint:</strong> {getHint()}
        </div>
      )}

      {/* Solution & Continuation display */}
      {(showSolution || showSolutionOverride) && (
        <div style={{
          margin: "10px auto",
          padding: "10px",
          backgroundColor: showSolutionOverride ? "#ffebee" : "#fff3cd",
          border: `1px solid ${showSolutionOverride ? "#f44336" : "#ffeaa7"}`,
          borderRadius: "4px",
          maxWidth: "400px",
          textAlign: "center",
          color: showSolutionOverride ? "#c62828" : "#856404"
        }}>
          <strong>{showSolutionOverride ? "Auto-Revealed Solution:" : "Best Move:"}</strong>{" "}
          {pos.best_move_san ? `${pos.best_move_san} (${pos.best_move})` : pos.best_move}
          <div style={{marginTop: "4px"}}>
            <small>
              {showSolutionOverride
                ? "Study this move carefully - it was revealed after 3 failed attempts"
                : `The best move saves ${pos.eval_after_move_cp != null && pos.eval_before_move_cp != null ? Math.abs((pos.eval_after_move_cp - pos.eval_before_move_cp) * -1) : 0} centipawns`
              }
            </small>
          </div>
          {canShowPvStepper ? (
            renderPvStepper()
          ) : (
            Array.isArray(pos.best_line_san) && pos.best_line_san.length > 0 && (
              <div style={{marginTop: "6px", fontSize: "13px"}}>
                <strong>Continuation:</strong> <code>{pos.best_line_san.join(' ')}</code>
              </div>
            )
          )}
        </div>
      )}

      {/* Standalone Continuation Stepper when solved without Show Solution toggled */}
      {!(showSolution || showSolutionOverride) && canShowPvStepper && (
        <div style={{
          margin: "10px auto",
          padding: "10px",
          backgroundColor: "#e8f5e9",
          border: "1px solid #a5d6a7",
          borderRadius: "4px",
          maxWidth: "400px",
          textAlign: "center",
          color: "#1b5e20"
        }}>
          <strong>Engine Best Line</strong>
          {renderPvStepper()}
        </div>
      )}

      <div style={{textAlign: "center", marginBottom: 8}}>
        <button
          onClick={prev}
          disabled={current === 0}
          style={{marginRight: 10, padding: "8px 16px", fontSize: "14px"}}
        >
          ← Previous
        </button>
        <button
          onClick={next}
          disabled={current === positions.length - 1}
          style={{padding: "8px 16px", fontSize: "14px"}}
        >
          Next →
        </button>
      </div>

      <div style={{textAlign: "center", color: "#888", fontSize: "12px", marginBottom: 15}}>
        Shortcuts: H Hint • S Solution • R Reset • ←/→ Prev/Next
      </div>

      <div style={{textAlign: "center", color: "#666", fontSize: "14px"}}>
        <div style={{marginBottom: 5}}>
          <strong>Progress:</strong> {solved.filter(Boolean).length} / {positions.length} solved
        </div>
        <div style={{marginBottom: 5}}>
          <strong>This problem:</strong> {attempts[current] || 0} attempt{(attempts[current] || 0) !== 1 ? 's' : ''}
        </div>
        <div style={{marginBottom: 5}}>
          <strong>Evaluation:</strong> {(pos.eval_before_move_cp != null ? (pos.eval_before_move_cp > 0 ? '+' : '') + pos.eval_before_move_cp : 'N/A')} → {(pos.eval_after_move_cp != null ? (pos.eval_after_move_cp > 0 ? '+' : '') + pos.eval_after_move_cp : 'N/A')} centipawns
        </div>

        {/* Backend Status Indicator */}
        <div style={{
          marginTop: "10px",
          padding: "8px 12px",
          backgroundColor: isBackendAvailable ? "#d4edda" : "#f8d7da",
          color: isBackendAvailable ? "#155724" : "#721c24",
          border: `1px solid ${isBackendAvailable ? "#c3e6cb" : "#f5c6cb"}`,
          borderRadius: "6px",
          fontSize: "12px",
          display: "inline-block"
        }}>
          {isBackendAvailable ? "🟢 Backend Connected" : "🔴 Backend Offline (Local Only)"}
        </div>

        {/* Session Statistics */}
        {currentSession && (
          <div style={{
            marginTop: "15px",
            padding: "10px",
            backgroundColor: "#e9ecef",
            borderRadius: "8px",
            display: "inline-block"
          }}>
            <div style={{fontWeight: "bold", marginBottom: "5px"}}>📊 Current Session</div>
            <div style={{fontSize: "12px"}}>
              <span style={{marginRight: "15px"}}>
                Correct: {currentSession.correct_answers}/{currentSession.total_attempts}
              </span>
              <span style={{marginRight: "15px"}}>
                Success Rate: {currentSession.total_attempts > 0 ?
                  Math.round((currentSession.correct_answers / currentSession.total_attempts) * 100) : 0}%
              </span>
              <span>
                Problems: {currentSession.completed_problems}
              </span>
            </div>
          </div>
        )}

        {/* Overall Statistics */}
        <div style={{
          marginTop: "10px",
          padding: "10px",
          backgroundColor: "#f8f9fa",
          borderRadius: "8px",
          display: "inline-block"
        }}>
          <div style={{fontWeight: "bold", marginBottom: "5px"}}>🏆 Overall Stats</div>
          <div style={{fontSize: "12px"}}>
            <span style={{marginRight: "15px"}}>
              Success Rate: {typeof stats.success_rate === 'number' ? stats.success_rate.toFixed(1) : '0.0'}%
            </span>
            <span style={{marginRight: "15px"}}>
              Current Streak: {stats.streak || 0}
            </span>
            <span>
              Best Streak: {stats.best_streak || 0}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ChessboardTrainer;
