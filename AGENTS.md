# Tank Playground

Build and test the bot for existing single-player and local co-op web games. Keep game code and assets outside this repository. See [README.md](README.md) for setup, supported targets and links to the game source.

## Preserve the two control modes

- **State** (`src/state.js`, `src/tactics.js`). The LLM chooses objectives. Keep navigation, dodging and firing responsive while one model request is pending. Discard stale replies and reset the objective on stage or life changes.
- **Board reads** run inside Battle-Tank, which replaces the native `Map`. Keep `readBoard` self-contained, return snapshots as JSON strings and poll primitive values for readiness. Playwright’s `waitForFunction` can fail on this page.
- **Screen** (`src/screen.js`). Use visible controls and game-area screenshots only. Capture before pausing because the paused display goes black. Confirm pause before calling the model, then resume to execute the action.
- **Both modes** must release held keys on exit, errors and cancellation. Keep API credentials in Node. Validate decisions against the mode’s schema in `src/model.js` before mapping them to allowed controls. Count discarded replies toward `--limit`.

## Verify changes

- Run `npm test` for code changes. Use synthetic boards, frames and model replies for regression tests.
- For browser interaction or timing changes, also run `npm run test:browser`. The fixtures in `checks/browser.js` exercise both modes in headless Chrome without contacting game sites or the model API.
- Reserve live gameplay for explicit requests. It can incur API charges. Use a bounded `--limit` and report live results separately from fixture results.
