-- Lua side of the MCP endpoint (see code/server/src/mcp).
-- The endpoint lives in the JS server runtime and asks this file to run Lua:
--   on the server through local events, which clients cannot trigger,
--   on a client through net events, which only the server can send to a client.

local isServer = IsDuplicityVersion()
local scripts = {}

local MAX_DEPTH = 4
local MAX_ITEMS = 100
local MAX_VALUE_LENGTH = 20000
local MAX_LOG_LENGTH = 4000

local function truncate(text, max)
    if #text <= max then
        return text
    end
    return string.format('%s... [truncated %d chars]', string.sub(text, 1, max), #text - max)
end

local function isArray(value, count)
    for i = 1, count do
        if rawget(value, i) == nil then
            return false
        end
    end
    return true
end

--- Renders any value as readable text.
local function formatValue(value, depth, seen)
    depth = depth or 0
    local valueType = type(value)

    if valueType == 'string' then
        return depth == 0 and value or string.format('%q', value)
    end

    if valueType ~= 'table' then
        -- numbers, booleans, nil, functions, vectors and other userdata
        return tostring(value)
    end

    seen = seen or {}
    if seen[value] then
        return '<cycle>'
    end
    if depth >= MAX_DEPTH then
        return '{...}'
    end

    seen[value] = true

    local count = 0
    for _ in next, value do
        count = count + 1
    end

    local parts = {}
    if count > 0 and isArray(value, count) then
        for i = 1, math.min(count, MAX_ITEMS) do
            parts[i] = formatValue(rawget(value, i), depth + 1, seen)
        end
    else
        for k, v in next, value do
            if #parts >= MAX_ITEMS then
                break
            end
            local key = type(k) == 'string' and k or string.format('[%s]', tostring(k))
            parts[#parts + 1] = string.format('%s = %s', key, formatValue(v, depth + 1, seen))
        end
    end

    if count > #parts then
        parts[#parts + 1] = string.format('... %d more', count - #parts)
    end

    seen[value] = nil

    if #parts == 0 then
        return '{}'
    end
    return string.format('{ %s }', table.concat(parts, ', '))
end

--- formatValue guarded against misbehaving metamethods (e.g. a __tostring that errors).
local function safeFormat(value, max)
    local ok, text = pcall(formatValue, value)
    return truncate(ok and text or '<unformattable value>', max)
end

local function formatArgs(args)
    local parts = {}
    for i = 1, args.n do
        parts[i] = safeFormat(args[i], MAX_LOG_LENGTH)
    end
    return truncate(table.concat(parts, ' '), MAX_LOG_LENGTH)
end

local function reply(event, ...)
    if isServer then
        TriggerEvent('bcl-runcode:internal:' .. event, ...)
    else
        TriggerServerEvent('bcl-runcode:mcp:' .. event, ...)
    end
end

local function run(requestId, scriptId, code, player)
    local script = scripts[scriptId]

    if script then
        script:cleanup()
    else
        script = Script.new(scriptId, CreateScriptContext(player))
        script:on('out', function(out, args)
            reply('out', scriptId, { method = out.method, timestamp = out.timestamp, text = formatArgs(args) })
        end)
        scripts[scriptId] = script
    end

    local ok, res = script:execute(code, true)

    if ok then
        reply('done', requestId, { ok = true, result = safeFormat(res, MAX_VALUE_LENGTH) })
    else
        reply('done', requestId, { ok = false, error = safeFormat(res, MAX_VALUE_LENGTH) })
    end
end

local function stop(scriptId)
    local script = scripts[scriptId]
    if script then
        script:cleanup()
        scripts[scriptId] = nil
    end
end

if isServer then
    AddEventHandler('bcl-runcode:internal:lua:run', function(requestId, scriptId, code, player)
        -- 0 means "no player", the context expects nil for that
        run(requestId, scriptId, code, player ~= 0 and player or nil)
    end)
    AddEventHandler('bcl-runcode:internal:lua:stop', stop)
else
    RegisterNetEvent('bcl-runcode:mcp:run:lua', function(requestId, scriptId, code)
        run(requestId, scriptId, code)
    end)
    RegisterNetEvent('bcl-runcode:mcp:stop', stop)
end
