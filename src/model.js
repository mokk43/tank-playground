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

export function createModel({ key, model, baseURL, signal }) {
  if (!key) throw new Error('Set OPENAI_API_KEY in .env or your shell. See .env.example.');
  const endpoint = new URL(baseURL.replace(/\/+$/, '') + '/chat/completions');

  return async function ask({ prompt, images = [], schema }) {
    const validate = getValidator(schema);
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
        response_format: { type: 'json_schema', json_schema: { name: 'decision', strict: true, schema } },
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
