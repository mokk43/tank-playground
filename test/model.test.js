import test from 'node:test';
import assert from 'node:assert/strict';
import { createModel } from '../src/model.js';

const schema = {
  type: 'object', properties: { move: { type: 'string', enum: ['up', 'stay'] } },
  required: ['move'], additionalProperties: false,
};
const model = () => createModel({
  key: 'fake', model: 'test-model', baseURL: 'https://example.invalid/v1/', signal: new AbortController().signal,
});
function reply(content) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
}

test('text and vision decisions use the configured chat endpoint and strict schema', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply('{"move":"up"}'));
  const ask = model();
  const prompt = 'Take a turn';
  assert.deepEqual(await ask({ prompt, schema }), { move: 'up' });
  await ask({ prompt, schema, images: [Buffer.from('png')] });
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url.href, 'https://example.invalid/v1/chat/completions');
  assert.equal(init.headers.Authorization, 'Bearer fake');
  const text = JSON.parse(init.body);
  assert.equal(text.model, 'test-model');
  assert.equal(text.messages[0].content, prompt);
  assert.equal(text.response_format.json_schema.strict, true);
  assert.deepEqual(text.response_format.json_schema.schema, schema);
  const image = JSON.parse(fetch.mock.calls[1].arguments[1].body);
  assert.equal(image.messages[0].content[1].image_url.url, 'data:image/png;base64,cG5n');
});

test('rejects unexpected keys, unsupported actions, incomplete replies and API errors', async t => {
  const responses = [
    reply('{"move":"up","key":"Escape"}'), reply('{"move":"Escape"}'), reply('not json'),
    reply(''), new Response('<html>bad gateway</html>', { status: 200 }),
    Response.json({ choices: [{ finish_reason: 'stop', message: { refusal: 'no' } }] }),
    Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const ask = model();
  for (const error of [
    /Invalid decision/, /Invalid decision/, /not valid JSON/,
    /no complete/, /no complete/, /no complete/, /401.*invalid_api_key/,
  ]) {
    await assert.rejects(ask({ prompt: 'x', schema }), error);
  }
  assert.throws(() => createModel({ key: '', model: 'm', baseURL: 'https://example.invalid', signal: new AbortController().signal }), /OPENAI_API_KEY/);
});
