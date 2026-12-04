import { Script, toRunResult, toScriptLog } from '@lib/shared';
import { createContext } from './runner';

// Scripts started by the MCP endpoint of the server. Only the server can emit these events to a client.
const scripts = new Map<string, Script>();

onNet('bcl-runcode:mcp:run:js', async (requestId: number, scriptId: string, code: string) => {
  let script = scripts.get(scriptId);
  if (script) {
    script.cleanup();
  } else {
    script = new Script(scriptId, createContext());
    script.on('out', (output) => emitNet('bcl-runcode:mcp:out', scriptId, toScriptLog(output)));
    scripts.set(scriptId, script);
  }

  const result = await script.execute(code, { silent: true });
  emitNet('bcl-runcode:mcp:done', requestId, toRunResult(result));
});

onNet('bcl-runcode:mcp:stop', (scriptId: string) => {
  scripts.get(scriptId)?.cleanup();
  scripts.delete(scriptId);
});
