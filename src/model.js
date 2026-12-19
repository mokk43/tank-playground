import Ajv from 'ajv';

const validator = new Ajv();
const validators = new WeakMap();

function getValidator(schema) {
  let validate = validators.get(schema);
  if (!validate) {
    validate = validator.compile(schema);
    validators.set(schema, validate);
  }
  return validate;
}

function chatEndpoint(baseURL) {
  return new URL(baseURL.replace(/\/+$/, '') + '/chat/completions');
}

export function createPlayers(env, signal, twoPlayer) {
  const key = env.OPENAI_API_KEY;
  const model = env.OPENAI_MODEL || 'gpt-5.4-mini';
  const baseURL = env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  const players = [{ model, ask: createModel({ key, model, baseURL, signal }) }];
  if (!twoPlayer) return players;

  const secondModel = env.PLAYER2_OPENAI_MODEL?.trim();
  if (!secondModel) throw new Error('Set PLAYER2_OPENAI_MODEL in .env or your shell for two-player games.');
  const secondURL = env.PLAYER2_OPENAI_BASE_URL || baseURL;
  const secondKey = env.PLAYER2_OPENAI_API_KEY?.trim();
  if (!secondKey && chatEndpoint(secondURL).href !== chatEndpoint(baseURL).href) {
    throw new Error('Set PLAYER2_OPENAI_API_KEY when using a different endpoint for player 2.');
  }
  players.push({
    model: secondModel,
    ask: createModel({ key: secondKey || key, model: secondModel, baseURL: secondURL, signal }),
  });
  return players;
}

export function createModel({ key, model, baseURL, signal }) {
  if (!key) throw new Error('Set OPENAI_API_KEY in .env or your shell. See .env.example.');
  const endpoint = chatEndpoint(baseURL);
  // Model Studio supports JSON objects for Qwen3.5 Flash only with thinking off.
  const qwenFlash = endpoint.hostname.endsWith('.aliyuncs.com')
    && (model === 'qwen3.5-flash' || model === 'qwen3.5-flash-2026-02-23');

  return async function ask({ prompt, images = [], schema }) {
    const validate = getValidator(schema);
    if (qwenFlash) {
      prompt += `\nReturn only a JSON object matching this schema: ${JSON.stringify(schema)}`;
    }
    const content = images.length ? [
      { type: 'text', text: prompt },
      ...images.map(png => ({
        type: 'image_url', image_url: { url: 'data:image/png;base64,' + png.toString('base64') },
      })),
    ] : prompt;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content }],
        ...(qwenFlash
          ? { enable_thinking: false, response_format: { type: 'json_object' } }
          : { response_format: { type: 'json_schema', json_schema: { name: 'decision', strict: true, schema } } }),
      }),
    });
    if (!response.ok) {
      const code = (await response.json().catch(() => null))?.error?.code;
      throw new Error(`Model API returned HTTP ${response.status}${code ? ' (' + code + ')' : ''}. Check endpoint, key and model.`);
    }
    const payload = await response.json().catch(() => null);
    const choice = payload?.choices?.[0];
    if (choice?.finish_reason !== 'stop' || choice.message?.refusal || !choice.message?.content) {
      throw new Error('Model returned no complete decision.');
    }
    let action;
    try {
      action = JSON.parse(choice.message.content);
    } catch {
      throw new Error('Invalid decision: response was not valid JSON.');
    }
    if (!validate(action)) throw new Error('Invalid decision: ' + validator.errorsText(validate.errors));
    return action;
  };
}
