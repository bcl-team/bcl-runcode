local scripts = {}

local getPlayerId = function(source)
    if IsDuplicityVersion() then
        return source
    end
    return PlayerId()
end

local ACE_NAME = 'bcl-runcode.use'
local NOT_ALLOWED_MESSAGE = string.format('You are not allowed to run code (missing ace "%s")', ACE_NAME)

local function getTimestamp()
    if IsDuplicityVersion() then
        return os.date('%H:%M:%S')
    end
    local _, _, _, hour, minute, second = GetLocalTime()
    return string.format('%02d:%02d:%02d', hour, minute, second)
end

local function createDeniedOutput(scriptId)
    return { id = scriptId, method = 'error', data = { NOT_ALLOWED_MESSAGE }, timestamp = getTimestamp() }
end

local function canRunCode(source)
    local requireAce = string.lower(GetConvar('bcl_runcode_require_ace', 'true'))
    if requireAce ~= 'true' and requireAce ~= '1' then
        return true
    end
    return IsPlayerAceAllowed(source, ACE_NAME)
end

--- Builds the factory of values injected into Lua scripts.
--- On the server `source` is the player the script runs on behalf of, nil when there is none (e.g. MCP runs).
function CreateScriptContext(source)
    return function()
        local context = {}
        context.playerId = getPlayerId(source)
        if context.playerId then
            context.playerPed = GetPlayerPed(context.playerId)
            context.currentVehicle = GetVehiclePedIsIn(context.playerPed, false)
            context.lastVehicle = GetVehiclePedIsIn(context.playerPed, true)
        end
        context.sleep = Citizen.Wait
        context.waitUntil = function(predicate, max)
            max = max or 1 / 0
            local start = GetGameTimer()
            while not predicate() do
                if GetGameTimer() - start > max then
                    return false
                end
                Citizen.Wait(0)
            end
        end

        if not IsDuplicityVersion() then
            context.requestModel = function(model)
                if not IsModelInCdimage(model) then
                    error("Model not found: " .. model)
                end
                RequestModel(model)
                while not HasModelLoaded(model) do
                    Citizen.Wait(0)
                end
            end

            context.requestAnimDict = function(animDict)
                if not DoesAnimDictExist(animDict) then
                    error("Anim dict not found: " .. animDict)
                end
                RequestAnimDict(animDict)
                while not HasAnimDictLoaded(animDict) do
                    Citizen.Wait(0)
                end
            end

            context.serverId = GetPlayerServerId(context.playerId)
        end

        return context;
    end
end

local function runScript(id, code, source)
    if (not scripts[id]) then
        local script = Script.new(code.id, CreateScriptContext(source))
        scripts[id] = script
        script:on("out", function(out)
            if (IsDuplicityVersion()) then
                TriggerClientEvent('bcl-runcode:output', source, script.id, out)
            else
                TriggerEvent('bcl-runcode:output-client', script.id, out)
            end
        end)
    else
        scripts[id]:cleanup()
    end

    local script = scripts[id]
    script:execute(code.code)
end

if IsDuplicityVersion() then
    RegisterNetEvent('bcl-runcode:run:lua:server', function(pid, code)
        local source = source
        if not canRunCode(source) then
            TriggerClientEvent('bcl-runcode:output', source, code.id, createDeniedOutput(code.id))
            TriggerClientEvent('bcl-runcode:run:done-lua', source, pid)
            return
        end

        local id = string.format("%s::%s", source, code.id)
        runScript(id, code, source)
        TriggerClientEvent('bcl-runcode:run:done-lua', source, pid)
    end)
else
    local pIds = 0;
    local cbs = {}

    RegisterNetEvent('bcl-runcode:run:done-lua', function(id)
        if cbs[id] then
            cbs[id](true)
            cbs[id] = nil
        end
    end)

    RegisterNUICallback('bcl-runcode:run:lua:server', function(data, cb)
        pIds = pIds + 1
        local id = pIds
        TriggerServerEvent('bcl-runcode:run:lua:server', id, data)
        cbs[id] = cb
    end)

    -- Client scripts run locally, the code never leaves the client. The server (code/server/src/index.ts)
    -- is only asked whether this player is allowed to run code.
    local authIds = 0
    local authCbs = {}

    RegisterNetEvent('bcl-runcode:authorized:lua', function(id, allowed)
        local cb = authCbs[id]
        authCbs[id] = nil
        if cb then
            cb(allowed == true)
        end
    end)

    RegisterNUICallback('bcl-runcode:run:lua:client', function(data, cb)
        authIds = authIds + 1
        authCbs[authIds] = function(allowed)
            if allowed then
                runScript(data.id, data)
            else
                TriggerEvent('bcl-runcode:output-client', data.id, createDeniedOutput(data.id))
            end
            cb(true)
        end
        TriggerServerEvent('bcl-runcode:authorize', 'lua', authIds)
    end)
end

AddEventHandler('playerDropped', function()
    local prefix = tostring(source) .. '::'
    for id, script in pairs(scripts) do
        if string.sub(id, 1, #prefix) == prefix then
            script:cleanup()
            scripts[id] = nil
        end
    end
end)