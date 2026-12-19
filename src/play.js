import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createPlayers } from './model.js';
import { runState } from './state.js';
import { runScreen } from './screen.js';

const usage = `npm start -- [state|screen] [--players 1|2] [--limit 10] [--game /path/to/index.html]
  state    Use Battle-Tank's live board and local reflexes (default).
  screen   Use screenshots and pause between turns on BattleCityPlay.
  --game   Local Battle-Tank HTML file or URL for state mode.
  --players  One by default. Set PLAYER2_OPENAI_MODEL for two-player co-op.
  --limit  Maximum total model calls, at least one per player. Ctrl+C stops early.`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      players: { type: 'string', default: '1' }, limit: { type: 'string', default: '10' },
      game: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(usage);
  const [mode = 'state'] = positionals;
  const limit = Number(values.limit);
  if (positionals.length > 1 || !['state', 'screen'].includes(mode) || (values.game !== undefined && mode !== 'state')
      || (values.game !== undefined && !values.game.trim())
      || !['1', '2'].includes(values.players)
      || !Number.isSafeInteger(limit) || limit < Number(values.players)) throw new Error(usage);
  const game = values.game ?? 'https://battle-tank.vercel.app/';
  const url = /^https?:\/\//.test(game) ? game : pathToFileURL(game).href;
  if (existsSync('.env')) process.loadEnvFile();
  const channel = process.env.BROWSER_CHANNEL || 'chrome';
  const stop = new AbortController();
  const { signal } = stop;
  const players = createPlayers(process.env, signal, values.players === '2');
  const browser = await chromium.launch({ channel, headless: false, handleSIGINT: false, handleSIGTERM: false });
  let forceClose;
  function cancel() {
    stop.abort();
    forceClose = setTimeout(() => void browser.close().catch(() => {}), 1500);
    forceClose.unref();
  }
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    page.on('close', () => stop.abort());
    const models = players.map(({ model }, i) => `P${i + 1} ${model}`).join(', ');
    console.log(`${mode} mode, ${models}, up to ${limit} API calls total. Ctrl+C stops the bot.`);
    const run = mode === 'state' ? runState : runScreen;
    await run({ page, asks: players.map(p => p.ask), limit, signal, log: console.log, url });
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    clearTimeout(forceClose);
    stop.abort();
    await browser.close().catch(() => {});
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
