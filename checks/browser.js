// Self-contained browser fixtures. No game assets, external sites or API calls.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runState } from '../src/state.js';
import { runScreen } from '../src/screen.js';

async function fixture(t, html) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }));
  return page;
}

test('state mode handles a shadowed Map and moves while the planner is pending', { timeout: 15000 }, async t => {
  const page = await fixture(t, `<script>
    var Map = function() {}, menu = {}, map = {offsetX: 0, offsetY: 0,
      mapLevel: Array.from({length:26}, () => Array(26).fill(0))};
    var player1 = {x:128, y:384, dir:0, lives:3}, enemyArray = [], bulletArray = [];
    var level = 1, maxEnemy = 20, appearEnemy = 0;
    var gameState = 0, GAME_STATE_MENU = 0, GAME_STATE_START = 1, GAME_STATE_OVER = 2;
    var events = [];
    onkeydown = e => {
      events.push('+' + e.key);
      if (e.key === 'Enter') gameState = GAME_STATE_START;
      if (e.key === 'd') gameState = GAME_STATE_OVER;
    };
    onkeyup = e => events.push('-' + e.key);
  </script>`);
  let calls = 0;
  await runState({
    page, url: 'https://example.invalid/', limit: 1, signal: new AbortController().signal, log() {},
    asks: [async ({ prompt }) => {
      calls++;
      assert.match(prompt, /"remaining":20/);
      await new Promise(resolve => setTimeout(resolve, 120));
      assert.ok(await page.evaluate(() => events.includes('+w')));
      return { mode: 'guard', column: 15, row: 25 };
    }],
  });
  assert.equal(calls, 1);
  assert.equal(await page.evaluate(() => events.join(' ')), '+Enter -Enter +w -w +d -d');
});

test('screen mode sends a live PNG, waits while paused and releases keys', { timeout: 15000 }, async t => {
  const page = await fixture(t, `<button id="start-game">Start</button>
    <div id="game" style="background:#777;width:300px;height:200px">
      <div style="background:#d42;width:100px;height:50px"></div>
      <div style="background:#fd4;width:20px;height:10px"></div>
    </div>
    <button id="game-pause" onclick="this.textContent=this.textContent==='Pause'?'Resume':'Pause'">Pause</button>
    <script>
      var events = [];
      onkeydown = e => events.push('+' + e.key);
      onkeyup = e => events.push('-' + e.key);
    </script>`);
  const paused = () => page.locator('#game-pause').textContent();
  await runScreen({
    page, limit: 1, signal: new AbortController().signal, log() {},
    asks: [async ({ images }) => {
      assert.equal(await paused(), 'Resume');
      assert.equal(images[0].toString('ascii', 1, 4), 'PNG');
      return { move: 'right', fire: true, gameOver: false };
    }],
  });
  assert.equal(await paused(), 'Resume');
  assert.equal(await page.evaluate(() => events.join(' ')), '+ArrowRight +z -z -ArrowRight');
});

test('state co-op keeps P2 active and firing player rounds across stages', { timeout: 15000 }, async t => {
  const page = await fixture(t, `<script>
    var Map = function() {}, menu, player1, player2, enemyArray, bulletArray = [];
    var map = {offsetX: 0, offsetY: 0, mapLevel: Array.from({length:26}, () => Array(26).fill(0))};
    var level = 1, maxEnemy = 20, appearEnemy = 0, events = [], rounds = [];
    var gameState = 0, GAME_STATE_MENU = 0, GAME_STATE_START = 1, GAME_STATE_OVER = 2;
    var BULLET_TYPE_PLAYER = 1, BULLET_TYPE_ENEMY = 2;
    function tank(x) {
      return {x, y:384, dir:0, lives:3, shoot(type) {
        rounds.push([level, this.x, type]);
        this.isShooting = true;
      }};
    }
    function initObject() {
      menu = {playNum:1};
      player1 = tank(128);
      player2 = tank(256);
      enemyArray = [];
    }
    initObject();
    onkeydown = e => {
      events.push('+' + e.key);
      if (gameState === GAME_STATE_MENU) {
        if (e.key === 'ArrowDown') menu.playNum = 2;
        if (e.key === 'Enter' && menu.playNum === 2) gameState = GAME_STATE_START;
      } else if (e.key === 'ArrowUp') {
        enemyArray = [tank(128), tank(256)];
        enemyArray.forEach(t => t.y = 100);
      } else if (e.code === 'Space') {
        player1.shoot(BULLET_TYPE_PLAYER);
      } else if (e.key === 'Enter' && player2.lives > 0) {
        player2.shoot(BULLET_TYPE_ENEMY);
        if (level === 2) gameState = GAME_STATE_OVER;
        else {
          level++;
          initObject();
          if (menu.playNum === 1) player2.lives = 0;
        }
      }
    };
    onkeyup = e => events.push('-' + e.key);
  </script>`);
  let calls = 0;
  const pending = async () => { calls++; return new Promise(() => {}); };
  await runState({
    page, url: 'https://example.invalid/', limit: 4, signal: new AbortController().signal, log() {},
    asks: [pending, pending],
  });
  assert.equal(calls, 2);
  assert.equal(await page.evaluate(() => events.slice(0, 6).join(' ')), '+ArrowDown -ArrowDown +Enter -Enter +w +ArrowUp');
  assert.deepEqual(JSON.parse(await page.evaluate(() => JSON.stringify(rounds))),
    [[1, 128, 1], [1, 256, 1], [2, 128, 1], [2, 256, 1]]);
});

test('screen co-op selects two players and holds both sets of keys in one turn', { timeout: 15000 }, async t => {
  const page = await fixture(t, `<button id="start-game">Start</button>
    <div id="game" tabindex="0" style="background:black;width:300px;height:200px">
      <div id="brick" style="background:#d42;width:100px;height:50px"></div>
      <div id="gold" style="background:#fd4;width:20px;height:10px"></div>
      <div id="green" hidden style="background:#4d4;width:20px;height:10px"></div>
    </div>
    <button id="game-pause" onclick="this.textContent=this.textContent==='Pause'?'Resume':'Pause'">Pause</button>
    <script>
      var events = [], selected = false;
      onkeydown = e => {
        events.push('+' + e.key);
        if (e.key === 'v' && document.activeElement === game) {
          gold.style.marginTop = '20px';
          selected = true;
        }
        if (e.key === 'Enter' && selected) {
          game.style.background = '#777';
          green.hidden = brick.hidden = gold.hidden = !brick.hidden;
        }
      };
      onkeyup = e => events.push('-' + e.key);
    </script>`);
  const paused = () => page.locator('#game-pause').textContent();
  let calls = 0;
  const play = move => async () => {
    calls++;
    assert.equal(await paused(), 'Resume');
    return { move, fire: true, gameOver: false };
  };
  await runScreen({
    page, limit: 3, signal: new AbortController().signal, log() {},
    asks: [play('left'), play('right')],
  });
  assert.equal(page.url(), 'https://www.battlecityplay.com/1985/');
  assert.equal(calls, 2);
  assert.equal(await paused(), 'Resume');
  assert.equal(await page.evaluate(() => events.join(' ')),
    '+v -v +Enter -Enter +Enter -Enter +ArrowLeft +d +z +h -h -z -d -ArrowLeft');
});
