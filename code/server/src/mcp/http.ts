import { isConvarEnabled } from '../permissions';
import { handleMessage, parseError } from './rpc';

interface IHttpRequest {
  address: string;
  headers: Record<string, string>;
  method: string;
  path: string;
  setDataHandler(handler: (body: string) => void): void;
}

interface IHttpResponse {
  writeHead(code: number, headers?: Record<string, string>): void;
  send(data?: string): void;
}

export const MCP_PATH = '/mcp';
export const MIN_TOKEN_LENGTH = 16;

const MAX_BODY_LENGTH = 1024 * 1024;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

export const isEnabled = (): boolean => isConvarEnabled('bcl_runcode_mcp_enabled', false);
export const getToken = (): string => GetConvar('bcl_runcode_mcp_token', '').trim();

const getHeader = (req: IHttpRequest, name: string): string | undefined => {
  const key = Object.keys(req.headers ?? {}).find((x) => x.toLowerCase() === name);
  return key === undefined ? undefined : String(req.headers[key]);
};

/** Comparison that does not leak through timing how many leading characters match. */
const safeEqual = (a: string, b: string): boolean => {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
};

/**
 * Browsers always send Origin, so a web page the admin happens to have open cannot talk to the endpoint
 * unless its origin is local or explicitly allowed. Non-browser MCP clients do not send it at all.
 */
const isOriginAllowed = (origin: string | undefined): boolean => {
  if (origin === undefined) {
    return true;
  }

  const allowed = GetConvar('bcl_runcode_mcp_allowed_origins', '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.includes(origin.toLowerCase())) {
    return true;
  }

  const match = /^https?:\/\/(\[[^\]]+\]|[^/:]+)(:\d+)?$/i.exec(origin);
  return !!match && LOCAL_HOSTS.includes(match[1].toLowerCase());
};

const send = (res: IHttpResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void => {
  if (body === undefined) {
    res.writeHead(status, headers);
    res.send();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.send(JSON.stringify(body));
};

const readBody = (req: IHttpRequest): Promise<string> =>
  new Promise((resolve) => req.setDataHandler((body) => resolve(typeof body === 'string' ? body : '')));

const handle = async (req: IHttpRequest, res: IHttpResponse): Promise<void> => {
  const path = (req.path ?? '').split('?')[0].replace(/\/+$/, '');

  // do not reveal that the endpoint exists unless it was switched on
  if (path !== MCP_PATH || !isEnabled()) {
    send(res, 404, { error: 'Not found' });
    return;
  }

  const token = getToken();
  if (token.length < MIN_TOKEN_LENGTH) {
    send(res, 503, { error: `bcl_runcode_mcp_token is not set or shorter than ${MIN_TOKEN_LENGTH} characters` });
    return;
  }

  if (!isOriginAllowed(getHeader(req, 'origin'))) {
    send(res, 403, { error: 'Origin not allowed' });
    return;
  }

  const [scheme, credentials = ''] = (getHeader(req, 'authorization') ?? '').trim().split(/\s+/);
  if (scheme?.toLowerCase() !== 'bearer' || !safeEqual(credentials, token)) {
    send(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
    return;
  }

  // stateless server: no SSE stream to open with GET and no session to end with DELETE
  if (req.method !== 'POST') {
    send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
    return;
  }

  const body = await readBody(req);
  if (body.length > MAX_BODY_LENGTH) {
    send(res, 413, { error: 'Payload too large' });
    return;
  }

  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch (e) {
    send(res, 400, parseError());
    return;
  }

  if (Array.isArray(message)) {
    const responses = (await Promise.all(message.map(handleMessage))).filter(Boolean);
    if (responses.length) {
      send(res, 200, responses);
    } else {
      send(res, 202);
    }
    return;
  }

  const response = await handleMessage(message);
  if (response) {
    send(res, 200, response);
  } else {
    send(res, 202);
  }
};

export const initHttp = (): void => {
  SetHttpHandler((req: IHttpRequest, res: IHttpResponse) => {
    handle(req, res).catch((e) => {
      console.error('[bcl-runcode] MCP endpoint failed', e);
      try {
        send(res, 500, { error: 'Internal error' });
      } catch (sendError) {
        // the response was already sent
      }
    });
  });
};
