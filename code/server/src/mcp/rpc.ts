import { callTool, hasTool, listTools } from './tools';

type TId = string | number;

type TRpcResponse =
  | { jsonrpc: '2.0'; id: TId; result: unknown }
  | { jsonrpc: '2.0'; id: TId | null; error: { code: number; message: string } };

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_VERSION = '2025-06-18';

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const INSTRUCTIONS =
  'Executes Lua/JavaScript inside a running FiveM/RedM server and the game clients connected to it. ' +
  'Use run_code to evaluate code and read its result and console output; use list_players before running client code.';

export const rpcError = (id: TId | null, code: number, message: string): TRpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

export const parseError = (): TRpcResponse => rpcError(null, PARSE_ERROR, 'Parse error');

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const handleRequest = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion;
      return {
        protocolVersion: SUPPORTED_VERSIONS.includes(requested as string) ? requested : DEFAULT_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: GetCurrentResourceName(), version: '1.0.0' },
        instructions: INSTRUCTIONS,
      };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: listTools() };
    case 'tools/call':
      return callTool(params.name as string, params.arguments);
  }
};

const KNOWN_METHODS = ['initialize', 'ping', 'tools/list', 'tools/call'];

/** Handles one JSON-RPC message. Resolves to null when nothing has to be sent back (notifications, responses). */
export const handleMessage = async (message: unknown): Promise<TRpcResponse | null> => {
  if (!isObject(message) || message.jsonrpc !== '2.0') {
    return rpcError(null, INVALID_REQUEST, 'Invalid Request');
  }

  const { id, method } = message;
  const hasId = typeof id === 'string' || typeof id === 'number';

  if (typeof method !== 'string') {
    // a response to a request of ours (we never send any) or garbage
    return 'result' in message || 'error' in message ? null : rpcError(null, INVALID_REQUEST, 'Invalid Request');
  }
  if (!hasId) {
    return null;
  }

  const requestId = id as TId;
  const params = isObject(message.params) ? message.params : {};

  if (!KNOWN_METHODS.includes(method)) {
    return rpcError(requestId, METHOD_NOT_FOUND, `Method not found: ${method}`);
  }
  if (method === 'tools/call' && !hasTool(params.name)) {
    return rpcError(requestId, INVALID_PARAMS, `Unknown tool: ${String(params.name)}`);
  }

  try {
    return { jsonrpc: '2.0', id: requestId, result: await handleRequest(method, params) };
  } catch (e) {
    console.error('[bcl-runcode] MCP request failed', e);
    return rpcError(requestId, INTERNAL_ERROR, 'Internal error');
  }
};
