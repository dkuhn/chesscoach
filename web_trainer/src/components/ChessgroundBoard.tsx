import { useEffect, useRef } from "react";
import { Chess } from "chess.js";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Config } from "@lichess-org/chessground/config";
import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Color, Key } from "@lichess-org/chessground/types";
import type { BoardArrow, PlayerColor } from "../types";

interface ChessgroundBoardProps {
  fen: string;
  orientation: PlayerColor;
  lastMove?: [string, string] | null;
  arrows?: BoardArrow[];
  disabled?: boolean;
  onMove?: (from: string, to: string) => void;
}

function computeDests(fen: string): { dests: Map<Key, Key[]>; turnColor: Color; inCheck: boolean } {
  const dests = new Map<Key, Key[]>();
  try {
    const chess = fen === "start" ? new Chess() : new Chess(fen);
    for (const move of chess.moves({ verbose: true })) {
      const from = move.from as Key;
      const to = move.to as Key;
      const list = dests.get(from);
      if (list) {
        if (!list.includes(to)) list.push(to);
      } else {
        dests.set(from, [to]);
      }
    }
    return {
      dests,
      turnColor: chess.turn() === "w" ? "white" : "black",
      inCheck: chess.inCheck(),
    };
  } catch {
    return { dests, turnColor: "white", inCheck: false };
  }
}

export default function ChessgroundBoard({
  fen,
  orientation,
  lastMove,
  arrows = [],
  disabled = false,
  onMove,
}: ChessgroundBoardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  useEffect(() => {
    if (!containerRef.current) return;
    const cg = Chessground(containerRef.current, {
      coordinates: true,
      animation: { enabled: true, duration: 180 },
      draggable: { enabled: true, showGhost: true },
      selectable: { enabled: true },
      highlight: { lastMove: true, check: true },
      drawable: { enabled: true, visible: true },
    });
    cgRef.current = cg;
    return () => {
      cg.destroy();
      cgRef.current = null;
    };
  }, []);

  useEffect(() => {
    const cg = cgRef.current;
    if (!cg) return;

    const { dests, turnColor, inCheck } = computeDests(fen);
    const autoShapes: DrawShape[] = arrows.map((a) => ({
      orig: a.from as Key,
      dest: a.to as Key,
      brush: a.brush,
    }));

    const config: Config = {
      fen,
      orientation,
      turnColor,
      check: inCheck ? turnColor : false,
      lastMove: lastMove ? [lastMove[0] as Key, lastMove[1] as Key] : undefined,
      viewOnly: disabled,
      movable: {
        free: false,
        color: disabled ? undefined : turnColor,
        dests: disabled ? new Map() : dests,
        showDests: !disabled,
        events: {
          after: (orig, dest) => {
            onMoveRef.current?.(orig, dest);
          },
        },
      },
      drawable: { autoShapes },
    };

    cg.set(config);
  }, [fen, orientation, lastMove, arrows, disabled]);

  return (
    <div className="mx-auto w-full max-w-[520px] rounded-xl overflow-hidden shadow-md ring-1 ring-slate-900/10">
      <div ref={containerRef} className="cg-board-container" />
    </div>
  );
}
