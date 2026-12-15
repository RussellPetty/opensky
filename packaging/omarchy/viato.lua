-- Copy the lines you want into ~/.config/hypr/bindings.lua.
-- Change the chords if your keymap already uses them.
o.bind("SUPER + ALT + O", "Open Viato", "viato-desktop")
o.bind("SUPER + ALT + ESCAPE", "Stop Viato", "viato-desktop --stop")

hl.window_rule({
    name = "viato-bar",
    match = { title = "^Viato Desktop Bar$" },
    float = true,
    pin = true,
    move = { "monitor_w * 0.5 - window_w * 0.5", 40 },
})
hl.window_rule({
    name = "viato-annotations",
    match = { title = "^Viato Desktop Overlay$" },
    float = true,
    no_focus = true,
    no_initial_focus = true,
    move = { 0, 0 },
    size = { "monitor_w", "monitor_h" },
})
