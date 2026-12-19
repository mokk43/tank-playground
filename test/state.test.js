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
    menu: { playNum: 1 },
    map: { offsetX: 0, offsetY: 0, mapLevel: tiles },
    player1: { x: 128, y: 384, dir: 0, lives: 3, isProtected: false, isDestroyed: false, isShooting: false },
    player2: { x: 256, y: 384, dir: 0, lives: 3, isProtected: false, isDestroyed: false, isShooting: false },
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
        if (key === 'ArrowDown') win.menu.playNum = 2;
        if (key === 'Enter' && win.gameState === win.GAME_STATE_MENU && ++enters >= menuPresses) {
          if (win.menu.playNum === 1) win.player2.lives = 0;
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
    asks: [async () => {
      f.win.gameState = f.win.GAME_STATE_MENU;
      return { mode: 'guard', column: 9, row: 22 };
    }],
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
    asks: [async () => {
      calls++;
      // Drop a life and pick one back up while request is in flight: epoch still invalidates it.
      f.win.player1.lives = 2;
      await new Promise(resolve => setTimeout(resolve, 40));
      f.win.player1.lives = 3;
      await new Promise(resolve => setTimeout(resolve, 40));
      return { mode: 'guard', column: 20, row: 22 };
    }],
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
    asks: [async () => {
      calls++;
      now += 5001;
      return { mode: 'guard', column: 20, row: 22 };
    }],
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
    asks: [async () => new Promise(() => {})],
  });
  assert.deepEqual(aborted.events, ['press Enter', 'down w', 'up w']);

  const errored = createFixture();
  await assert.rejects(runState({
    page: errored.page, url: 'https://example.invalid/', limit: 2, signal: new AbortController().signal, log() {},
    asks: [async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      throw new Error('API down');
    }],
  }), /API down/);
  assert.equal(errored.events.filter(e => e === 'down w').length, 1);
  assert.equal(errored.events.filter(e => e === 'up w').length, 1);
});

test('co-op invalidates only the eliminated tank’s plan and keeps the survivor playing', { timeout: 3000 }, async () => {
  const { page, win, events } = createFixture();
  const logs = [], requests = [];
  const target = { mode: 'guard', column: 20, row: 25 };
  page.keyboard.down = async key => {
    events.push('down ' + key);
    if (key === 'ArrowRight') win.player2.lives = 0;
  };
  await runState({
    page, url: 'https://example.invalid/', limit: 2, signal: new AbortController().signal,
    log: msg => logs.push(msg),
    asks: [
      async ({ prompt }) => {
        requests.push(prompt);
        win.player1.lives = 0;
        return target;
      },
      async ({ prompt }) => {
        requests.push(prompt);
        return target;
      },
    ],
  });
  assert.equal(requests.length, 2);
  for (const [i, prompt] of requests.entries()) {
    assert.match(prompt, new RegExp('Player ' + (i + 1)));
    const board = JSON.parse(prompt.split('Current board: ')[1]);
    assert.equal(board.player.column, i ? 17 : 9);
    assert.equal(board.teammate.column, i ? 9 : 17);
    assert.equal(board.teammate.lives, 3);
  }
  assert.ok(logs.some(msg => /P1 .*discarded stale/.test(msg)));
  assert.ok(logs.some(msg => /P2 .*guard at/.test(msg)));
  assert.equal(logs.at(-1), 'Game over.');
  assert.deepEqual(events, [
    'press ArrowDown', 'press Enter', 'down w', 'down ArrowUp',
    'up w', 'up ArrowUp', 'down ArrowRight', 'up ArrowRight',
  ]);
});

test('both tanks release their keys when either planner fails or the run is cancelled', async () => {
  for (const abort of [false, true]) {
    const { page, events } = createFixture();
    const controller = new AbortController();
    const run = runState({
      page, url: 'https://example.invalid/', limit: 2, signal: controller.signal, log() {},
      asks: [
        async () => new Promise(() => {}),
        async () => {
          if (abort) controller.abort();
          else throw new Error('second planner failed');
        },
      ],
    });
    if (abort) await run;
    else await assert.rejects(run, /second planner failed/);
    assert.deepEqual(events.slice(2), ['down w', 'down ArrowUp', 'up w', 'up ArrowUp']);
  }
});

test('co-op awaits the second tank’s key release even if the first key-up fails', async () => {
  const { page, events } = createFixture();
  const controller = new AbortController();
  page.keyboard.up = async key => {
    if (key === 'w') throw new Error('first key-up failed');
    await new Promise(resolve => setTimeout(resolve, 25));
    events.push('up ' + key);
  };
  await runState({
    page, url: 'https://example.invalid/', limit: 2, signal: controller.signal, log() {},
    asks: [
      async () => new Promise(() => {}),
      async () => { controller.abort(); },
    ],
  });
  assert.deepEqual(events.slice(2), ['down w', 'down ArrowUp', 'up ArrowUp']);
});

test('P2 replans while P1 is pending and a stage change resets both objectives', { timeout: 3000 }, async () => {
  const { page, win, events } = createFixture();
  const logs = [];
  const first = Promise.withResolvers();
  const target = { mode: 'guard', column: 20, row: 25 };
  let calls = 0;
  page.keyboard.down = async key => {
    events.push('down ' + key);
    if (key === 'ArrowRight') win.level++;
  };
  await runState({
    page, url: 'https://example.invalid/', limit: 3, signal: new AbortController().signal,
    log(msg) {
      logs.push(msg);
      if (msg.includes('discarded stale')) win.gameState = win.GAME_STATE_OVER;
    },
    asks: [
      async () => { calls++; return first.promise; },
      async ({ prompt }) => {
        calls++;
        if (win.level === 2) {
          assert.ok(prompt.includes('Previous objective: {"mode":"guard","column":17,"row":22}'));
          first.resolve(target);
          return { mode: 'guard', column: 17, row: 22 };
        }
        return target;
      },
    ],
  });
  assert.equal(calls, 3);
  assert.ok(logs.some(msg => /P1 .*discarded stale/.test(msg)));
  assert.equal(events.filter(e => e === 'down ArrowUp').length, 2);
  assert.ok(!events.includes('down d'));
});
