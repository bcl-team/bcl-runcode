import { getToken, initHttp, isEnabled, MCP_PATH, MIN_TOKEN_LENGTH } from './http';
import { initScripts } from './scripts';

export const initMcp = (): void => {
  initScripts();
  // always registered, so the convars can be flipped without restarting the resource
  initHttp();

  if (!isEnabled()) {
    return;
  }

  const endpoint = `/${GetCurrentResourceName()}${MCP_PATH}`;
  if (getToken().length < MIN_TOKEN_LENGTH) {
    console.warn(
      `[bcl-runcode] MCP is enabled but bcl_runcode_mcp_token is missing or shorter than ${MIN_TOKEN_LENGTH} characters, ` +
        `${endpoint} will answer 503 until it is set`,
    );
    return;
  }

  console.log(`[bcl-runcode] MCP endpoint is available at ${endpoint}`);
};
