import { setTimeout as sleep } from 'node:timers/promises';
import { PNG } from 'pngjs';

const url = 'https://www.battlecityplay.com/1985/';
const roster = [
  { color: 'gold', teammate: 'green', fire: 'z', moves: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' } },
  { color: 'green', teammate: 'gold', fire: 'h', moves: { up: 'w', down: 's', left: 'a', right: 'd' } },
];
const schema = {
  type: 'object', additionalProperties: false, required: ['move', 'fire', 'gameOver'],
  properties: {
    move: { type: 'string', enum: [...Object.keys(roster[0].moves), 'stay'] },
    fire: { type: 'boolean' },
    gameOver: { type: 'boolean' },
  },
};

// Pause is enabled even on black loading frames. The title has a brick logo
// and gold cursor, the stage selector is gray, and the board has a gray border.
function recognize(frame) {
  const { data, width, height } = PNG.sync.read(frame);
  let gray = 0, stageGray = 0, bricks = 0, gold = 0, green = 0, goldY = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r > 65 && r < 220 && Math.abs(r - g) < 12 && Math.abs(r - b) < 12) {
      stageGray++;
      if (r > 85 && r < 170) gray++;
    }
    if (r > 125 && g < r * 0.65 && b < r * 0.55) bricks++;
    if (r > 175 && g > r * 0.7 && b < g * 0.75) {
      gold++;
      goldY += Math.floor(i / 4 / width);
    }
    if (g > 130 && r < g * 0.8 && b < g * 0.8) green++;
  }
  const pixels = width * height;
  const brickAndGold = bricks > pixels * 0.01 && gold > pixels * 0.0001;
  return {
    cursorY: brickAndGold && gray < pixels * 0.1 ? goldY / gold / height : undefined,
    stage: stageGray > pixels * 0.35 && bricks < pixels * 0.01,
    level: brickAndGold && gray > pixels * 0.03,
    partner: green > pixels * 0.0001,
  };
}

async function startLevel(game, keyboard, coop, signal) {
  const deadline = performance.now() + 30000;
  async function waitFor(name, matches) {
    while (performance.now() < deadline) {
      signal.throwIfAborted();
      const frame = await game.screenshot();
      const view = recognize(frame);
      if (matches(view)) return { frame, view };
      await sleep(150, null, { signal });
    }
    throw new Error(`Could not recognize the ${name}.`);
  }
  if (coop) {
    // The level shortcut always starts a solo game. Select 2 PLAYERS on the cartridge.
    // Wait for the title to stop scrolling, then confirm the cursor moved down.
    let lastY;
    const { view: menu } = await waitFor('player menu', ({ cursorY }) => {
      const stable = cursorY !== undefined && lastY !== undefined && Math.abs(cursorY - lastY) < 0.01;
      lastY = cursorY;
      return stable;
    });
    await game.click();
    await keyboard.press('v', { delay: 100 });
    await waitFor('2 PLAYERS selection', view => view.cursorY > menu.cursorY + 0.02);
    await keyboard.press('Enter', { delay: 100 });
    const { view, frame } = await waitFor('stage selector or playfield',
      view => view.stage || (view.level && view.partner));
    if (view.level) return frame;
    await sleep(300, null, { signal });
    await keyboard.press('Enter', { delay: 100 });
  }
  const { frame } = await waitFor(coop ? 'two-player playfield' : 'level 1 playfield',
    view => view.level && (!coop || view.partner));
  return frame;
}

async function hold(keyboard, actions, signal, isClosed) {
  const held = [];
  async function holdKey(key) {
    signal.throwIfAborted();
    held.push(key);
    await keyboard.down(key);
  }
  try {
    for (const [i, action] of actions.entries()) {
      const key = roster[i].moves[action.move];
      if (key) await holdKey(key);
    }
    // Give the emulator time to turn before firing. Both players share one turn.
    const turn = actions.some(a => a.move !== 'stay' && a.fire) ? 40 : 0;
    if (turn) await sleep(turn, null, { signal });
    for (const [i, action] of actions.entries()) {
      if (action.fire) await holdKey(roster[i].fire);
    }
    await sleep(250 - turn, null, { signal });
  } finally {
    if (!isClosed()) {
      await Promise.all(held.reverse().map(async key => {
        try { await keyboard.up(key); } catch {}
      }));
    }
  }
}

export async function runScreen({ page, asks, limit, signal, log }) {
  const coop = asks.length > 1;
  const steps = Math.floor(limit / asks.length);
  const game = page.locator('#game');
  const toggle = page.locator('#game-pause:enabled');
  const pause = toggle.filter({ hasText: 'Pause' });
  const resume = toggle.filter({ hasText: 'Resume' });
  const click = { force: true, timeout: 3000 };
  await page.goto(coop ? url : url + '?level=1', { waitUntil: 'domcontentloaded' });
  await page.locator('#start-game').click();
  try {
    await pause.waitFor({ timeout: 60000 });
    let current = await startLevel(game, page.keyboard, coop, signal);
    let previous, lastActions;
    for (let step = 1; step <= steps; step++) {
      signal.throwIfAborted();
      // Pausing blanks the display. Freeze immediately after the live capture.
      if (previous) current = await game.screenshot();
      await pause.click(click);
      await resume.waitFor({ timeout: 3000 });
      const started = performance.now();
      const actions = await Promise.all(asks.map((request, i) => {
        const { color, teammate } = roster[i];
        return request({
          schema, images: previous ? [previous, current] : [current],
          prompt: [
            `Play Battle City as the ${color} tank. Protect the eagle at bottom center and destroy enemy tanks.`,
            coop ? `You are Player ${i + 1}. Avoid shooting your ${teammate} teammate. Play until the whole team loses.` : '',
            'Dodge incoming shots. Never shoot the eagle or strip its brick cover.',
            'Choose one 250 ms movement and whether to fire. Movement turns the gun. Stay preserves facing.',
            'Set gameOver only if the game visibly ended, not during respawn.',
            previous ? `Frames oldest first. Last action: ${lastActions[i]}. Decide from the second frame.` : 'This is the initial frame.',
          ].filter(Boolean).join(' '),
        });
      }));
      if (actions.some(a => a.gameOver)) return log('Model reported game over.');
      lastActions = actions.map(a => a.move + (a.fire ? ' + fire' : ''));
      const moves = coop ? `P1 ${lastActions[0]}  P2 ${lastActions[1]}` : lastActions[0];
      log(`Step ${step}/${steps}  ${moves}  API ${Math.round(performance.now() - started)} ms`);
      signal.throwIfAborted();
      await resume.click(click);
      await pause.waitFor({ timeout: 3000 });
      await hold(page.keyboard, actions, signal, () => page.isClosed());
      previous = current;
    }
  } finally {
    try {
      if (!page.isClosed() && await pause.isVisible()) await pause.click(click);
    } catch {}
  }
}
