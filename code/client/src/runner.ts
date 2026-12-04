import { NOT_ALLOWED_MESSAGE, Script, sleep } from '@lib/shared';
import { emitNUI, onNUI } from './ui';

type TCode = { id: string; language: string; code: string };

const scripts = new Map<string, Script>();

const isError = (e: unknown): e is Error => {
  return e instanceof Error;
};

/** Values injected into client-side JS scripts. */
export const createContext = (): Record<string, unknown> => {
  const getPlayerPed = (): number => GetPlayerPed(-1);

  return {
    get playerId() {
      return PlayerId();
    },
    get serverId() {
      return GetPlayerServerId(PlayerId());
    },
    get playerPed() {
      return getPlayerPed();
    },
    get currentVehicle() {
      return GetVehiclePedIsIn(getPlayerPed(), false);
    },
    get lastVehicle() {
      return GetVehiclePedIsIn(getPlayerPed(), true);
    },
    requestModel: async (model: string | number): Promise<void> => {
      if (!IsModelInCdimage(model)) {
        throw new Error(`Model ${model} not found`);
      }

      if (!HasModelLoaded(model)) {
        RequestModel(model);
        while (!HasModelLoaded(model)) {
          await sleep(10);
        }
      }
    },
    requestAnimDict: async (dict: string): Promise<void> => {
      if (!DoesAnimDictExist(dict)) {
        throw new Error(`Anim dict ${dict} not found`);
      }

      if (!HasAnimDictLoaded(dict)) {
        RequestAnimDict(dict);
        while (!HasAnimDictLoaded(dict)) {
          await sleep(10);
        }
      }
    },
  };
};

const pushLog = (codeId: string, output: unknown): void => {
  emitNUI('bcl-runcode:output', [codeId, output]);
};

onNet('bcl-runcode:output', pushLog);
on('bcl-runcode:output-client', pushLog);

const runClientScript = async (code: TCode): Promise<void> => {
  const id = code.id;
  let script: Script;
  if (scripts.has(id)) {
    script = scripts.get(id);
    script.cleanup();
  } else {
    script = new Script(code.id, createContext());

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
      pushLog(code.id, output);
    });

    scripts.set(id, script);
  }

  await script.execute(code.code);
};

let runIdx = 0;
const cbs: Record<string, Function> = {};

onNet('bcl-runcode:run:done-js', (idx: number) => {
  cbs[idx]?.();
  delete cbs[idx];
});

onNUI('bcl-runcode:run:js:server', async (code: TCode) => {
  return new Promise((r) => {
    const idx = runIdx++;
    cbs[idx] = r;
    emitNet('bcl-runcode:run:js:server', idx, code);
  });
});

let authIdx = 0;
const authCbs: Record<string, (allowed: boolean) => void> = {};

onNet('bcl-runcode:authorized:js', (idx: number, allowed: unknown) => {
  authCbs[idx]?.(allowed === true);
  delete authCbs[idx];
});

/** Asks the server whether this player may run code. Only the question travels, the code stays here. */
const isAllowedToRun = (): Promise<boolean> => {
  return new Promise((r) => {
    const idx = authIdx++;
    authCbs[idx] = r;
    emitNet('bcl-runcode:authorize', 'js', idx);
  });
};

onNUI('bcl-runcode:run:js:client', async (code: TCode) => {
  if (!(await isAllowedToRun())) {
    pushLog(code.id, {
      id: code.id,
      method: 'error',
      data: [NOT_ALLOWED_MESSAGE],
      timestamp: new Date().toLocaleTimeString('en-GB'),
    });
    return;
  }

  await runClientScript(code);
});
