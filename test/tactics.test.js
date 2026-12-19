import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readBoard, summarize, decide } from '../src/tactics.js';

const guard = { mode: 'guard', column: 11, row: 11 };
function board() {
  return {
    level: 1, lives: 3, remaining: 20, gameOver: false,
    player: { x: 160, y: 160, dir: 'up', ready: true, protected: false },
    enemies: [], bullets: [], prop: null,
    tiles: Array.from({ length: 26 }, () => Array(26).fill(0)),
  };
}

test('page observation drops circular game objects, own shots and destroyed tanks', () => {
  const window = {
    gameState: 1, GAME_STATE_START: 2, map: { mapLevel: board().tiles, offsetX: 32, offsetY: 16 },
    level: 1, player1: { x: 161, y: 401, dir: 0, lives: 3, isProtected: true },
    enemyArray: [{ isDestroyed: true }, { x: 32, y: 16, dir: 1, lives: 2 }],
    bulletArray: [{ owner: { isAI: true }, x: 100, y: 70, dir: 3 }, { owner: { isAI: false } }],
    appearEnemy: 2, maxEnemy: 20,
  };
  window.player1.ctx = window;
  const observe = () => runInNewContext(`(${readBoard})()`, { window });
  assert.equal(observe(), null);
  window.GAME_STATE_MENU = 0;
  window.GAME_STATE_OVER = 3;
  window.gameState = 0;
  assert.equal(observe(), 'menu');
  window.gameState = 3;
  assert.equal(observe(), 'over');
  window.gameState = 2;
  const b = JSON.parse(observe());
  assert.deepEqual(b.bullets, [{ x: 68, y: 54, dir: 'right' }]);
  assert.equal(b.remaining, 19);
  b.tiles[0][0] = 99;
  const state = summarize(b);
  assert.deepEqual(state.player, { column: 9, row: 25, dir: 'up', protected: true });
  assert.equal(state.enemies.length, 1);
  assert.equal(state.terrain[0].length, 26);
});

test('a one-tile gap forces a detour, then the tank aligns before turning', () => {
  const b = board();
  b.tiles[9][10] = 2;
  const north = { mode: 'guard', column: 11, row: 4 };
  assert.equal(decide(b, north).move, 'right');
  b.player.x = 170;
  assert.equal(decide(b, north).move, 'right');
  b.player.x = 176;
  assert.equal(decide(b, north).move, 'up');
});

test('turn first, then shoot after observing the new facing and an available shot', () => {
  const b = board();
  b.enemies.push({ x: 288, y: 160 });
  assert.deepEqual(decide(b, guard), { move: 'right', fire: false });
  b.player.dir = 'right';
  assert.deepEqual(decide(b, guard), { move: 'stay', fire: true });
  b.player.ready = false;
  assert.equal(decide(b, guard).fire, false);
});

test('friendly fire veto includes shots grazing the base beyond a moving target', () => {
  const b = board();
  b.player.dir = 'down';
  b.enemies.push({ x: 160, y: 240 });
  b.tiles[24][10] = 8;
  assert.equal(decide(b, guard).fire, false);
  b.tiles[24][10] = 0;
  assert.equal(decide(b, guard).fire, true);
  b.tiles[13][11] = 2;
  assert.equal(decide(b, guard).fire, false);
});

test('dodge toward the open side unless protected or behind cover', () => {
  const b = board();
  b.tiles[10][12] = 2;
  b.bullets.push({ x: 173, y: 113, dir: 'down' });
  assert.equal(decide(b, guard).move, 'left');
  b.player.protected = true;
  assert.equal(decide(b, guard).move, 'stay');
  b.player.protected = false;
  b.tiles[9][11] = 1;
  assert.equal(decide(b, guard).move, 'stay');
});

test('collect follows the power-up and advance can breach nearby bricks', () => {
  const b = board();
  b.prop = { x: 32, y: 160, type: 'life' };
  assert.equal(decide(b, { ...guard, mode: 'collect' }).move, 'left');
  b.tiles[9][10] = 1;
  assert.equal(decide(b, { ...guard, mode: 'advance', row: 2 }).fire, true);
  assert.equal(decide(b, { ...guard, row: 2 }).fire, false);
});

test('hunt selects the enemy near the requested tile and leaves base cover intact', () => {
  const b = board();
  b.enemies = [{ x: 320, y: 32 }, { x: 112, y: 288 }];
  const hunt = { mode: 'hunt', column: 9, row: 20 };
  assert.equal(decide(b, hunt).move, 'down');
  b.player.x = 160;
  b.player.y = 336;
  b.player.dir = 'down';
  b.tiles[23][11] = 1;
  assert.equal(decide(b, { mode: 'advance', column: 11, row: 25 }).fire, false);
});

test('shot stops raycast at steel or brick walls shielding the base', () => {
  const b = board();
  b.player.x = 176;
  b.player.y = 32;
  b.player.dir = 'down';
  b.enemies.push({ x: 176, y: 128 });
  b.tiles[24][12] = 9;
  b.tiles[24][13] = 8;
  b.tiles[25][12] = 8;
  b.tiles[25][13] = 8;
  assert.equal(decide(b, { mode: 'guard', column: 12, row: 3 }).fire, false);
  b.tiles[16][11] = 2;
  b.tiles[16][12] = 2;
  assert.equal(decide(b, { mode: 'guard', column: 12, row: 3 }).fire, true);
  b.tiles[16][11] = 1;
  b.tiles[16][12] = 1;
  assert.equal(decide(b, { mode: 'guard', column: 12, row: 3 }).fire, true);
});

test('evade checks middle tile when tank spans three tiles and checks full bullet width', () => {
  const b = board();
  b.player.x = 168;
  b.player.y = 160;
  b.player.dir = 'right';
  b.bullets.push({ x: 120, y: 173, dir: 'right' });
  b.tiles[9][11] = 2;
  assert.equal(decide(b, guard).move, 'down');

  const cover = board();
  cover.bullets.push({ x: 173, y: 113, dir: 'down' });
  cover.tiles[9][10] = 1;
  assert.equal(decide(cover, guard).move, 'stay');
});

test('evade prioritizes the soonest incoming bullet', () => {
  const b = board();
  b.bullets.push(
    { x: 173, y: 100, dir: 'down' },
    { x: 118, y: 173, dir: 'right' },
  );
  assert.equal(decide(b, guard).move, 'down');
});
