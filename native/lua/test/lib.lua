-- A tiny test framework: T.test(name, fn), T.eq(actual, expected), T.run().
local T = { tests = {} }

local function deep_equal(a, b)
    if type(a) ~= type(b) then return false end
    if type(a) ~= 'table' then return a == b end
    for k, v in pairs(a) do
        if not deep_equal(v, b[k]) then return false end
    end
    for k in pairs(b) do
        if a[k] == nil then return false end
    end
    return true
end

local function show(v)
    if type(v) ~= 'table' then return type(v) == 'string' and string.format('%q', v) or tostring(v) end
    local parts = {}
    for i, item in ipairs(v) do parts[i] = show(item) end
    if #parts == 0 then
        for k, item in pairs(v) do parts[#parts + 1] = tostring(k) .. '=' .. show(item) end
        table.sort(parts)
    end
    return '{' .. table.concat(parts, ', ') .. '}'
end

--- Wait (up to 5s) until the panel's background directory reads have finished.
function T.settle(panel)
    local deadline = os.clock() + 5
    panel.rows()
    while panel.is_loading() and os.clock() < deadline do panel.rows() end
    T.truthy(not panel.is_loading(), 'the directory read finished')
end

function T.test(name, fn)
    T.tests[#T.tests + 1] = { name = name, fn = fn }
end

function T.eq(actual, expected, message)
    if not deep_equal(actual, expected) then
        error(string.format('%sexpected %s, got %s', message and (message .. ': ') or '', show(expected), show(actual)), 2)
    end
end

function T.truthy(value, message)
    if not value then error(message or 'expected a truthy value', 2) end
end

function T.falsy(value, message)
    if value then error(message or 'expected a falsy value', 2) end
end

--- @return number passed
--- @return table failures list of "name: message"
function T.run()
    local passed, failures = 0, {}
    for _, test in ipairs(T.tests) do
        local ok, err = xpcall(test.fn, function(e) return tostring(e) end)
        if ok then
            passed = passed + 1
        else
            failures[#failures + 1] = test.name .. ': ' .. err
        end
    end
    return passed, failures
end

return T
