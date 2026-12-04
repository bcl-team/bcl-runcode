import { NOT_ALLOWED_MESSAGE, Script } from '@lib/shared';
import { createContext } from './context';
import { canRunCode } from './permissions';
import { initMcp } from './mcp';

const scripts = new Map<string, Script>();

const isError = (e: unknown): e is Error => {
  return e instanceof Error;
};

type TCode = { id: string; language: string; code: string };

// Client scripts of the editor run locally, the code never leaves the client.
// The client only asks whether the player is allowed to run code before doing so.
onNet('bcl-runcode:authorize', (runtime: unknown, requestId: number) => {
  const source = global.source.toString();

  if (runtime !== 'js' && runtime !== 'lua') {
    return;
  }

  emitNet(`bcl-runcode:authorized:${runtime}`, source, requestId, canRunCode(source));
});

onNet('bcl-runcode:run:js:server', async (runId: number, code: TCode) => {
  const source = global.source.toString();

  if (!canRunCode(source)) {
    emitNet('bcl-runcode:output', source, code?.id, {
      id: code?.id,
      method: 'error',
      data: [NOT_ALLOWED_MESSAGE],
      timestamp: new Date().toLocaleTimeString('en-GB'),
    });
    emitNet('bcl-runcode:run:done-js', source, runId);
    return;
  }

  const id = `${source}::${code.id}`;

  let script: Script;
  if (scripts.has(id)) {
    script = scripts.get(id);
    script.cleanup();
  } else {
    script = new Script(code.id, createContext(Number(source)));

    script.on('out', (output) => {
      output.data = output.data.map((x) => {
        if (isError(x)) {
          return {
            message: x.message,
            stack: x.stack,
          };
        }
        return x;
      });
      emitNet('bcl-runcode:output', source, code.id, output);
    });

    scripts.set(id, script);
  }

  await script.execute(code.code);
  emitNet('bcl-runcode:run:done-js', source, runId);
});

on('playerDropped', () => {
  const source = global.source.toString();
  [...scripts.entries()].forEach(([id, script]) => {
    if (id.startsWith(`${source}::`)) {
      script.cleanup();
      scripts.delete(id);
    }
  });
});

initMcp();
