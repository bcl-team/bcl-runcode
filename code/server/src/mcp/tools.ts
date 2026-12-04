import type { TRunResult } from '@lib/shared';
import {
  getScriptOutput,
  isPlayerOnline,
  listScripts,
  runScript,
  ScriptError,
  stopScript,
  TLanguage,
  TLogEntry,
  TSide,
} from './scripts';

export type TToolResult = {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
};

type TArgs = Record<string, unknown>;

type TTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: TArgs) => Promise<TToolResult> | TToolResult;
};

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_LOGS_LENGTH = 30_000;
const SCRIPT_ID_PATTERN = /^[\w.:-]{1,64}$/;

/** Thrown for bad tool arguments, reported to the model as a tool error it can fix. */
class ArgumentError extends Error {}

const text = (value: string, isError = false): TToolResult => ({
  content: [{ type: 'text', text: value }],
  ...(isError ? { isError: true } : {}),
});

const readEnum = <T extends string>(args: TArgs, key: string, values: readonly T[], fallback?: T): T => {
  const value = args[key];
  if (value === undefined && fallback !== undefined) {
    return fallback;
  }
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new ArgumentError(`"${key}" must be one of: ${values.join(', ')}`);
  }
  return value as T;
};

const readInt = (args: TArgs, key: string, fallback: number, min: number, max: number): number => {
  const value = args[key];
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ArgumentError(`"${key}" must be an integer between ${min} and ${max}`);
  }
  return value;
};

const readScriptId = (args: TArgs, required: boolean): string | undefined => {
  const value = args.script_id;
  if (value === undefined || value === null) {
    if (required) {
      throw new ArgumentError('"script_id" is required');
    }
    return undefined;
  }
  if (typeof value !== 'string' || !SCRIPT_ID_PATTERN.test(value)) {
    throw new ArgumentError('"script_id" must be 1-64 characters of letters, digits, "_", ".", ":" or "-"');
  }
  return value;
};

const formatLogs = (logs: TLogEntry[]): string => {
  if (!logs.length) {
    return 'logs: (none)';
  }

  const lines = logs.map((log) => `[${log.timestamp}] [${log.method}] ${log.text}`);
  let length = 0;
  let start = lines.length;
  // keep the most recent lines when the output is too large
  while (start > 0 && length + lines[start - 1].length + 1 <= MAX_LOGS_LENGTH) {
    length += lines[--start].length + 1;
  }

  const skipped = start > 0 ? [`… ${start} earlier line(s) omitted`] : [];
  return [`logs (${logs.length}):`, ...skipped, ...lines.slice(start)].join('\n');
};

const formatRun = (id: string, result: TRunResult | null, timeoutMs: number): string[] => {
  if (!result) {
    return [
      `status: running (did not finish within ${timeoutMs} ms)`,
      `script_id: ${id}`,
      'note: use get_script_output to read further output and the final result, or stop_script to dispose it',
    ];
  }
  return result.ok
    ? ['status: ok', `script_id: ${id}`, `result: ${result.result}`]
    : ['status: error', `script_id: ${id}`, `error: ${result.error}`];
};

const runCode = async (args: TArgs): Promise<TToolResult> => {
  if (typeof args.code !== 'string' || !args.code.trim()) {
    throw new ArgumentError('"code" must be a non-empty string');
  }

  const language = readEnum<TLanguage>(args, 'language', ['lua', 'js']);
  const side = readEnum<TSide>(args, 'side', ['server', 'client'], 'server');
  const player = readInt(args, 'player', 0, 1, 65535);
  const timeoutMs = readInt(args, 'timeout_ms', DEFAULT_TIMEOUT_MS, 100, MAX_TIMEOUT_MS);
  const scriptId = readScriptId(args, false);

  if (side === 'client' && !player) {
    throw new ArgumentError('"player" is required when side is "client", call list_players to find one');
  }
  if (player && !isPlayerOnline(player)) {
    throw new ArgumentError(`Player ${player} is not online, call list_players to see who is`);
  }

  const outcome = await runScript(scriptId, { language, side, player }, args.code, timeoutMs);
  const lines = [
    ...formatRun(outcome.id, outcome.result, timeoutMs),
    formatLogs(outcome.logs),
    `cursor: ${outcome.cursor}`,
  ];

  return text(lines.join('\n'), outcome.result?.ok === false);
};

const listPlayers = (): TToolResult => {
  const players = getPlayers().map((id) => `${id}\t${GetPlayerName(id)}\t${GetPlayerPing(id)}`);
  return text(players.length ? ['id\tname\tping', ...players].join('\n') : 'No players online');
};

const stop = (args: TArgs): TToolResult => {
  const id = readScriptId(args, true);
  return stopScript(id) ? text(`Script "${id}" stopped`) : text(`Unknown script_id "${id}"`, true);
};

const getOutput = (args: TArgs): TToolResult => {
  const id = readScriptId(args, true);
  const since = readInt(args, 'since', 0, 0, Number.MAX_SAFE_INTEGER);
  const output = getScriptOutput(id, since);

  return text([`running: ${output.running > 0}`, formatLogs(output.logs), `cursor: ${output.cursor}`].join('\n'));
};

const scripts = (): TToolResult => {
  const list = listScripts();
  if (!list.length) {
    return text('No scripts');
  }
  return text(
    [
      'script_id\tside\tlanguage\tplayer\trunning\tcursor',
      ...list.map((x) => [x.id, x.side, x.language, x.player || '-', x.running > 0, x.cursor].join('\t')),
    ].join('\n'),
  );
};

const tools: TTool[] = [
  {
    name: 'run_code',
    description: [
      'Execute Lua or JavaScript inside the running FiveM/RedM server, or inside the game client of a connected player.',
      'The code is the body of a function: use `return <value>` to get a value back. All natives and globals of the chosen runtime are available.',
      'JS runs as an async function body (top-level `await` works). Lua runs as a chunk inside a coroutine (`Citizen.Wait` works).',
      'Output of `print` (Lua) and `console.*` (JS) is captured and returned as logs.',
      'Injected helpers: playerId, playerPed, currentVehicle, lastVehicle, sleep(ms), waitUntil(predicate, maxMs);',
      'client only: serverId, requestModel(model), requestAnimDict(dict). On the server the player helpers are only set when `player` is passed.',
      'Event handlers, ticks, timers and commands registered by the code stay alive after the call returns.',
      'They are disposed when the same script_id is run again or when stop_script is called.',
      'A synchronous infinite loop cannot be interrupted and freezes the whole runtime, always yield inside loops.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Source code to execute (a function body).' },
        language: { type: 'string', enum: ['lua', 'js'] },
        side: { type: 'string', enum: ['server', 'client'], default: 'server' },
        player: {
          type: 'integer',
          description:
            'Server id of a connected player. Required for side "client" (the client to run on). ' +
            'Optional for side "server": sets playerId/playerPed/... to that player.',
        },
        script_id: {
          type: 'string',
          description:
            'Slot to run in. Re-running a slot disposes what its previous run registered. ' +
            'Omit to use a default slot per side/language/player; pass distinct ids to keep several scripts alive.',
        },
        timeout_ms: {
          type: 'integer',
          default: DEFAULT_TIMEOUT_MS,
          maximum: MAX_TIMEOUT_MS,
          description: 'How long to wait for the code to finish. The code keeps running after the timeout.',
        },
      },
      required: ['code', 'language'],
    },
    handler: runCode,
  },
  {
    name: 'list_players',
    description: 'List connected players with their server ids, to pick a `player` for run_code.',
    inputSchema: { type: 'object', properties: {} },
    handler: listPlayers,
  },
  {
    name: 'get_script_output',
    description:
      'Read console output a script produced after run_code returned (from ticks, event handlers, timers, ' +
      'or a run that timed out). Pass the `cursor` of the previous call as `since` to get only new lines.',
    inputSchema: {
      type: 'object',
      properties: {
        script_id: { type: 'string' },
        since: { type: 'integer', default: 0, description: 'Return only lines after this cursor.' },
      },
      required: ['script_id'],
    },
    handler: getOutput,
  },
  {
    name: 'stop_script',
    description:
      'Dispose a script: removes the event handlers, ticks, timers and commands it registered and drops its output. ' +
      'Code that is in the middle of executing is not interrupted.',
    inputSchema: {
      type: 'object',
      properties: { script_id: { type: 'string' } },
      required: ['script_id'],
    },
    handler: stop,
  },
  {
    name: 'list_scripts',
    description: 'List script slots created through run_code that have not been stopped.',
    inputSchema: { type: 'object', properties: {} },
    handler: scripts,
  },
];

export const listTools = (): Omit<TTool, 'handler'>[] =>
  tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

export const hasTool = (name: unknown): boolean => tools.some((tool) => tool.name === name);

export const callTool = async (name: string, args: unknown): Promise<TToolResult> => {
  const tool = tools.find((x) => x.name === name);

  try {
    return await tool.handler((args ?? {}) as TArgs);
  } catch (e) {
    if (e instanceof ArgumentError || e instanceof ScriptError) {
      return text(e.message, true);
    }
    throw e;
  }
};
