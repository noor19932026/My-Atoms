export const directions = ["up", "left", "down", "right"] as const;
export type Direction = typeof directions[number];

interface Round {
  cells: number[];
  score: number;
  moves: number;
  continued: boolean;
}

export interface Game extends Round {
  best: number;
  undo?: Round;
  spawned?: number;
}

export function newGame(best = 0): Game {
  const cells = Array(16).fill(0);
  cells[9] = cells[11] = 2;
  return { cells, best, score: 0, moves: 0, continued: false };
}

function validRound(round: Round) {
  return Array.isArray(round?.cells) && round.cells.length === 16 &&
    round.cells.every(n => Number.isSafeInteger(n) && n >= 0) &&
    Number.isSafeInteger(round.score) && Number.isSafeInteger(round.moves) && typeof round.continued === "boolean";
}

export function validGame(value: Game) {
  return validRound(value) && Number.isSafeInteger(value.best) && (!value.undo || validRound(value.undo));
}

export function result(game: Game) {
  if (!game.continued && game.cells.includes(2048)) return "win";
  const free = game.cells.some((n, i, cells) =>
    !n || (i % 4 < 3 && n === cells[i + 1]) || n === cells[i + 4]);
  return free ? "playing" : "over";
}

export function move(game: Game, direction: Direction): Game {
  if (result(game) !== "playing") return game;
  const { cells, score, moves, continued } = game;
  const next = Array<number>(16).fill(0);
  const vertical = direction === "up" || direction === "down";
  const reverse = direction === "down" || direction === "right";
  let points = 0;
  for (let line = 0; line < 4; line++) {
    const indices = [0, 1, 2, 3].map(offset => {
      const pos = reverse ? 3 - offset : offset;
      return vertical ? pos * 4 + line : line * 4 + pos;
    });
    const values = indices.map(i => cells[i]).filter(Boolean);
    let write = 0;
    for (let i = 0; i < values.length; i++) {
      let n = values[i];
      // Consume each source tile once, even if the new pair matches its neighbor.
      if (values[i + 1] === n) {
        n *= 2;
        points += n;
        i++;
      }
      next[indices[write++]] = n;
    }
  }
  if (next.every((n, i) => n === cells[i])) return game;
  const empty = next.flatMap((n, i) => n ? [] : [i]);
  const spawned = empty[Math.floor(Math.random() * empty.length)];
  next[spawned] = Math.random() < 0.9 ? 2 : 4;
  return {
    cells: next, score: score + points, best: Math.max(game.best, score + points),
    moves: moves + 1, spawned, continued, undo: { cells, score, moves, continued },
  };
}
