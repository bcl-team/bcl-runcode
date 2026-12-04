/**
 * Values injected into server-side JS scripts.
 * `player` is the server id of the player the script runs on behalf of, 0 when there is none (e.g. MCP runs).
 */
export const createContext = (player: number): Record<string, unknown> => {
  const getPlayerPed = (): number => (player > 0 ? GetPlayerPed(player.toString()) : 0);
  const getVehicle = (lastVehicle: boolean): number => {
    const ped = getPlayerPed();
    return ped ? GetVehiclePedIsIn(ped, lastVehicle) : 0;
  };

  return {
    playerId: player,
    get playerPed() {
      return getPlayerPed();
    },
    get currentVehicle() {
      return getVehicle(false);
    },
    get lastVehicle() {
      return getVehicle(true);
    },
  };
};
