Script = {}
Script.__index = Script

local function getTs()
    if (IsDuplicityVersion()) then
        local date = os.date('*t')
        return string.format('%02d:%02d:%02d', date.hour, date.min, date.sec)
    else
        local year, month, day, hour, minute, second = GetLocalTime()
        return string.format('%02d:%02d:%02d', hour, minute, second)
    end
end

local function patchConsole(script)
    local function createLogger(method)
        return function(...)
            local messages  = {}

            for i = 1, select('#', ...) do
                local value = select(i, ...)
                if type(value) == 'vector3' then
                    value = string.format('vector3(%f, %f, %f)', value.x, value.y, value.z)
                end
                table.insert(messages, value)
            end

            print(...)
            -- handlers also get the untouched arguments, `data` loses nils and is what the editor UI renders
            local args = table.pack(...)
            for _, handler in ipairs(script._events.out) do
                handler({ id = script.id, method = method, data = messages, timestamp = getTs() }, args)
            end
        end
    end

    script._globals.print = createLogger('log')
    script._globals.printError = createLogger('error')
end

local function patchGlobals(script)
    local globals = {}

    -- looked up on every call: Script:cleanup() replaces the table
    local function onCleanup(disposable)
        table.insert(script._disposables, disposable)
    end

    --- Wraps a function the scheduler runs in a coroutine of its own (thread, timeout, event or command handler),
    --- so that Script:cleanup() can stop it. Does nothing when it is called after the run that created it is over.
    local function tracked(handler)
        local run = script._run
        return function(...)
            if run ~= script._run then
                return
            end
            script._threads[coroutine.running()] = true
            return handler(...)
        end
    end

    globals.CreateThread = function(handler)
        return _G.Citizen.CreateThread(tracked(handler))
    end

    globals.SetTimeout = function(msec, handler)
        return _G.Citizen.SetTimeout(msec, tracked(handler))
    end

    globals.Citizen = setmetatable({
        CreateThread = globals.CreateThread,
        CreateThreadNow = function(handler, ...)
            return _G.Citizen.CreateThreadNow(tracked(handler), ...)
        end,
        SetTimeout = globals.SetTimeout,
    }, { __index = _G.Citizen })

    globals.AddEventHandler = function(eventName, handler)
        local cookie = _G.AddEventHandler(eventName, tracked(handler))
        onCleanup(function()
            _G.RemoveEventHandler(cookie)
        end)
    end

    globals.RegisterNetEvent = function(eventName, handler)
        _G.RegisterNetEvent(eventName)
        if not handler then
            return
        end
        globals.AddEventHandler(eventName, handler)
    end

    globals.RegisterCommand = function(commandName, handler, ...)
        -- commands cannot be unregistered, a stale one just does nothing
        _G.RegisterCommand(commandName, tracked(handler), ...)
    end

    local ticks = {}

    globals.clearTick = function(tickId)
        local hadTick = ticks[tickId]
        ticks[tickId] = nil
        return hadTick
    end

    globals.setTick = function(handler)
        local tickId = {}
        ticks[tickId] = true
        globals.CreateThread(function()
            while ticks[tickId] do
                handler()
                Citizen.Wait(0)
            end
        end)
        onCleanup(function()
            globals.clearTick(tickId)
        end)
        return tickId
    end

    return globals
end

function Script.new(id, context)
    local self = setmetatable({}, Script)
    self.id = id
    self._context = context or function()
        return {}
    end
    self._disposables = {}
    -- coroutines of the current run, see `tracked` in patchGlobals
    self._threads = setmetatable({}, { __mode = 'k' })
    self._run = 0
    self._globals = patchGlobals(self)
    patchConsole(self)
    self._events = {
        out = {},
        error = {}
    }

    return self
end

--- Runs the code and returns `true, result` or `false, error`.
--- With `silent` the result / error is only returned, not printed into the script console.
function Script:execute(code, silent)
    local context = self._context()
    local env = setmetatable({}, { __index = function(_, key)
        return context[key] or self._globals[key] or _G[key]
    end })

    local func, err = load(code, 'script', 't', env)
    if not func then
        if not silent then
            self._globals.printError(err)
        end
        for _, handler in ipairs(self._events.error) do
            handler(err)
        end
        return false, err
    end

    -- the code may yield (Wait), so cleanup() has to be able to stop this coroutine as well
    local thread = coroutine.running()
    self._threads[thread] = true
    local success, res = pcall(func)
    self._threads[thread] = nil

    if not success then
        if not silent then
            self._globals.printError('Result:', res)
        end
        for _, handler in ipairs(self._events.error) do
            handler(res)
        end
        return false, res
    end

    if not silent then
        self._globals.print('Result:', res or "nil")
    end
    return true, res
end

--- Disposes everything the script registered and stops its threads that are waiting for something.
--- A coroutine closed this way never continues: when it is the one that called execute(), execute() does not return.
function Script:cleanup()
    self._run = self._run + 1

    for _, disposable in ipairs(self._disposables) do
        disposable()
    end
    self._disposables = {}

    -- coroutine.close is Lua 5.4 only, on older runtimes threads keep running as they did before
    if coroutine.close then
        for thread in pairs(self._threads) do
            if coroutine.status(thread) == 'suspended' then
                coroutine.close(thread)
            end
        end
    end
    self._threads = setmetatable({}, { __mode = 'k' })
end

function Script:on(eventName, handler)
    table.insert(self._events[eventName], handler)
end

