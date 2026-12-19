import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createModel } from './model.js';
import { runState } from './state.js';
import { runScreen } from './screen.js';

const usage = `npm start -- [state|screen] [--limit 10] [--game /path/to/index.html]
  state    Use Battle-Tank's live board and local reflexes (default).
  screen   Use screenshots and pause between turns on BattleCityPlay.
  --game   Local Battle-Tank HTML file or URL for state mode.
  --limit  Maximum model calls. Press Ctrl+C to stop early.`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { limit: { type: 'string', default: '10' }, game: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return console.log(usage);
  const [mode = 'state'] = positionals;
  const limit = Number(values.limit);
  if (positionals.length > 1 || !['state', 'screen'].includes(mode) || (values.game !== undefined && mode !== 'state')
      || (values.game !== undefined && !values.game.trim())
      || !Number.isSafeInteger(limit) || limit < 1) throw new Error(usage);
  const game = values.game ?? 'https://battle-tank.vercel.app/';
  const url = /^https?:\/\//.test(game) ? game : pathToFileURL(game).href;
  if (existsSync('.env')) process.loadEnvFile();
  const key = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL || 'gpt-5.4-mini';
  const baseURL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  const channel = process.env.BROWSER_CHANNEL || 'chrome';
  const stop = new AbortController();
  const { signal } = stop;
  const ask = createModel({ key, model, baseURL, signal });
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
    console.log(`${mode} mode, ${model}, up to ${limit} API calls. Ctrl+C stops the bot.`);
    if (mode === 'state') {
      await runState({ page, ask, limit, signal, log: console.log, url });
    } else {
      await runScreen({ page, ask, limit, signal, log: console.log });
    }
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
