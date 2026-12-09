-- A tiny plain text table format for the files in the config dir: easy to edit by hand.
--
--   # comment lines and blank lines are ignored
--   column one<TAB>column two<TAB>the rest of the line
--
-- Columns are separated by a tab or by two or more spaces (single spaces stay inside a column).
-- The last column takes the remainder of the line, so it may contain anything.
local M = {}

local function trim(s) return (s:match('^%s*(.-)%s*$')) end

--- Split one line into at most `max_columns` columns.
function M.split_columns(line, max_columns)
    local columns, rest = {}, trim(line)
    while #columns < max_columns - 1 do
        local tab = rest:find('\t', 1, true)
        local spaces = rest:find('  ', 1, true)
        local at = tab and spaces and math.min(tab, spaces) or tab or spaces
        if at == nil then break end
        columns[#columns + 1] = rest:sub(1, at - 1)
        rest = rest:sub(at):gsub('^[\t ]+', '')
    end
    columns[#columns + 1] = rest
    return columns
end

--- @return table rows one array of columns per data line
function M.parse_table(text, max_columns)
    local rows = {}
    for raw in (text .. '\n'):gmatch('(.-)\r?\n') do
        local line = trim(raw)
        if line ~= '' and line:sub(1, 1) ~= '#' then rows[#rows + 1] = M.split_columns(line, max_columns) end
    end
    return rows
end

--- Rows -> file text (tab separated) with a leading comment block.
function M.format_table(rows, comment_lines)
    local out = {}
    for _, line in ipairs(comment_lines or {}) do out[#out + 1] = '# ' .. line end
    for _, row in ipairs(rows) do out[#out + 1] = table.concat(row, '\t') end
    return table.concat(out, '\n') .. '\n'
end

return M
