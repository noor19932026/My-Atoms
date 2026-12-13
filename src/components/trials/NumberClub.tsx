"use client";

import { useEffect, useRef } from "react";
import { Icon } from "../StudioIcons";
import { directions, move, newGame, result, validGame } from "./merge";
import type { Direction } from "./merge";
import { useTrial } from "./useTrial";

const keys: Record<string, Direction> = {
  arrowleft: "left", a: "left", arrowup: "up", w: "up",
  arrowright: "right", d: "right", arrowdown: "down", s: "down",
};
const names = { up: "向上", down: "向下", right: "向右", left: "向左" };

export default function NumberClub() {
  const { value: game, update, temporary, ready } = useTrial("2048", newGame(), validGame);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const status = result(game);
  const shift = (direction: Direction) => update(old => move(old, direction));
  const restart = () => update(old => newGame(old.best));
  const undo = () => update(old => old.undo ? { ...old.undo, best: old.best } : old);

  useEffect(() => {
    function keyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
          document.querySelector("dialog[open]") ||
          (e.target instanceof HTMLElement && e.target.closest("input,select,textarea,[contenteditable]"))) return;
      const key = e.key.toLowerCase();
      if (Object.hasOwn(keys, key)) {
        e.preventDefault();
        shift(keys[key]);
      } else if (key === "r" && !e.repeat) restart();
    }
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  });

  return <section className="number-club" aria-label="数字合并游戏">
    <div className="club-wrap">
      <div className="club-top"><span><i/> NUMBER CLUB</span><span>01　/　SLIDE & MERGE</span></div>
      <div className="club-layout">
        <div className="club-info">
          <h2>2048</h2>
          <p>移动方块，让相同的数字相遇。每次合并，分数都会增加。</p>
          <div className="club-stats" aria-live="polite">
            <div>得分<strong data-score={game.score}>{game.score}</strong></div>
            <div>最高分<strong>{game.best}</strong></div>
            <div>步数<strong>{game.moves}</strong></div>
          </div>
          <div className="club-buttons">
            <button disabled={!ready} onClick={restart}><Icon name="refresh" size={16}/>新游戏</button>
            <button disabled={!game.undo} onClick={undo}><Icon name="history" size={16}/>撤销一步</button>
          </div>
          <div className="club-how"><b>怎么玩</b>
            <p>方向键或 WASD 移动，按 R 重新开始。<br/>也可以滑动棋盘，或点击下方方向键。</p>
          </div>
        </div>
        <div className="club-play">
          <div className="number-board" aria-label="4 × 4 棋盘" role="group"
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0 || status !== "playing") return;
              e.currentTarget.setPointerCapture(e.pointerId);
              start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            }}
            onPointerCancel={() => { start.current = null; }}
            onPointerUp={e => {
              if (!start.current || start.current.id !== e.pointerId) return;
              const dx = e.clientX - start.current.x, dy = e.clientY - start.current.y;
              start.current = null;
              if (Math.max(Math.abs(dx), Math.abs(dy)) < 18) return;
              shift(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up"));
            }}>
            {game.cells.map((n, i) => <span key={i === game.spawned ? "spawn" + game.moves : i}
              data-tile={n} className={game.spawned === i ? "fresh" : ""}>{n || ""}</span>)}
            {status !== "playing" && <div className="club-result" role="status">
              <strong>{status === "win" ? "合成了 2048！" : "没有可移动的方块了"}</strong>
              <button onClick={status === "win" ? () => update(old => ({ ...old, continued: true })) : restart}>
                {status === "win" ? "继续挑战" : "再玩一局"}
              </button>
            </div>}
          </div>
          <div className="direction-pad">
            {directions.map(dir => <button key={dir} aria-label={names[dir]} disabled={!ready || status !== "playing"}
              className={dir} onClick={() => shift(dir)}><Icon name="up" size={18}/></button>)}
          </div>
        </div>
      </div>
      <div className="club-foot">{temporary ? "当前浏览器无法保存，本次进度仅在此页有效" : "进度自动保存在此浏览器"}<span>4 × 4</span></div>
    </div>
  </section>;
}
