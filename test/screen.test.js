import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { runScreen } from '../src/screen.js';

// Only color swatches. The paused and initial loading frames are entirely black.
function frame(brightness = 0) {
  const png = new PNG({ width: 100, height: 100 });
  png.data.fill(0);
  if (brightness) {
    png.data.fill(Buffer.from([115, 115, 115, 255]), 0, 4000);
    png.data.fill(Buffer.from([brightness, 64, 20, 255]), 4000, 6000);
    png.data.fill(Buffer.from([255, 220, 100, 255]), 6000, 6040);
  }
  return PNG.sync.write(png);
}

function fixture() {
  const blank = frame(), first = frame(180), second = frame(205);
  const screens = [blank, first, second];
  let paused = false;
  const events = [];
  const controls = {
    '#start-game': { click() {} },
    '#game': { screenshot: () => paused ? blank : screens.shift() },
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
    ask({ images }) {
      assert.ok(f.paused());
      calls++;
      assert.deepEqual(images, calls === 1 ? [f.first] : [f.first, f.second]);
      return { move: 'up', fire: true, gameOver: calls === 2 };
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(f.events, ['Pause', 'Resume', 'down ArrowUp', 'down z', 'up z', 'up ArrowUp', 'Pause']);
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
    ask: () => ({ move: 'left', fire: true, gameOver: false }),
  }), { name: 'AbortError' });
  assert.deepEqual(f.events, ['Pause', 'Resume', 'down ArrowLeft', 'up ArrowLeft', 'Pause']);
});
