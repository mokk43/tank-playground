import { setTimeout as delay } from 'node:timers/promises';
import { readBoard, summarize, decide } from './tactics.js';

const controls = [
  { up: 'w', left: 'a', down: 's', right: 'd', fire: 'Space' },
  { up: 'ArrowUp', left: 'ArrowLeft', down: 'ArrowDown', right: 'ArrowRight', fire: 'Enter' },
];
const coordinate = { type: 'integer', minimum: 0, maximum: 25 };
const schema = {
  type: 'object', additionalProperties: false, required: ['mode', 'column', 'row'],
  properties: {
    mode: { type: 'string', enum: ['guard', 'hunt', 'collect', 'advance'] },
    column: coordinate, row: coordinate,
  },
};

function plan(board, goal, number) {
  const role = board.teammate
    ? `co-op Battle City as Player ${number}. Control "player" and coordinate with "teammate"`
    : 'one-player Battle City';
  return {
    schema,
    prompt: `Play ${role}. Protect the H base at bottom center and eliminate all enemies.
Choose the next objective for roughly two seconds. Local controls handle pathfinding, dodging and shooting.
guard holds a passable location, hunt follows the enemy nearest your target, collect seeks a visible power-up,
advance moves toward a waypoint and can fire at brick. Intercept enemies near the base first.
Give target column (rightward), row (downward), zero-based. A tank spans 2x2 tiles.
Terrain rows: . open, b brick, # steel, ~ water, H base. Previous objective: ${JSON.stringify(goal)}.
Current board: ${JSON.stringify(summarize(board))}`,
  };
}

function controller(ask, index) {
  const guard = { mode: 'guard', column: index ? 17 : 9, row: 22 };
  return { ask, number: index + 1, keys: controls[index], guard, goal: guard, nextPlan: 0, expires: Infinity };
}

function updateGoal(bot, board, start, limit, log) {
  const { player } = board;
  const label = board.teammate ? `P${bot.number} ` : '';
  if (bot.level !== board.level || bot.lives !== player.lives) {
    bot.level = board.level;
    bot.lives = player.lives;
    if (bot.pending) bot.pending.stale = true;
    bot.goal = bot.guard;
    bot.nextPlan = 0;
    log(`${label}Stage ${bot.level}, lives ${bot.lives}.`);
  }

  // Apply replies only after checking each tank's latest stage and life.
  const reply = bot.pending;
  if (reply?.answer) {
    bot.pending = undefined;
    const age = Math.round(start - reply.start);
    const prefix = `${label}[${reply.call}/${limit}] ${age} ms`;
    if (reply.stale || age > 5000) {
      log(prefix + ' discarded stale decision.');
    } else {
      bot.goal = reply.answer;
      bot.expires = start + 5000;
      bot.nextPlan = start + 2000;
      log(`${prefix} ${bot.goal.mode} at (${bot.goal.column}, ${bot.goal.row})`);
    }
  }
  if (start > bot.expires) bot.goal = bot.guard;
}

async function move(keyboard, bot, key) {
  if (bot.held === key) return;
  if (bot.held) await keyboard.up(bot.held);
  bot.held = key;
  if (key) await keyboard.down(key);
}

// Battle-Tank 31b338e gives P2 enemy rounds and creates a one-player menu
// before checking the player count on each new stage. Scope both fixes to this tab.
function enableCoop() {
  const g = window;
  if (!g.player2 || g.menu.playNum !== 2) return false;
  function fixRounds() {
    const shoot = g.player2.shoot;
    if (typeof shoot !== 'function' || g.BULLET_TYPE_PLAYER === undefined) return;
    g.player2.shoot = function (type) {
      return shoot.call(this, type === g.BULLET_TYPE_ENEMY ? g.BULLET_TYPE_PLAYER : type);
    };
  }
  fixRounds();
  const initialize = g.initObject;
  if (typeof initialize === 'function') {
    g.initObject = function () {
      initialize();
      if (g.gameState === g.GAME_STATE_OVER) return;
      g.menu.playNum = 2;
      fixRounds();
    };
  }
  return true;
}

export async function runState({ page, asks, limit, signal, log, url }) {
  const coop = asks.length > 1;
  const bots = asks.map(controller);
  await page.goto(url, { waitUntil: 'load' });
  // Playwright's waitForFunction also expects a native Map in this page.
  const deadline = performance.now() + 10000;
  while (!await page.evaluate(() => Boolean(window.menu && window.player1 && window.map))) {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new Error('Battle-Tank did not initialize. Check the game version or --game path.');
    await delay(50, null, { signal });
  }
  if (coop) {
    if (!await page.evaluate(() => window.menu.playNum === 2)) await page.keyboard.press('ArrowDown');
    if (!await page.evaluate(enableCoop)) {
      throw new Error('Could not select two players in the Battle-Tank menu.');
    }
  }
  await page.keyboard.press('Enter');

  let calls = 0, started = false, lastSeen = performance.now();
  const release = async () => {
    const results = await Promise.allSettled(bots.map(bot => move(page.keyboard, bot, undefined)));
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
  };
  try {
    while (!signal.aborted) {
      const start = performance.now();
      const failed = bots.find(bot => bot.pending?.error);
      if (failed) throw failed.pending.error;
      if (calls >= limit && bots.every(bot => !bot.pending && start >= bot.nextPlan)) break;
      const snapshot = await page.evaluate(readBoard);
      if (snapshot === null || (snapshot === 'menu' && !started)) {
        await release();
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
      const tanks = [board.player, board.player2];
      for (const [i, bot] of bots.entries()) {
        if (signal.aborted) break;
        const player = tanks[i];
        const view = { ...board, player, teammate: coop ? tanks[1 - i] : undefined };
        updateGoal(bot, view, start, limit, log);
        // A slow planner never blocks either tank's local controls.
        if (!bot.pending && start >= bot.nextPlan && calls < limit && player.lives > 0 && !player.destroyed) {
          const request = { call: ++calls, start };
          bot.pending = request;
          Promise.resolve(bot.ask(plan(view, bot.goal, bot.number))).then(
            answer => { request.answer = answer; },
            error => { request.error = error; },
          );
        }
        const action = decide(view, bot.goal);
        await move(page.keyboard, bot, bot.keys[action.move]);
        if (action.fire) await page.keyboard.press(bot.keys.fire);
      }
      await delay(Math.max(0, 20 - (performance.now() - start)), null, { signal }).catch(error => {
        if (error?.name !== 'AbortError') throw error;
      });
    }
  } finally {
    if (!page.isClosed?.()) await release().catch(() => {});
  }
}
