import { setTimeout as delay } from 'node:timers/promises';
import { readBoard, summarize, decide } from './tactics.js';

const keys = { up: 'w', left: 'a', down: 's', right: 'd' };
const coordinate = { type: 'integer', minimum: 0, maximum: 25 };
const schema = {
  type: 'object', additionalProperties: false, required: ['mode', 'column', 'row'],
  properties: {
    mode: { type: 'string', enum: ['guard', 'hunt', 'collect', 'advance'] },
    column: coordinate, row: coordinate,
  },
};
const guard = { mode: 'guard', column: 9, row: 22 };

function plan(board, goal) {
  return {
    schema,
    prompt: `Play one-player Battle City. Protect the H base at bottom center and eliminate all enemies.
Choose the next objective for roughly two seconds. Local controls handle pathfinding, dodging and shooting.
guard holds a passable location, hunt follows the enemy nearest your target, collect seeks a visible power-up,
advance moves toward a waypoint and can fire at brick. Intercept enemies near the base first.
Give target column (rightward), row (downward), zero-based. A tank spans 2x2 tiles.
Terrain rows: . open, b brick, # steel, ~ water, H base. Previous objective: ${JSON.stringify(goal)}.
Current board: ${JSON.stringify(summarize(board))}`,
  };
}

export async function runState({ page, ask, limit, signal, log, url }) {
  await page.goto(url, { waitUntil: 'load' });
  // Playwright's waitForFunction also expects a native Map in this page.
  const deadline = performance.now() + 10000;
  while (!await page.evaluate(() => Boolean(window.menu && window.player1 && window.map))) {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new Error('Battle-Tank did not initialize. Check the game version or --game path.');
    await delay(50, null, { signal });
  }
  await page.keyboard.press('Enter');

  let held;
  async function move(key) {
    if (held === key) return;
    if (held) {
      const prev = held;
      held = undefined;
      await page.keyboard.up(prev);
    }
    if (key) {
      held = key;
      await page.keyboard.down(key);
    }
  }

  let goal = guard, calls = 0, nextPlan = 0, epoch = 0, level, lives, failure, pending = false, started = false, done = false;
  let expires = Infinity, lastSeen = performance.now();
  try {
    while (!signal.aborted) {
      const start = performance.now();
      if (failure) throw failure;
      if (!pending && calls >= limit && start >= nextPlan) break;
      const snapshot = await page.evaluate(readBoard);
      if (snapshot === null || (snapshot === 'menu' && !started)) {
        await move(undefined);
        if (start - lastSeen > 15000) {
          throw new Error(started ? 'Timed out waiting for the next stage.' : 'Battle-Tank did not start.');
        }
        if (snapshot === 'menu') await page.keyboard.press('Enter');
        await delay(50, null, { signal }).catch(error => {
          if (error?.name !== 'AbortError') throw error;
        });
        continue;
      }
      lastSeen = start;
      const board = snapshot === 'over' || snapshot === 'menu' ? null : JSON.parse(snapshot);
      if (!board || board.gameOver) {
        log('Game over.');
        break;
      }
      started = true;
      if (level !== board.level || lives !== board.lives) {
        level = board.level;
        lives = board.lives;
        epoch++;
        goal = guard;
        log(`Stage ${level}, lives ${lives}.`);
      }
      if (start > expires) goal = guard;

      // Only one request can be in flight. Keep reacting to fresh snapshots while it runs.
      if (!pending && start >= nextPlan && calls < limit && !board.player.destroyed) {
        pending = true;
        const requestCall = ++calls;
        const requestEpoch = epoch;
        ask(plan(board, goal)).then(answer => {
          if (done) return;
          const now = performance.now();
          const age = Math.round(now - start);
          const prefix = `[${requestCall}/${limit}] ${age} ms`;
          if (epoch !== requestEpoch || age > 5000) {
            log(prefix + ' discarded stale decision.');
            nextPlan = now;
          } else {
            goal = answer;
            expires = now + 5000;
            nextPlan = now + 2000;
            log(`${prefix} ${goal.mode} at (${goal.column}, ${goal.row})`);
          }
        }).catch(error => { if (!done) failure = error; }).finally(() => { pending = false; });
      }
      const action = decide(board, goal);
      await move(keys[action.move]);
      if (action.fire) await page.keyboard.press('Space');
      await delay(Math.max(0, 20 - (performance.now() - start)), null, { signal }).catch(error => {
        if (error?.name !== 'AbortError') throw error;
      });
    }
  } finally {
    done = true;
    if (held && !page.isClosed?.()) {
      await move(undefined).catch(() => {});
    }
  }
}
