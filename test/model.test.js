import test from 'node:test';
import assert from 'node:assert/strict';
import { createModel, createPlayers } from '../src/model.js';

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

test('solo play ignores player 2 settings and co-op requires a second model', () => {
  const env = { OPENAI_API_KEY: 'first', PLAYER2_OPENAI_BASE_URL: 'invalid' };
  const { signal } = new AbortController();
  const players = createPlayers(env, signal, false);
  assert.deepEqual(players.map(p => p.model), ['gpt-5.4-mini']);
  assert.throws(() => createPlayers(env, signal, true), /PLAYER2_OPENAI_MODEL/);
});

test('player 2 shares credentials only at the same endpoint', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply('{"move":"up"}'));
  const { signal } = new AbortController();
  const env = {
    OPENAI_API_KEY: 'first', OPENAI_MODEL: 'model-1', OPENAI_BASE_URL: 'https://one.invalid/v1/',
    PLAYER2_OPENAI_MODEL: 'model-2',
  };
  const request = { prompt: 'Take a turn', schema };
  const players = createPlayers(env, signal, true);
  await Promise.all(players.map(p => p.ask(request)));
  env.PLAYER2_OPENAI_BASE_URL = 'https://two.invalid/v1';
  assert.throws(() => createPlayers(env, signal, true), /PLAYER2_OPENAI_API_KEY/);
  env.PLAYER2_OPENAI_API_KEY = 'second';
  await createPlayers(env, signal, true)[1].ask(request);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url, init] }) =>
    [url.href, init.headers.Authorization, JSON.parse(init.body).model]), [
    ['https://one.invalid/v1/chat/completions', 'Bearer first', 'model-1'],
    ['https://one.invalid/v1/chat/completions', 'Bearer first', 'model-2'],
    ['https://two.invalid/v1/chat/completions', 'Bearer second', 'model-2'],
  ]);
});

test('Alibaba Qwen3.5 Flash uses non-thinking JSON mode for P2 text and images only', async t => {
  const env = {
    OPENAI_API_KEY: 'first', OPENAI_BASE_URL: 'https://one.invalid/v1',
    PLAYER2_OPENAI_MODEL: 'qwen3.5-flash', PLAYER2_OPENAI_API_KEY: 'second',
    PLAYER2_OPENAI_BASE_URL: 'https://example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
  };
  const [first, second] = createPlayers(env, new AbortController().signal, true);
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply('{"move":"up"}'));
  const request = { prompt: 'Play as Player 2', schema };
  await first.ask({ prompt: 'Play as Player 1', schema });
  assert.deepEqual(await second.ask(request), { move: 'up' });
  await second.ask({ ...request, images: [Buffer.from('png')] });
  const [p1, text, vision] = fetch.mock.calls.map(call => JSON.parse(call.arguments[1].body));
  assert.equal(p1.response_format.type, 'json_schema');
  assert.ok(!('enable_thinking' in p1));
  for (const body of [text, vision]) {
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.equal(body.enable_thinking, false);
  }
  assert.ok(text.messages[0].content.includes(request.prompt));
  assert.match(text.messages[0].content, /JSON/);
  assert.ok(text.messages[0].content.includes(JSON.stringify(schema)));
  assert.equal(vision.messages[0].content[0].text, text.messages[0].content);
  assert.equal(vision.messages[0].content[1].image_url.url, 'data:image/png;base64,cG5n');
  fetch.mock.mockImplementationOnce(async () => reply('{"move":"Escape"}'));
  await assert.rejects(second.ask(request), /Invalid decision/);
  assert.equal(fetch.mock.callCount(), 4);
});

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
