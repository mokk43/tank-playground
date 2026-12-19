# Tank Playground

One or two LLMs play Battle City in a dedicated Chrome window. Start with **state** for real-time play. Use **screen** to let a vision model choose every move from screenshots on an unmodified site.

## Start

Requires Node.js 22 or later and Google Chrome. From the project directory, run

```sh
npm ci
cp .env.example .env
```

Set `OPENAI_API_KEY` in `.env` or export it in your shell. Keep the key out of source control. The default [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) accepts both text and images.

```sh
npm start -- state --limit 10
npm start -- screen --limit 10
```

Run one command at a time. The bot opens the game, starts a single-player session by default and logs decisions and response times. **Each run can incur API charges.** The default cap is 10 requests, including discarded replies. The browser closes when the run ends. Press Ctrl+C to stop early.

### Two-player co-op

Keep the existing `OPENAI_*` settings for player 1. Add `PLAYER2_OPENAI_MODEL` to `.env` with the second model's ID. Screen mode requires image input from both models.

```dotenv
PLAYER2_OPENAI_MODEL=qwen3.5-flash
PLAYER2_OPENAI_BASE_URL=https://<workspace-id>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
PLAYER2_OPENAI_API_KEY=<your-model-studio-key>
```

This example uses Alibaba Cloud Model Studio in Beijing. Replace the host with your [workspace's API host](https://help.aliyun.com/zh/model-studio/base-url) and supply its key. When both players use the same endpoint, you can omit the second URL and key. A different endpoint requires its own explicit key. See [.env.example](.env.example).

```sh
npm start -- state --players 2 --limit 10
npm start -- screen --players 2 --limit 10
```

**Both players share the request cap.** Co-op requires at least two calls. In state mode each model plans independently, so a faster model may use more calls. In screen mode each turn uses two calls in parallel. A limit of 10 allows five turns, and an odd limit leaves one call unused.

- **State** starts the tanks on opposite approaches to the base. Each model sees its own tank as `player` and the other as `teammate`. The surviving tank keeps playing if the other runs out of lives. The bot corrects two Battle-Tank issues in the co-op tab only. It makes [player 2's shots](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/main.js#L139-L147) damage enemies and preserves two-player selection when the game [recreates the menu between stages](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/main.js#L313-L330). No game files change.
- **Screen** selects 2 PLAYERS from the [normal menu](https://www.battlecityplay.com/1985/) and waits for both tanks. Player 1 controls gold, player 2 green. Both models see the same frames and their own previous action. Play stays paused until both answer, then the bot holds both sets of controls together.

### Real-time play

`state` opens the [Battle-Tank demo](https://battle-tank.vercel.app/) by default. To use a local copy of the same project, point to its entry file with the original scripts and assets alongside it.

```sh
npm start -- state --game /path/to/Battle-Tank/index.html --limit 30
```

A local HTTP URL also works. The adapter depends on this game's JavaScript globals. A different game needs its own adapter. This repository contains only the bot and tests.

The API receives a 26 × 26 text map, tank positions, lives and any power-up. It chooses an objective such as `{"mode":"hunt","column":8,"row":16}`. The controller targets the enemy nearest that position. It can also guard a location, advance through bricks or collect a power-up.

The controller aims for a 20 ms loop and keeps playing while the model responds. It starts by guarding the left approach to the base. It requests another objective two seconds after accepting a plan. Replies older than five seconds or from a previous stage or life are discarded. If the log repeatedly says `discarded stale decision`, the local controller is doing the work. Use a faster endpoint or switch to screen mode.

### Screenshot play

`screen` targets [BattleCityPlay 1985, level 1](https://www.battlecityplay.com/1985/?level=1) and its [default controls](https://www.battlecityplay.com/controls/). The bot uses visible page controls, game-area screenshots and keyboard input. It waits for the level's gray border, bricks and gold tank. It captures the live board and clicks Pause immediately afterward. **A black display while the model thinks is expected.**

The model gets the current game image and, after the first step, the preceding image and last action. It selects a direction or stay, whether to fire, and whether the game has ended. The bot resumes for a nominal 250 ms per action. Capture and browser overhead add game time. Ten solo calls cover roughly 2.5 seconds of commanded input. This mode is slower, uses image tokens and depends on the site's layout, colors and pause behavior. The model can misread game over or miss a projectile.

### Configuration and checks

- `OPENAI_BASE_URL` defaults to `https://api.openai.com/v1`. The Node process sends the key to the configured endpoint. Use a trusted provider with [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create). The bot requests strict JSON Schema by default. For Alibaba Cloud's `qwen3.5-flash`, it automatically disables thinking and requests [JSON Object mode](https://www.alibabacloud.com/help/en/model-studio/qwen-structured-output). The bot validates every reply against the same decision schema locally.
- Without Chrome, run `npx playwright install chromium` and set `BROWSER_CHANNEL=chromium` in `.env`. For browser tests set the same variable in your shell.
- `npm test` checks model requests, input validation, aiming, dodging, navigation and the screen loop. `npm run test:browser` runs both adapters in headless Chrome against synthetic pages. Neither suite needs an API key or accesses a game site.

## How the state adapter works

The adapter targets [d4vucat/Battle-Tank](https://github.com/d4vucat/Battle-Tank/tree/31b338e2367a2c7ad33758e843963d78808bf3bf). The [README](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/README.md) describes running it without a build. These details come from the source at `31b338e`. The game defines its own `Map` constructor, so the adapter reads the snapshot as a JSON string to avoid breaking Playwright’s object serialization.

- **Observe.** The [page](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/index.html#L10-L24) loads classic scripts. Read [globals](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/main.js#L9-L36) in one snapshot. Select scalar fields from `player1`, `player2`, `enemyArray`, `bulletArray` and `prop`. Keep the live [`map.mapLevel[row][col]`](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/map.js#L2-L29) locally. Subtract the board offset (32, 16) from pixel coordinates. The 26 × 26 grid uses 16 px tiles, so a [32 px tank](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/tank.js#L5-L17) needs two tiles of clearance.
- **Control.** For co-op, select two players with ArrowDown. Press Enter to start. Wait for `gameState === GAME_STATE_START`. Use WASD for player 1 and the arrow keys for player 2. [Movement updates facing on a tick](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/main.js#L186-L203), while [Space fires on keydown](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/main.js#L119-L158). Confirm the tank’s direction after turning and [shot availability](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/tank.js#L106-L138) before tapping Space for player 1 or Enter for player 2. Veto shots toward an exposed base. [Even friendly fire can end the game](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/Collision.js#L118-L193).
- **React locally.** The [20 ms loop](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/main.js#L31-L37) advances [bullets by 3 px per tick](https://github.com/d4vucat/Battle-Tank/blob/31b338e2367a2c7ad33758e843963d78808bf3bf/js/bullet.js#L2-L31). A bullet can cross a tank width in 11 ticks, roughly 220 ms at nominal speed. Waiting for an API reply before dodging risks losing that entire window.
