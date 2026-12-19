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
    async ask({ prompt }) {
      calls++;
      assert.match(prompt, /"remaining":20/);
      await new Promise(resolve => setTimeout(resolve, 120));
      assert.ok(await page.evaluate(() => events.includes('+w')));
      return { mode: 'guard', column: 15, row: 25 };
    },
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
    async ask({ images }) {
      assert.equal(await paused(), 'Resume');
      assert.equal(images[0].toString('ascii', 1, 4), 'PNG');
      return { move: 'right', fire: true, gameOver: false };
    },
  });
  assert.equal(await paused(), 'Resume');
  assert.equal(await page.evaluate(() => events.join(' ')), '+ArrowRight +z -z -ArrowRight');
});
