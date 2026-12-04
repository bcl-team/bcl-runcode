[![Stand With Ukraine](https://raw.githubusercontent.com/vshymanskyy/StandWithUkraine/main/banner2-direct.svg)](https://vshymanskyy.github.io/StandWithUkraine/)

# RunCode Resource for FiveM devs

## Overview

RunCode is a comprehensive resource for FiveM devs that introduces an in-game code editor, empowering developers to write, edit, and execute code directly within the game environment. Supporting both Lua and JavaScript runtimes, RunCode enhances the coding experience with rich editing features, making it a versatile tool for real-time development and debugging.

## Features

- **In-Game Code Editor**: Seamlessly write and edit code without restarting the resource.
- **Dual Language Support**: Supports both Lua and JavaScript runtimes, catering to diverse scripting needs.
- **Rich Editing Capabilities**: Includes syntax highlighting, auto-completion, error detection, and more for an enhanced coding experience.
- **Real-Time Execution**: Execute scripts instantly and see the results in real time, facilitating rapid development and testing.
- **Server and Client Code Execution**: Execute both server-side and client-side scripts for comprehensive testing and development.
- **User-Friendly Interface**: Intuitive and accessible UI designed for both novice and experienced developers.

## Installation

1. **Download the Resource**: Obtain the latest version of RunCode from the [GitHub repository](https://github.com/bcl-team/bcl-runcode).
2. **Add to Your Server**: Place the RunCode resource folder into your server’s `resources` directory.
3. **Update Server Config**: Add `start bcl-runcode` to your server configuration file (`server.cfg`).
4. **Restart Server**: Restart your FiveM server to load the new resource.

## Usage

1. **Open the Editor**: Use the assigned keybinding or command to open the RunCode editor in-game.
2. **Write Your Code**: Utilize the editor's features to write and edit your Lua or JavaScript scripts.
3. **Execute Scripts**: Run your code directly within the game and observe the output and effects immediately.
4. **Server and Client Execution**: Choose to execute scripts on the server or client side as needed for thorough testing.

## Permissions

Running code from the in-game editor requires the `bcl-runcode.use` ace, for server scripts and client scripts alike. Server scripts are checked on the server before they run. Client scripts never leave the client: before running one, the client asks the server whether the player has the ace.

```cfg
add_ace group.admin bcl-runcode.use allow
```

On a private development server the check can be switched off with `set bcl_runcode_require_ace "false"`. Do not do that on a server other people can join: without the check every player can execute code on the server.

## MCP server

RunCode can expose a [Model Context Protocol](https://modelcontextprotocol.io) endpoint, so an AI coding agent (Claude Code, Cursor, ...) can execute code in the running server and in the game clients connected to it, and read back the result and the console output.

The endpoint is served by the resource itself over the server's HTTP port, there is nothing extra to run. It is **off by default** and only works with a secret token:

```cfg
set bcl_runcode_mcp_enabled "true"
set bcl_runcode_mcp_token "a-long-random-secret"
```

The token must be at least 16 characters long. Use `set`, not `setr`: a replicated convar would hand the token to every client.

The endpoint is `http://<server>:30120/bcl-runcode/mcp` (Streamable HTTP transport, the path starts with the name of the resource folder). For example, to add it to Claude Code:

```sh
claude mcp add --transport http fivem http://localhost:30120/bcl-runcode/mcp --header "Authorization: Bearer a-long-random-secret"
```

### Tools

| Tool | What it does |
| --- | --- |
| `run_code` | Runs Lua or JS on the server or on the client of a player (`side`, `player`). Returns the value the code `return`s and what it printed. |
| `list_players` | Lists connected players, to pick a `player` for `run_code`. |
| `get_script_output` | Reads output produced after `run_code` returned: ticks, event handlers, timers, or a run that timed out. |
| `stop_script` | Disposes a script: removes the handlers, ticks, timers and commands it registered. |
| `list_scripts` | Lists scripts that were started and not stopped yet. |

The code has the same helpers as in the editor (see [Extensions](#extensions)). On the server `playerId` is `0` and the other player helpers are unset unless `player` is passed.

Scripts run in slots identified by `script_id`. Running a slot again first disposes everything its previous run registered, exactly like re-running a file in the editor. When `script_id` is omitted, one default slot per side, language and player is used.

### Security

Whoever knows the token can execute arbitrary code on the server and on every connected client. Treat it like the rcon password:

- keep the endpoint disabled on production servers, or at least firewall the HTTP port to the machines that need it;
- requests that carry a browser `Origin` are rejected unless the origin is local or listed in `bcl_runcode_mcp_allowed_origins` (comma separated);
- the token travels in a header, so use it over plain HTTP only on localhost or a trusted network.

## Contribute

RunCode is an open-source project and we welcome contributions from the community. Visit our [GitHub repository](https://github.com/bcl-team/bcl-runcode) to report issues, suggest features, or submit pull requests.

## Extensions
### These functions/props are injected into both lua and js runtimes
shared helper functions/props
```ts
declare const playerId: number;
declare const playerPed: number;
declare const currentVehicle: number;
declare const lastVehicle: number;
declare const sleep: (ms: number) => Promise<void>;
declare const waitUntil: (predicate: () => boolean, max?: number) => Promise<boolean>;
```

client specific helper functions/props
```ts
declare const serverId: number;
declare const requestModel: (model: string | number) => Promise<void>;
declare const requestAnimDict: (dict: string) => Promise<void>;
```

lua specific helper functions/props
```ts
declare const setTick: (handler: () => any) => TickHandle;
declare const clearTick: (handle: TickHandle) => boolean;
```