import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { runState } from '../src/state.js';

function createFixture({ menuPresses = 1 } = {}) {
  const events = [];
  let enters = 0;
  let closed = false;
  const tiles = Array.from({ length: 26 }, () => Array(26).fill(0));
  const win = {
    menu: {},
    map: { offsetX: 0, offsetY: 0, mapLevel: tiles },
    player1: { x: 128, y: 384, dir: 0, lives: 3, isProtected: false, isDestroyed: false, isShooting: false },
    enemyArray: [],
    bulletArray: [],
    prop: null,
    level: 1,
    maxEnemy: 20,
    appearEnemy: 0,
    isGameOver: false,
    gameState: 0,
    GAME_STATE_MENU: 0,
    GAME_STATE_START: 1,
    GAME_STATE_OVER: 2,
  };
  const page = {
    async goto() {},
    isClosed: () => closed,
    async evaluate(fn) {
      return runInNewContext(`(${fn})()`, { window: win });
    },
    keyboard: {
      async press(key) {
        events.push('press ' + key);
        if (key === 'Enter' && win.gameState === win.GAME_STATE_MENU && ++enters >= menuPresses) {
          win.gameState = win.GAME_STATE_START;
        }
      },
      async down(key) { events.push('down ' + key); },
      async up(key) { events.push('up ' + key); },
    },
  };
  return { page, win, events, close: () => { closed = true; } };
}

test('state mode retries Enter during startup menu and exits on menu return after play starts', async () => {
  const f = createFixture({ menuPresses: 2 });
  const logs = [];
  await runState({
    page: f.page, url: 'https://example.invalid/', limit: 1, signal: new AbortController().signal,
    log: msg => logs.push(msg),
    async ask() {
      f.win.gameState = f.win.GAME_STATE_MENU;
      return { mode: 'guard', column: 9, row: 22 };
    },
  });
  assert.equal(f.events.filter(e => e === 'press Enter').length, 2);
  assert.ok(logs.includes('Stage 1, lives 3.'));
  assert.ok(logs.includes('Game over.'));
});

test('state mode discards stale replies after life or stage changes and counts them toward limit', async () => {
  const f = createFixture();
  const logs = [];
  let calls = 0;
  await runState({
    page: f.page, url: 'https://example.invalid/', limit: 1, signal: new AbortController().signal,
    log: msg => logs.push(msg),
    async ask() {
      calls++;
      // Drop a life and pick one back up while request is in flight: epoch still invalidates it.
      f.win.player1.lives = 2;
      await new Promise(resolve => setTimeout(resolve, 40));
      f.win.player1.lives = 3;
      await new Promise(resolve => setTimeout(resolve, 40));
      return { mode: 'guard', column: 20, row: 22 };
    },
  });
  assert.equal(calls, 1);
  assert.ok(logs.some(msg => msg.includes('[1/1]') && msg.includes('discarded stale decision.')));
  assert.equal(f.events.filter(e => e.startsWith('down ')).length, f.events.filter(e => e.startsWith('up ')).length);
});

test('state mode discards replies older than 5 seconds and counts them toward limit', async t => {
  const f = createFixture();
  const logs = [];
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  let calls = 0;
  await runState({
    page: f.page, url: 'https://example.invalid/', limit: 1, signal: new AbortController().signal,
    log: msg => logs.push(msg),
    async ask() {
      calls++;
      now += 5001;
      return { mode: 'guard', column: 20, row: 22 };
    },
  });
  assert.equal(calls, 1);
  assert.ok(logs.some(msg => msg.includes('[1/1]') && msg.includes('discarded stale decision.')));
});

test('state mode releases held keys on abort and on model errors', async () => {
  const aborted = createFixture();
  const controller = new AbortController();
  aborted.page.keyboard.down = async key => {
    aborted.events.push('down ' + key);
    controller.abort();
  };
  await runState({
    page: aborted.page, url: 'https://example.invalid/', limit: 2, signal: controller.signal, log() {},
    async ask() {
      return new Promise(() => {});
    },
  });
  assert.deepEqual(aborted.events, ['press Enter', 'down w', 'up w']);

  const errored = createFixture();
  await assert.rejects(runState({
    page: errored.page, url: 'https://example.invalid/', limit: 2, signal: new AbortController().signal, log() {},
    async ask() {
      await new Promise(resolve => setTimeout(resolve, 40));
      throw new Error('API down');
    },
  }), /API down/);
  assert.equal(errored.events.filter(e => e === 'down w').length, 1);
  assert.equal(errored.events.filter(e => e === 'up w').length, 1);
});
