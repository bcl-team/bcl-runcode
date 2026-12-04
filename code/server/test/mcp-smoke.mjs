// Smoke test of the MCP endpoint: loads the built server bundle with the FiveM globals stubbed out.
// Run with `yarn server test` after `yarn build`. The Lua runtime and game clients are simulated here,
// so this covers the HTTP/JSON-RPC layer, the JS server runner and the event protocol, not Lua itself.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const TOKEN = 'test-token-0123456789';

// --- FiveM stubs -----------------------------------------------------------------------------

const convars = {};
const handlers = new Map();
const netSafe = new Set();
const sent = [];
const aces = new Set();
let players = [];
let httpHandler;

const dispatch = (name, source, args) => {
  const previous = global.source;
  global.source = source;
  try {
    (handlers.get(name) ?? []).forEach((handler) => handler(...args));
  } finally {
    global.source = previous;
  }
};

/** Simulates a net event sent by a game client; like FiveM it only reaches handlers registered with onNet. */
const fromClient = (player, name, ...args) => {
  if (!netSafe.has(name)) {
    return false;
  }
  dispatch(name, player, args);
  return true;
};

Object.assign(globalThis, {
  GetConvar: (name, fallback) => convars[name] ?? fallback,
  GetCurrentResourceName: () => 'bcl-runcode',
  SetHttpHandler: (handler) => (httpHandler = handler),
  on: (name, handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
  onNet: (name, handler) => {
    netSafe.add(name);
    globalThis.on(name, handler);
  },
  emit: (name, ...args) => dispatch(name, 0, args),
  emitNet: (name, target, ...args) => {
    sent.push({ name, target: Number(target), args });
    dispatch(`sent:${name}`, 0, [Number(target), ...args]);
  },
  removeEventListener: () => {},
  getPlayers: () => players.map(String),
  GetPlayerName: (id) => `player-${id}`,
  GetPlayerPing: () => 42,
  GetPlayerPed: () => 1000,
  GetVehiclePedIsIn: () => 0,
  IsPlayerAceAllowed: (player, ace) => aces.has(`${player}:${ace}`),
  RegisterCommand: () => {},
  setTick: () => 0,
  clearTick: () => {},
});

const serverLog = console.log;
console.log = () => {}; // scripts mirror their output to the real console, keep the test output readable
console.warn = () => {};

createRequire(import.meta.url)(fileURLToPath(new URL('../../../build/server.js', import.meta.url)));

// --- helpers ---------------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const http = ({ method = 'POST', path = '/mcp', headers = { Authorization: `Bearer ${TOKEN}` }, body = '' } = {}) =>
  new Promise((resolve) => {
    const res = {
      status: 0,
      headers: {},
      writeHead(status, responseHeaders) {
        this.status = status;
        this.headers = responseHeaders ?? {};
      },
      send(data) {
        resolve({ status: this.status, headers: this.headers, body: data ? JSON.parse(data) : undefined });
      },
    };
    const req = {
      address: '127.0.0.1:50000',
      method,
      path,
      headers,
      setDataHandler: (handler) =>
        queueMicrotask(() => handler(typeof body === 'string' ? body : JSON.stringify(body))),
    };
    httpHandler(req, res);
  });

let rpcId = 0;
const rpc = async (method, params) => {
  const id = ++rpcId;
  const { status, body } = await http({ body: { jsonrpc: '2.0', id, method, params } });
  assert.equal(status, 200);
  assert.equal(body.id, id);
  return body;
};

const tool = async (name, args = {}) => {
  const { result } = await rpc('tools/call', { name, arguments: args });
  return { text: result.content[0].text, isError: result.isError === true };
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// --- transport & auth ------------------------------------------------------------------------

test('is hidden until enabled', async () => {
  assert.equal((await http({ body: {} })).status, 404);
  convars.bcl_runcode_mcp_enabled = 'true';
});

test('refuses to work without a proper token', async () => {
  assert.equal((await http({ body: {} })).status, 503);
  convars.bcl_runcode_mcp_token = 'short';
  assert.equal((await http({ body: {} })).status, 503);
  convars.bcl_runcode_mcp_token = TOKEN;
});

test('requires the bearer token', async () => {
  assert.equal((await http({ headers: {} })).status, 401);
  assert.equal((await http({ headers: { Authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await http({ headers: { Authorization: `Bearer ${TOKEN}x` } })).status, 401);
  assert.equal((await http({ headers: { Authorization: TOKEN } })).status, 401);
  // header names are case-insensitive
  assert.equal((await http({ headers: { authorization: `bearer ${TOKEN}` }, method: 'GET' })).status, 405);
});

test('rejects foreign browser origins', async () => {
  const auth = { Authorization: `Bearer ${TOKEN}` };
  assert.equal((await http({ headers: { ...auth, Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await http({ headers: { ...auth, Origin: 'http://localhost.evil.example' } })).status, 403);
  assert.equal((await http({ headers: { ...auth, Origin: 'http://localhost:6274' }, method: 'GET' })).status, 405);
  convars.bcl_runcode_mcp_allowed_origins = 'https://tools.example';
  assert.equal((await http({ headers: { ...auth, Origin: 'https://tools.example' }, method: 'GET' })).status, 405);
});

test('only serves POST /mcp', async () => {
  const get = await http({ method: 'GET' });
  assert.equal(get.status, 405);
  assert.equal(get.headers.Allow, 'POST');
  assert.equal((await http({ path: '/other' })).status, 404);
  assert.equal((await http({ path: '/mcp/', method: 'GET' })).status, 405);
});

test('speaks JSON-RPC', async () => {
  const parse = await http({ body: '{nope' });
  assert.equal(parse.status, 400);
  assert.equal(parse.body.error.code, -32700);

  assert.equal((await http({ body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202);
  assert.equal((await rpc('nope')).error.code, -32601);
  assert.equal((await rpc('tools/call', { name: 'nope' })).error.code, -32602);
  assert.deepEqual((await rpc('ping')).result, {});

  const batch = await http({
    body: [
      { jsonrpc: '2.0', id: 'a', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ],
  });
  assert.deepEqual(batch.body, [{ jsonrpc: '2.0', id: 'a', result: {} }]);
});

test('initializes and lists tools', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'bcl-runcode');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18');

  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(
    tools.map((x) => x.name),
    ['run_code', 'list_players', 'get_script_output', 'stop_script', 'list_scripts'],
  );
  tools.forEach((x) => assert.equal(x.inputSchema.type, 'object'));
});

// --- server-side JS --------------------------------------------------------------------------

test('runs server JS and returns the result and logs', async () => {
  const run = await tool('run_code', {
    language: 'js',
    code: 'console.log("hi", { a: [1, 2] }, undefined); console.warn(new Map([[1, "x"]])); return { sum: 1 + 1, playerId };',
  });
  assert.equal(run.isError, false);
  assert.match(run.text, /^status: ok\nscript_id: default:server:js\nresult: \{ sum: 2, playerId: 0 \}/);
  assert.match(run.text, /\[log\] hi \{ a: \[ 1, 2 \] \} undefined/);
  assert.match(run.text, /\[warn\] Map \{ 1 => "x" \}/);
  assert.match(run.text, /cursor: 2$/);
});

test('reports script errors as tool errors', async () => {
  const thrown = await tool('run_code', { language: 'js', code: 'throw new Error("boom")' });
  assert.equal(thrown.isError, true);
  assert.match(thrown.text, /^status: error/);
  assert.match(thrown.text, /error: Error: boom/);

  const syntax = await tool('run_code', { language: 'js', code: 'return (' });
  assert.equal(syntax.isError, true);
  assert.match(syntax.text, /SyntaxError/);
});

test('validates arguments', async () => {
  for (const args of [
    { language: 'js' },
    { language: 'python', code: 'x' },
    { language: 'js', code: 'x', side: 'moon' },
    { language: 'js', code: 'x', timeout_ms: 1 },
    { language: 'js', code: 'x', script_id: 'has space' },
    { language: 'js', code: 'x', side: 'client' },
    { language: 'js', code: 'x', side: 'client', player: 7 },
    { language: 'js', code: 'x', player: 7 },
  ]) {
    assert.equal((await tool('run_code', args)).isError, true, JSON.stringify(args));
  }
});

test('survives unserializable results', async () => {
  const run = await tool('run_code', {
    language: 'js',
    code: 'const a = { f() {}, big: 10n, s: Symbol("x") }; a.self = a; return a;',
  });
  assert.match(run.text, /result: \{ f: \[Function f\], big: 10n, s: Symbol\(x\), self: \[Circular\] \}/);
});

test('keeps running after the timeout and stores the late result', async () => {
  const run = await tool('run_code', {
    language: 'js',
    script_id: 'slow',
    timeout_ms: 100,
    code: 'await sleep(250); return "late"',
  });
  assert.equal(run.isError, false);
  assert.match(run.text, /^status: running/);
  assert.match((await tool('get_script_output', { script_id: 'slow' })).text, /^running: true/);

  await sleep(300);
  const output = await tool('get_script_output', { script_id: 'slow' });
  assert.match(output.text, /^running: false/);
  assert.match(output.text, /\[info\] Run finished, result: late/);
});

test('collects output of long-lived scripts until they are stopped or re-run', async () => {
  const run = await tool('run_code', {
    language: 'js',
    script_id: 'ticker',
    code: 'let n = 0; setInterval(() => console.log("tick", ++n), 20); return "started"',
  });
  assert.match(run.text, /result: started/);

  await sleep(120);
  const first = await tool('get_script_output', { script_id: 'ticker' });
  const cursor = Number(/cursor: (\d+)$/.exec(first.text)[1]);
  assert.ok(cursor >= 3, first.text);

  await sleep(60);
  const next = await tool('get_script_output', { script_id: 'ticker', since: cursor });
  assert.doesNotMatch(next.text, /tick 1\n/);
  assert.match(next.text, new RegExp(`tick ${cursor + 1}`));

  assert.match((await tool('list_scripts')).text, /ticker\tserver\tjs\t-\tfalse/);

  // re-running the slot disposes the interval of the previous run
  await tool('run_code', { language: 'js', script_id: 'ticker', code: 'return "replaced"' });
  const before = (await tool('get_script_output', { script_id: 'ticker' })).text;
  await sleep(80);
  assert.equal((await tool('get_script_output', { script_id: 'ticker' })).text, before);

  assert.equal((await tool('stop_script', { script_id: 'ticker' })).isError, false);
  assert.equal((await tool('stop_script', { script_id: 'ticker' })).isError, true);
  assert.equal((await tool('get_script_output', { script_id: 'ticker' })).isError, true);
});

test('ends a run that is still going when its slot is re-run or stopped', async () => {
  // disposing a script kills what the run waits on, so the run never reports back on its own
  const code = 'await sleep(60000); return "never"';

  const replaced = tool('run_code', { language: 'js', script_id: 'pending', timeout_ms: 5000, code });
  await sleep(20);
  assert.match((await tool('run_code', { language: 'js', script_id: 'pending', code: 'return 2' })).text, /result: 2/);
  const first = await replaced;
  assert.equal(first.isError, true);
  assert.match(first.text, /error: Interrupted by a new run/);
  assert.match((await tool('list_scripts')).text, /pending\tserver\tjs\t-\tfalse/);

  const stopped = tool('run_code', { language: 'js', script_id: 'pending', timeout_ms: 5000, code });
  await sleep(20);
  await tool('stop_script', { script_id: 'pending' });
  assert.match((await stopped).text, /error: Script was stopped/);
});

// --- server-side Lua (runtime simulated) -----------------------------------------------------

test('talks to the Lua runtime through local events only', async () => {
  assert.equal(netSafe.has('bcl-runcode:internal:done'), false);
  assert.equal(netSafe.has('bcl-runcode:internal:out'), false);

  const stopped = [];
  on('bcl-runcode:internal:lua:stop', (id) => stopped.push(id));
  on('bcl-runcode:internal:lua:run', (requestId, scriptId, code, player) => {
    // a client must not be able to answer for the server
    assert.equal(fromClient(3, 'bcl-runcode:internal:done', requestId, { ok: true, result: 'spoofed' }), false);
    fromClient(3, 'bcl-runcode:mcp:done', requestId, { ok: true, result: 'spoofed' });
    fromClient(3, 'bcl-runcode:mcp:out', scriptId, { method: 'log', timestamp: 'x', text: 'spoofed' });

    emit('bcl-runcode:internal:out', scriptId, { method: 'log', timestamp: '10:00:00', text: `print from ${player}` });
    emit('bcl-runcode:internal:done', requestId, { ok: true, result: `lua(${code})` });
  });

  players = [3];
  const run = await tool('run_code', { language: 'lua', code: 'return 1', player: 3 });
  assert.match(run.text, /^status: ok\nscript_id: default:server:lua:3\nresult: lua\(return 1\)/);
  assert.match(run.text, /\[10:00:00\] \[log\] print from 3/);
  assert.doesNotMatch(run.text, /spoofed/);

  await tool('stop_script', { script_id: 'default:server:lua:3' });
  assert.deepEqual(stopped, ['default:server:lua:3']);
});

// --- client-side (client simulated) ----------------------------------------------------------

test('runs code on a client and only trusts that client', async () => {
  players = [3, 5];
  assert.match((await tool('list_players')).text, /3\tplayer-3\t42\n5\tplayer-5\t42/);

  on('sent:bcl-runcode:mcp:run:lua', (target, requestId, scriptId, code) => {
    assert.equal(target, 5);
    // another player and the server-internal channel must not be able to answer
    fromClient(3, 'bcl-runcode:mcp:done', requestId, { ok: true, result: 'spoofed' });
    fromClient(3, 'bcl-runcode:mcp:out', scriptId, { method: 'log', timestamp: 'x', text: 'spoofed' });

    fromClient(5, 'bcl-runcode:mcp:out', scriptId, { method: 'nonsense', timestamp: '11:00:00', text: 'from client' });
    fromClient(5, 'bcl-runcode:mcp:done', requestId, { ok: false, error: `client failed: ${code}` });
  });

  const run = await tool('run_code', { language: 'lua', side: 'client', player: 5, code: 'error("x")' });
  assert.equal(run.isError, true);
  assert.match(run.text, /^status: error\nscript_id: default:client:lua:5\nerror: client failed: error\("x"\)/);
  assert.match(run.text, /\[11:00:00\] \[log\] from client/);
  assert.doesNotMatch(run.text, /spoofed/);

  sent.length = 0;
  await tool('stop_script', { script_id: 'default:client:lua:5' });
  assert.deepEqual(sent, [{ name: 'bcl-runcode:mcp:stop', target: 5, args: ['default:client:lua:5'] }]);
});

test('fails a pending client run when the player drops', async () => {
  const pending = tool('run_code', { language: 'js', side: 'client', player: 5, code: 'never answered' });
  await sleep(20);
  players = [3];
  dispatch('playerDropped', 5, ['quit']);

  const run = await pending;
  assert.equal(run.isError, true);
  assert.match(run.text, /error: Player 5 disconnected/);
  assert.doesNotMatch((await tool('list_scripts')).text, /default:client:js:5/);
});

// --- in-game editor --------------------------------------------------------------------------

test('gates editor runs behind the ace', async () => {
  const code = { id: 'file-1', language: 'js', code: 'return 1' };

  // server scripts: the code is refused on the server
  sent.length = 0;
  assert.equal(fromClient(3, 'bcl-runcode:run:js:server', 1, code), true);
  await sleep(0);
  assert.deepEqual(
    sent.map((x) => [x.name, x.target]),
    [
      ['bcl-runcode:output', 3],
      ['bcl-runcode:run:done-js', 3],
    ],
  );
  assert.equal(sent[0].args[1].method, 'error');

  // client scripts: the client only asks for the verdict, the code is never sent
  for (const runtime of ['js', 'lua']) {
    sent.length = 0;
    assert.equal(fromClient(3, 'bcl-runcode:authorize', runtime, 4), true);
    assert.deepEqual(sent, [{ name: `bcl-runcode:authorized:${runtime}`, target: 3, args: [4, false] }]);
  }

  aces.add('3:bcl-runcode.use');

  sent.length = 0;
  fromClient(3, 'bcl-runcode:authorize', 'lua', 5);
  fromClient(5, 'bcl-runcode:authorize', 'lua', 6);
  assert.deepEqual(sent, [
    { name: 'bcl-runcode:authorized:lua', target: 3, args: [5, true] },
    { name: 'bcl-runcode:authorized:lua', target: 5, args: [6, false] },
  ]);

  sent.length = 0;
  fromClient(3, 'bcl-runcode:authorize', 'python', 7);
  assert.deepEqual(sent, []);
  assert.equal(netSafe.has('bcl-runcode:run:client'), false);

  sent.length = 0;
  fromClient(3, 'bcl-runcode:run:js:server', 8, code);
  await sleep(10);
  assert.deepEqual(
    sent.map((x) => x.name),
    ['bcl-runcode:output', 'bcl-runcode:run:done-js'],
  );
  assert.deepEqual(sent[0].args[1].data, ['Result:', 1]);

  // the check can be switched off
  aces.clear();
  convars.bcl_runcode_require_ace = 'false';
  sent.length = 0;
  fromClient(3, 'bcl-runcode:authorize', 'js', 9);
  assert.deepEqual(sent, [{ name: 'bcl-runcode:authorized:js', target: 3, args: [9, true] }]);
});

// --- runner ----------------------------------------------------------------------------------

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    serverLog(`ok   ${name}`);
  } catch (e) {
    failed++;
    serverLog(`FAIL ${name}`);
    console.error(e);
  }
}

serverLog(failed ? `\n${failed} of ${tests.length} failed` : `\nall ${tests.length} passed`);
process.exit(failed ? 1 : 0);
