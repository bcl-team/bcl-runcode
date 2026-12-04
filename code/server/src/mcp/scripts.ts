import { MAX_LOG_LENGTH, MAX_VALUE_LENGTH, Script, toRunResult, toScriptLog, truncate } from '@lib/shared';
import type { TRunResult, TScriptLog } from '@lib/shared';
import { createContext } from '../context';

export type TLanguage = 'js' | 'lua';
export type TSide = 'server' | 'client';

export type TTarget = {
  language: TLanguage;
  side: TSide;
  /** Server id of the player: the client to run on, or the player context for server runs. 0 = none. */
  player: number;
};

export type TLogEntry = TScriptLog & { seq: number };

export type TScriptInfo = TTarget & { id: string; running: number; cursor: number };

export type TRunOutcome = {
  id: string;
  /** null when the run did not finish within the timeout and is still going. */
  result: TRunResult | null;
  logs: TLogEntry[];
  cursor: number;
};

type TEntry = TTarget & {
  id: string;
  logs: TLogEntry[];
  seq: number;
  running: number;
  script?: Script;
};

type TPending = {
  entry: TEntry;
  /** Player that is allowed to answer this request, null when the answer comes from this server. */
  source: number | null;
  settle: (result: TRunResult) => void;
};

const MAX_SCRIPTS = 64;
const MAX_LOGS = 500;
const LOG_METHODS: TScriptLog['method'][] = ['log', 'debug', 'info', 'warn', 'error'];

const entries = new Map<string, TEntry>();
const pending = new Map<number, TPending>();
let lastRequestId = 0;

export class ScriptError extends Error {}

const now = (): string => new Date().toLocaleTimeString('en-GB');

const pushLog = (entry: TEntry, log: TScriptLog): void => {
  entry.logs.push({ ...log, seq: ++entry.seq });
  if (entry.logs.length > MAX_LOGS) {
    entry.logs.splice(0, entry.logs.length - MAX_LOGS);
  }
};

const sameTarget = (a: TTarget, b: TTarget): boolean =>
  a.language === b.language && a.side === b.side && a.player === b.player;

const defaultId = (target: TTarget): string =>
  `default:${target.side}:${target.language}${target.player ? `:${target.player}` : ''}`;

/**
 * Ends the runs of the entry that are still going. Stopping a script kills whatever it was waiting on,
 * so such a run never reports back on its own.
 */
const interrupt = (entry: TEntry, reason: string): void => {
  [...pending.values()]
    .filter((request) => request.entry === entry)
    .forEach((request) => request.settle({ ok: false, error: reason }));
};

const dispose = (entry: TEntry): void => {
  entries.delete(entry.id);
  interrupt(entry, 'Script was stopped');

  if (entry.side === 'client') {
    emitNet('bcl-runcode:mcp:stop', entry.player, entry.id);
  } else if (entry.language === 'lua') {
    emit('bcl-runcode:internal:lua:stop', entry.id);
  } else {
    entry.script?.cleanup();
  }
};

const acquire = (id: string | undefined, target: TTarget): TEntry => {
  const scriptId = id ?? defaultId(target);
  const existing = entries.get(scriptId);

  if (existing) {
    if (sameTarget(existing, target)) {
      return existing;
    }
    dispose(existing);
  }

  if (entries.size >= MAX_SCRIPTS) {
    throw new ScriptError(`Too many scripts (${MAX_SCRIPTS}). Stop some of them with stop_script first.`);
  }

  const entry: TEntry = { ...target, id: scriptId, logs: [], seq: 0, running: 0 };
  entries.set(scriptId, entry);
  return entry;
};

const runServerJs = (requestId: number, entry: TEntry, code: string): void => {
  if (entry.script) {
    entry.script.cleanup();
  } else {
    entry.script = new Script(entry.id, createContext(entry.player));
    entry.script.on('out', (output) => pushLog(entry, toScriptLog(output)));
  }

  entry.script.execute(code, { silent: true }).then((res) => pending.get(requestId)?.settle(toRunResult(res)));
};

const dispatch = (requestId: number, entry: TEntry, code: string): void => {
  if (entry.side === 'client') {
    emitNet(`bcl-runcode:mcp:run:${entry.language}`, entry.player, requestId, entry.id, code);
  } else if (entry.language === 'lua') {
    emit('bcl-runcode:internal:lua:run', requestId, entry.id, code, entry.player);
  } else {
    runServerJs(requestId, entry, code);
  }
};

export const isPlayerOnline = (player: number): boolean => getPlayers().includes(player.toString());

/**
 * Runs `code` in the script slot `id` (a default per-target slot when omitted).
 * Running in an existing slot first disposes everything the previous run registered.
 */
export const runScript = (
  id: string | undefined,
  target: TTarget,
  code: string,
  timeoutMs: number,
): Promise<TRunOutcome> => {
  const entry = acquire(id, target);
  interrupt(entry, 'Interrupted by a new run in the same script slot');
  const since = entry.seq;
  const requestId = ++lastRequestId;

  return new Promise<TRunOutcome>((resolve) => {
    let timedOut = false;

    const finish = (result: TRunResult | null): void =>
      resolve({
        id: entry.id,
        result,
        logs: entry.logs.filter((log) => log.seq > since),
        cursor: entry.seq,
      });

    const timer = setTimeout(() => {
      timedOut = true;
      finish(null);
    }, timeoutMs);

    entry.running++;
    pending.set(requestId, {
      entry,
      source: entry.side === 'client' ? entry.player : null,
      settle: (result) => {
        clearTimeout(timer);
        pending.delete(requestId);
        entry.running--;

        if (!timedOut) {
          finish(result);
          return;
        }

        // nobody is waiting anymore, leave the outcome in the buffer for get_script_output
        pushLog(entry, {
          method: result.ok ? 'info' : 'error',
          timestamp: now(),
          text: result.ok ? `Run finished, result: ${result.result}` : `Run failed: ${result.error}`,
        });
      },
    });

    dispatch(requestId, entry, code);
  });
};

export const stopScript = (id: string): boolean => {
  const entry = entries.get(id);
  if (!entry) {
    return false;
  }
  dispose(entry);
  return true;
};

export const getScriptOutput = (id: string, since: number): { logs: TLogEntry[]; cursor: number; running: number } => {
  const entry = entries.get(id);
  if (!entry) {
    throw new ScriptError(`Unknown script_id "${id}"`);
  }
  return { logs: entry.logs.filter((log) => log.seq > since), cursor: entry.seq, running: entry.running };
};

export const listScripts = (): TScriptInfo[] =>
  [...entries.values()].map(({ id, language, side, player, running, seq }) => ({
    id,
    language,
    side,
    player,
    running,
    cursor: seq,
  }));

const asText = (value: unknown, max: number): string =>
  truncate(typeof value === 'string' ? value : String(value), max);

const onDone = (source: number | null, requestId: unknown, payload: unknown): void => {
  const request = pending.get(Number(requestId));
  if (!request || request.source !== source) {
    return;
  }

  const data = (payload ?? {}) as { ok?: unknown; result?: unknown; error?: unknown };
  request.settle(
    data.ok === true
      ? { ok: true, result: asText(data.result, MAX_VALUE_LENGTH) }
      : { ok: false, error: asText(data.error, MAX_VALUE_LENGTH) },
  );
};

const onOut = (source: number | null, scriptId: unknown, payload: unknown): void => {
  const entry = entries.get(String(scriptId));
  if (!entry) {
    return;
  }

  const expectedSource = entry.side === 'client' ? entry.player : null;
  if (expectedSource !== source) {
    return;
  }

  const data = (payload ?? {}) as Partial<Record<keyof TScriptLog, unknown>>;
  const method = LOG_METHODS.find((x) => x === data.method) ?? 'log';
  pushLog(entry, {
    method,
    timestamp: asText(data.timestamp ?? '', 16),
    text: asText(data.text ?? '', MAX_LOG_LENGTH),
  });
};

export const initScripts = (): void => {
  // answers of the Lua runtime of this resource, plain `on` keeps them unreachable for clients
  on('bcl-runcode:internal:done', (requestId: unknown, payload: unknown) => onDone(null, requestId, payload));
  on('bcl-runcode:internal:out', (scriptId: unknown, payload: unknown) => onOut(null, scriptId, payload));

  // answers of clients, accepted only from the player the request was sent to
  onNet('bcl-runcode:mcp:done', (requestId: unknown, payload: unknown) =>
    onDone(Number(global.source), requestId, payload),
  );
  onNet('bcl-runcode:mcp:out', (scriptId: unknown, payload: unknown) =>
    onOut(Number(global.source), scriptId, payload),
  );

  on('playerDropped', () => {
    const player = Number(global.source);

    [...pending.values()]
      .filter((request) => request.source === player)
      .forEach((request) => request.settle({ ok: false, error: `Player ${player} disconnected` }));

    [...entries.values()]
      .filter((entry) => entry.side === 'client' && entry.player === player)
      .forEach((entry) => entries.delete(entry.id));
  });
};
