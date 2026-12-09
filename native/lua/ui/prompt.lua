-- A one-line text prompt drawn at the bottom of the window (used for typed numbers and paths).
local M = {}

--- @param opts table { label, numeric = bool, secret = bool, on_submit = function(text), on_cancel = function() }
function M.new(opts)
    local prompt = { label = opts.label, text = '' }

    --- Handles a key event; returns 'submit' | 'cancel' | nil.
    function prompt.on_key(ev)
        local key = ev.key
        if key == 'enter' or key == 'return' then
            opts.on_submit(prompt.text)
            return 'submit'
        elseif key == 'escape' then
            if opts.on_cancel then opts.on_cancel() end
            return 'cancel'
        elseif key == 'backspace' then
            -- drop one UTF-8 character
            local last = utf8.offset(prompt.text, -1)
            if last then prompt.text = prompt.text:sub(1, last - 1) end
        end
    end

    function prompt.on_text(text)
        if opts.numeric then
            text = text:gsub('%D', '')
        end
        prompt.text = prompt.text .. text
    end

    function prompt.draw(g)
        local scale = 2
        local height = 8 * scale + 12
        g.rect(0, g.height - height, g.width, height, 0x000000EE)
        -- a secret (a password) is shown as stars
        local shown = opts.secret and string.rep('*', utf8.len(prompt.text) or #prompt.text) or prompt.text
        g.text(8, g.height - height + 6, prompt.label .. shown .. '_', 0xFFFFFFFF, scale)
    end

    return prompt
end

return M
