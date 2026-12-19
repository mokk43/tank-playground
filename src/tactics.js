// Executed in the game page by Playwright. Keep this function self-contained.
export function readBoard() {
  const g = window;
  // The game's global Map replaces the native Map used by Playwright's object
  // serializer. Only primitives can reliably cross this page boundary.
  if (g.gameState === g.GAME_STATE_OVER) return 'over';
  if (g.gameState === g.GAME_STATE_MENU) return 'menu';
  if (!g.map?.mapLevel || g.gameState !== g.GAME_STATE_START) return null;
  const pos = o => ({ x: o.x - g.map.offsetX, y: o.y - g.map.offsetY });
  const entity = o => ({ ...pos(o), dir: ['up', 'down', 'left', 'right'][o.dir] });
  const tank = p => ({
    ...entity(p), lives: p.lives, protected: p.isProtected, destroyed: p.isDestroyed, ready: !p.isShooting,
  });
  const enemies = g.enemyArray.filter(e => !e.isDestroyed)
    .map(e => ({ ...entity(e), lives: e.lives }));
  return JSON.stringify({
    level: g.level, gameOver: g.isGameOver || (g.player1.lives <= 0 && (g.player2?.lives ?? 0) <= 0),
    tiles: g.map.mapLevel, remaining: g.maxEnemy - g.appearEnemy + enemies.length,
    player: tank(g.player1), player2: g.player2 && tank(g.player2),
    enemies,
    bullets: g.bulletArray.filter(b => b.owner?.isAI && !b.isDestroyed).map(entity),
    prop: g.prop && !g.prop.isDestroyed ? {
      ...pos(g.prop), type: ['life', 'freeze', 'fortify', 'bomb', 'star', 'shield'][g.prop.type],
    } : null,
  });
}

const TILE = 16;
const directions = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] };
const steps = Object.entries(directions);
const headings = Object.keys(directions);
const passable = t => t === 0 || t === 3 || t === 5;
const center = ({ x, y }) => ({ column: Math.round(x / TILE) + 1, row: Math.round(y / TILE) + 1 });
const distance = (a, b) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);

export function summarize({ level, remaining, player, teammate, enemies, prop, tiles }) {
  return {
    level, lives: player.lives, remaining,
    player: { ...center(player), dir: player.dir, protected: player.protected },
    teammate: teammate && { ...center(teammate), dir: teammate.dir, lives: teammate.lives, destroyed: teammate.destroyed },
    enemies: enemies.map(e => ({ ...center(e), dir: e.dir, lives: e.lives })),
    prop: prop && { ...center(prop), type: prop.type },
    terrain: tiles.map(row => row.map(t => '.b#.~...HH'[t] ?? '.').join('')),
  };
}

// The tank spans two tiles in each dimension. Its center is a grid intersection.
function fits(tiles, x, y) {
  return passable(tiles[y - 1]?.[x - 1]) && passable(tiles[y - 1]?.[x])
    && passable(tiles[y]?.[x - 1]) && passable(tiles[y]?.[x]);
}

function route({ player, tiles }, goal) {
  const start = center(player);
  const queue = [{ ...start, first: 'stay' }];
  const visited = new Set([start.row * 26 + start.column]);
  let best = queue[0];
  for (const cell of queue) {
    if (distance(cell, goal) < distance(best, goal)) best = cell;
    if (!distance(best, goal)) break;
    for (const [dir, [dx, dy]] of steps) {
      const column = cell.column + dx, row = cell.row + dy;
      const id = row * 26 + column;
      if (visited.has(id) || !fits(tiles, column, row)) continue;
      visited.add(id);
      queue.push({ column, row, first: cell.first === 'stay' ? dir : cell.first });
    }
  }
  // Finish entering a narrow lane before turning. The engine permits 3 px overlap.
  const x = player.x - (start.column - 1) * TILE, y = player.y - (start.row - 1) * TILE;
  if (!directions[best.first]?.[0] && Math.abs(x) > 2) return x > 0 ? 'left' : 'right';
  if (!directions[best.first]?.[1] && Math.abs(y) > 2) return y > 0 ? 'up' : 'down';
  return best.first;
}

// Trace the entire 6 px projectile width, including shots straddling a tile edge.
// A moving target could leave the line of fire before a shot reaches the base.
function shot({ player, tiles, enemies }, dir, breach) {
  const [dx, dy] = directions[dir];
  const x = player.x + TILE, y = player.y + TILE;
  let target = Infinity, brick = Infinity, steel = Infinity;
  for (const e of enemies) {
    const along = dx * (e.x - player.x) + dy * (e.y - player.y);
    const across = dy * (e.x - player.x) - dx * (e.y - player.y);
    if (along > 16 && Math.abs(across) <= 19) target = Math.min(target, along - 16);
  }
  if (!breach && target === Infinity) return false;
  for (let d = TILE; d < 26 * TILE; d += 2) {
    let stopped = false;
    for (const side of [-3, 3]) {
      const col = Math.floor((x + dx * d + dy * side) / TILE);
      const row = Math.floor((y + dy * d + dx * side) / TILE);
      const t = tiles[row]?.[col];
      if (t === undefined) {
        stopped = true;
        continue;
      }
      if (t === 8 || t === 9) return false;
      if (t === 2) {
        steel = Math.min(steel, d);
        stopped = true;
      }
      if (t === 1) {
        // Keep the brick ring directly around the base intact.
        if (row >= 23 && col >= 11 && col <= 14) return false;
        brick = Math.min(brick, d);
        stopped = true;
      }
    }
    if (stopped) break;
  }
  return target < Math.min(steel, brick) || (breach && brick < steel && brick < 48);
}

// Forecast 20 ticks of constant input. Bullets move before the player each tick.
function evade({ player, tiles, bullets }, planned) {
  if (player.protected || !bullets.length) return planned;
  const danger = [];
  for (const b of bullets) {
    const [dx, dy] = directions[b.dir];
    for (let tick = 1; tick <= 20; tick++) {
      const x = b.x + 3 + dx * tick * 3, y = b.y + 3 + dy * tick * 3;
      let blocked = false;
      for (const side of [-3, 2]) {
        const t = tiles[Math.floor((y + dx * side) / TILE)]?.[Math.floor((x + dy * side) / TILE)];
        if (t === 1 || t === 2 || t === 8 || t === 9 || t === undefined) blocked = true;
      }
      if (blocked) break;
      danger.push({ x, y, tick, dx });
    }
  }
  function clear(x, y) {
    for (let r = Math.floor((y + 3) / TILE); r <= Math.floor((y + 29) / TILE); r++) {
      for (let c = Math.floor((x + 3) / TILE); c <= Math.floor((x + 29) / TILE); c++) {
        if (!passable(tiles[r]?.[c])) return false;
      }
    }
    return true;
  }
  function safe(dir) {
    const [dx, dy] = directions[dir] ?? [0, 0];
    let limit = 0;
    for (; limit < 40 && dir !== 'stay'; limit += 2) {
      if (!clear(player.x + dx * (limit + 2), player.y + dy * (limit + 2))) break;
    }
    return !danger.some(({ x, y, tick }) => {
      const travel = Math.min(limit, (tick - 1) * 2);
      return Math.abs(player.x + TILE + dx * travel - x) <= 19
        && Math.abs(player.y + TILE + dy * travel - y) <= 19;
    });
  }
  if (safe(planned)) return planned;
  let threat;
  for (const d of danger) {
    if (Math.abs(player.x + TILE - d.x) <= 19 && Math.abs(player.y + TILE - d.y) <= 19
        && (!threat || d.tick < threat.tick)) threat = d;
  }
  if (!threat) return 'stay';
  // Prefer clearing the firing lane to outrunning a faster projectile.
  const sides = threat.dx ? ['up', 'down'] : ['left', 'right'];
  return sides.find(safe) ?? headings.find(safe) ?? planned;
}

export function decide(board, goal) {
  const { player, prop, enemies } = board;
  if (board.gameOver || player.destroyed || player.lives <= 0) return { move: 'stay', fire: false };
  let target = goal;
  if (goal.mode === 'hunt' && enemies.length) {
    target = enemies.map(center).sort((a, b) => distance(a, goal) - distance(b, goal))[0];
  }
  if (goal.mode === 'collect' && prop) target = center(prop);
  let aim;
  if (player.ready) {
    aim = shot(board, player.dir, false) ? player.dir : headings.find(dir => shot(board, dir, false));
    if (!aim && (goal.mode === 'advance' || goal.mode === 'hunt')) {
      const here = center(player);
      aim = steps.find(([dir, [dx, dy]]) => {
        const next = { column: here.column + dx, row: here.row + dy };
        return distance(next, target) < distance(here, target) && shot(board, dir, true);
      })?.[0];
    }
  }
  const fire = aim === player.dir;
  const planned = fire ? 'stay' : aim ?? route(board, target);
  const safe = evade(board, planned);
  return { move: safe, fire: fire && safe === 'stay' };
}
