-- Entry point, run by the host (LUA_DIR is set to this directory).
package.path = LUA_DIR .. '/?.lua;' .. package.path

local App = require('app')

local app = App.create(host, { profile = host.args.profile, config_dir = host.args.config_dir })

-- The host calls these (see src/main.rs). They are looked up on every call, so a script can replace them.
viewer = {
    on_key = function(ev) app.on_key(ev) end,
    on_text = function(text) app.on_text(text) end,
    on_mouse = function(ev) app.on_mouse(ev) end,
    on_mouse_move = function(x, y) app.on_mouse_move(x, y) end,
    on_wheel = function(dy, x, y) app.on_wheel(dy, x, y) end,
    on_mouse_leave = function() app.on_mouse_leave() end,
    on_key_up = function() app.on_key_up() end,
    on_mouse_up = function() app.on_mouse_up() end,
    on_tick = function(now) app.on_tick(now) end,
    on_drop = function(path) app.on_drop(path) end,
    on_draw = function(g) app.on_draw(g) end,
}

app.start({ path = host.args.path })
