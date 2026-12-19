import { setTimeout as sleep } from 'node:timers/promises';
import { PNG } from 'pngjs';

const url = 'https://www.battlecityplay.com/1985/?level=1';
const arrows = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const schema = {
  type: 'object', additionalProperties: false, required: ['move', 'fire', 'gameOver'],
  properties: {
    move: { type: 'string', enum: [...Object.keys(arrows), 'stay'] },
    fire: { type: 'boolean' },
    gameOver: { type: 'boolean' },
  },
};

// The emulator enables Pause before the black loading screen and stage title vanish.
// Look for level one's gray surround, red bricks and gold player together.
function levelVisible(frame) {
  const { data, width, height } = PNG.sync.read(frame);
  let gray = 0, bricks = 0, gold = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r > 85 && r < 170 && Math.abs(r - g) < 12 && Math.abs(r - b) < 12) gray++;
    if (r > 125 && g < r * 0.65 && b < r * 0.55) bricks++;
    if (r > 175 && g > r * 0.7 && b < g * 0.75) gold++;
  }
  const pixels = width * height;
  return gray > pixels * 0.03 && bricks > pixels * 0.01 && gold > pixels * 0.0001;
}

async function hold(keyboard, { move, fire }, signal, isClosed) {
  const held = [];
  try {
    const arrow = arrows[move];
    if (arrow) {
      held.push(arrow);
      await keyboard.down(arrow);
    }
    // Give the emulator time to turn the tank before firing.
    const turn = arrow && fire ? 40 : 0;
    if (turn) await sleep(turn, null, { signal });
    if (fire) {
      held.push('z');
      await keyboard.down('z');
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

export async function runScreen({ page, ask, limit, signal, log }) {
  const game = page.locator('#game');
  const toggle = page.locator('#game-pause:enabled');
  const pause = toggle.filter({ hasText: 'Pause' });
  const resume = toggle.filter({ hasText: 'Resume' });
  const click = { force: true, timeout: 3000 };
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('#start-game').click();
  try {
    await pause.waitFor({ timeout: 60000 });
    const deadline = performance.now() + 30000;
    let current = await game.screenshot();
    while (!levelVisible(current)) {
      if (performance.now() > deadline) throw new Error('Could not recognize the level 1 playfield.');
      await sleep(150, null, { signal });
      current = await game.screenshot();
    }

    let previous, lastAction;
    for (let step = 1; step <= limit; step++) {
      signal.throwIfAborted();
      // Pausing blanks the display. Freeze immediately after the live capture.
      if (previous) current = await game.screenshot();
      await pause.click(click);
      await resume.waitFor({ timeout: 3000 });
      const started = performance.now();
      const action = await ask({
        schema, images: previous ? [previous, current] : [current],
        prompt: [
          'Play Battle City as the gold tank. Protect the eagle at bottom center and destroy enemy tanks.',
          'Dodge incoming shots. Never shoot the eagle or strip its brick cover.',
          'Choose one 250 ms movement and whether to fire. Movement turns the gun. Stay preserves facing.',
          'Set gameOver only if the game visibly ended, not during respawn.',
          previous ? `Frames oldest first. Last action: ${lastAction}. Decide from the second frame.` : 'This is the initial frame.',
        ].join(' '),
      });
      if (action.gameOver) return log('Model reported game over.');
      lastAction = action.move + (action.fire ? ' + fire' : '');
      log(`Step ${step}/${limit}  ${lastAction}  API ${Math.round(performance.now() - started)} ms`);
      signal.throwIfAborted();
      await resume.click(click);
      await pause.waitFor({ timeout: 3000 });
      await hold(page.keyboard, action, signal, () => page.isClosed());
      previous = current;
    }
  } finally {
    try {
      if (!page.isClosed() && await pause.isVisible()) await pause.click(click);
    } catch {}
  }
}
