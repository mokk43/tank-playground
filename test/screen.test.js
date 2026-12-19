import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { runScreen } from '../src/screen.js';

// Only color swatches. The paused and initial loading frames are entirely black.
function frame(brightness = 0, { cursor, partner } = {}) {
  const png = new PNG({ width: 100, height: 100 });
  png.data.fill(0);
  if (brightness) {
    if (!cursor) png.data.fill(Buffer.from([115, 115, 115, 255]), 0, 4000);
    png.data.fill(Buffer.from([brightness, 64, 20, 255]), 4000, 6000);
    const offset = (cursor ?? 15) * 400;
    png.data.fill(Buffer.from([255, 220, 100, 255]), offset, offset + 40);
    if (partner) png.data.fill(Buffer.from([60, 210, 60, 255]), 6100, 6140);
  }
  return PNG.sync.write(png);
}

function fixture(coop = false) {
  const blank = frame(), first = frame(180, { partner: coop }), second = frame(205, { partner: coop });
  const screens = [blank, first, second];
  if (coop) {
    // Title scrolls, settles, then the cursor shifts down. Wait for green to spawn.
    screens.splice(1, 0, ...[75, 60, 60, 60, 67].map(cursor => frame(180, { cursor })), frame(180));
  }
  let paused = false;
  const events = [];
  const controls = {
    '#start-game': { click() {} },
    '#game': { click() {}, screenshot: () => paused ? blank : screens.shift() },
    '#game-pause:enabled': {
      filter({ hasText }) {
        const visible = () => hasText === (paused ? 'Resume' : 'Pause');
        return {
          isVisible: visible,
          waitFor: () => assert.ok(visible()),
          click() {
            assert.ok(visible());
            events.push(hasText);
            paused = !paused;
          },
        };
      },
    },
  };
  const page = {
    goto() {}, locator: selector => controls[selector], isClosed: () => false,
    keyboard: {
      press: key => events.push('press ' + key),
      down: key => events.push('down ' + key),
      up: key => events.push('up ' + key),
    },
  };
  return { page, first, second, events, paused: () => paused };
}

test('screen mode waits for gameplay, captures live frames and asks only while paused', async () => {
  const f = fixture();
  let calls = 0;
  await runScreen({
    page: f.page, limit: 3, log() {}, signal: new AbortController().signal,
    asks: [({ images }) => {
      assert.ok(f.paused());
      calls++;
      assert.deepEqual(images, calls === 1 ? [f.first] : [f.first, f.second]);
      return { move: 'up', fire: true, gameOver: calls === 2 };
    }],
  });
  assert.equal(calls, 2);
  assert.deepEqual(f.events, ['Pause', 'Resume', 'down ArrowUp', 'down z', 'up z', 'up ArrowUp', 'Pause']);
});

test('screen co-op shares paused frames and requests both actions concurrently with separate history', async () => {
  const f = fixture(true);
  const calls = [0, 0];
  const player = (index, color, move) => async ({ images, prompt }) => {
    const step = ++calls[index];
    await Promise.resolve();
    assert.deepEqual(calls, [step, step]);
    assert.ok(f.paused());
    assert.match(prompt, new RegExp('as the ' + color + ' tank'));
    assert.deepEqual(images, step === 1 ? [f.first] : [f.first, f.second]);
    if (step === 2) assert.ok(prompt.includes('Last action: ' + move));
    return { move, fire: false, gameOver: index === 1 && step === 2 };
  };
  await runScreen({
    page: f.page, limit: 6, log() {}, signal: new AbortController().signal,
    asks: [player(0, 'gold', 'right'), player(1, 'green', 'left')],
  });
  assert.deepEqual(calls, [2, 2]);
  assert.deepEqual(f.events, ['press v', 'press Enter', 'Pause', 'Resume',
    'down ArrowRight', 'down a', 'up a', 'up ArrowRight', 'Pause']);
});

test('screen co-op releases both players’ keys when firing fails', async () => {
  const f = fixture(true);
  f.page.keyboard.down = key => {
    f.events.push('down ' + key);
    if (key === 'h') throw new Error('keyboard failed');
  };
  const shoot = () => ({ move: 'up', fire: true, gameOver: false });
  await assert.rejects(runScreen({
    page: f.page, limit: 2, log() {}, signal: new AbortController().signal,
    asks: [shoot, shoot],
  }), /keyboard failed/);
  assert.deepEqual(f.events.slice(-5), ['up h', 'up z', 'up w', 'up ArrowUp', 'Pause']);
});

test('aborting during movement releases the key and pauses the game', async () => {
  const f = fixture();
  const controller = new AbortController();
  f.page.keyboard.down = key => {
    f.events.push('down ' + key);
    controller.abort();
  };
  await assert.rejects(runScreen({
    page: f.page, limit: 1, log() {}, signal: controller.signal,
    asks: [() => ({ move: 'left', fire: true, gameOver: false })],
  }), { name: 'AbortError' });
  assert.deepEqual(f.events, ['Pause', 'Resume', 'down ArrowLeft', 'up ArrowLeft', 'Pause']);
});
