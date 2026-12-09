-- The single place where user-triggerable actions are registered.
-- Keyboard shortcuts, panel rows and mouse input all go through `execute`.
local M = {}

--- Run fn unless another navigation is in progress (state.change_image_lock).
function M.run_locked(state, fn)
    if state.change_image_lock then
        return false
    end

    state.change_image_lock = true
    local ok, result = pcall(fn)
    state.change_image_lock = false
    if not ok then
        io.stderr:write('command failed: ', tostring(result), '\n')
        return false
    end
    return result
end

--- A command: { title = string, run = function(...) -> truthy when handled, locked = bool }
function M.new_registry(state)
    local commands = {}
    local registry = {}

    function registry.register(id, definition)
        assert(commands[id] == nil, 'command "' .. id .. '" is already registered')
        commands[id] = definition
    end

    --- @return boolean true when the command ran and reports it handled the input
    function registry.execute(id, ...)
        local command = commands[id]
        if command == nil then
            io.stderr:write('unknown command "', tostring(id), '"\n')
            return false
        end

        local args = table.pack(...)
        local function run() return command.run(table.unpack(args, 1, args.n)) end
        if command.locked then
            return M.run_locked(state, run) and true or false
        end

        local ok, result = pcall(run)
        if not ok then
            io.stderr:write('command "', id, '" failed: ', tostring(result), '\n')
            return false
        end
        return result and true or false
    end

    function registry.has(id) return commands[id] ~= nil end

    function registry.list()
        local out = {}
        for id, command in pairs(commands) do out[#out + 1] = { id = id, title = command.title } end
        table.sort(out, function(a, b) return a.id < b.id end)
        return out
    end

    return registry
end

return M
