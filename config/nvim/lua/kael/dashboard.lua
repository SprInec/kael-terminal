local api = vim.api
local ns = api.nvim_create_namespace("KaelDashboard")
local logo = {
  "██▄  ██ ██████ ▄█████▄ ██    ██ ██ ██▄  ▄██",
  "███▄ ██ ██     ██   ██ ▜█▙  ▟█▛ ██ ███▙▟███",
  "██▝█▙██ █████  ██   ██  ▜█▙▟█▛  ██ ██ ▜▛ ██",
  "██ ▝███ ██     ██   ██   ▜██▛   ██ ██    ██",
  "██  ▝██ ██████ ▀█████▀    ▀▀    ██ ██    ██",
}
local colors = { "#d6fa98", "#b1e969", "#89dc85", "#65d4a4", "#4cbeb1" }

local function palette()
  for i, color in ipairs(colors) do
    api.nvim_set_hl(0, "KaelLogo" .. i, { fg = color })
  end
  api.nvim_set_hl(0, "KaelBeam", { fg = "#f4ffdc", bold = true })
  api.nvim_set_hl(0, "KaelDim", { fg = "#728469" })
  api.nvim_set_hl(0, "KaelRule", { fg = "#46563e" })
end
api.nvim_create_autocmd("ColorScheme", { callback = palette })
palette()

-- Overlay only the logo. Snacks owns the underlying text and all navigation.
local function animate(view, pos)
  local buf, lines = view.buf, view.lines
  local start = vim.uv.hrtime()
  local chars = "01+*#%/<>="
  local function frame()
    if not api.nvim_buf_is_valid(buf) or lines ~= view.lines then
      return
    end
    api.nvim_buf_clear_namespace(buf, ns, 0, -1)
    local t = (vim.uv.hrtime() - start) / 1e9
    if t >= 1.35 or api.nvim_get_current_buf() ~= buf then
      return
    end
    for y, line in ipairs(logo) do
      local chunks = {}
      for x, glyph in ipairs(vim.fn.split(line, "\\zs")) do
        local hl = "KaelLogo" .. y
        if glyph ~= " " then
          local seed = (x * 37 + y * 53 + x * y * 11) % 97
          local distance = x + y * 1.6 - (t - 0.62) * 84
          if t < x * 0.009 + seed * 0.003 then
            local i = (seed + math.floor(t * 19)) % #chars + 1
            glyph = chars:sub(i, i)
            hl = i <= 3 and "KaelLogo5" or "KaelDim"
          elseif math.abs(distance) < 2 then
            hl = "KaelBeam"
          elseif distance < 0 and distance > -7 then
            hl = "KaelLogo1"
          end
        end
        chunks[#chunks + 1] = { glyph, hl }
      end
      local row = pos[1] + y - 1
      api.nvim_buf_set_extmark(buf, ns, row - 1, lines[row]:find(line, 1, true) - 1, {
        virt_text = chunks,
        virt_text_pos = "overlay",
        priority = 200,
      })
    end
    vim.defer_fn(frame, 40)
  end
  vim.schedule(frame)
end

return function(view)
  local width = math.min(46, math.max(1, view:size().width - 2))
  local height = api.nvim_win_get_height(view.win)
  view.opts.width = width
  api.nvim_buf_clear_namespace(view.buf, ns, 0, -1)
  local items = {}
  local keys = vim.deepcopy(view.opts.preset.keys)
  local space = height - #keys
  if width >= api.nvim_strwidth(logo[1]) and space >= 10 then
    local text = {}
    for i, line in ipairs(logo) do
      text[i] = { line .. (i < #logo and "\n" or ""), hl = "KaelLogo" .. i }
    end
    items[1] = { text = text, align = "center", padding = 1 }
    if not view.kael_started and vim.g.snacks_animate ~= false then
      items[1].render = animate
      view.kael_started = true
    end
    space = space - 6
  elseif space >= 2 and width >= 6 then
    items[1] = { text = { "NEOVIM", hl = "KaelLogo2" }, align = "center", padding = 1 }
    space = space - 2
  end

  local function heading(name, color)
    items[#items + 1] = {
      text = {
        { name .. "  ", hl = color },
        { ("─"):rep(width - #name - 2), hl = "KaelRule" },
      },
    }
  end
  local grouped = space >= 3 and width >= 22
  if grouped then
    heading("WORKSPACE", "KaelLogo2")
    space = space - 3
  end
  for _, item in ipairs(keys) do
    if grouped and item.key == "c" then
      items[#items].padding = 1
      heading("TOOLS", "KaelLogo5")
    end
    if width < 22 then
      item.icon = nil
    end
    item.label = { "[" .. item.key .. "]", hl = "KaelLogo2" }
    items[#items + 1] = item
  end
  if space >= 2 and width >= 32 then
    local stats = require("lazy.stats").stats()
    local version = vim.version()
    items[#items].padding = 1
    items[#items + 1] = {
      align = "center",
      text = {
        { ("NVIM %d.%d"):format(version.major, version.minor), hl = "KaelLogo5" },
        { ("  ·  %d plugins  ·  %.0f ms"):format(stats.count, stats.startuptime), hl = "KaelDim" },
      },
    }
  end
  return items
end
