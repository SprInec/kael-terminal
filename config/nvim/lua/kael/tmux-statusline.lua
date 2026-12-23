local M = {}

-- The Codex Sixel launcher hides TMUX and TMUX_PANE from its children.
-- Match the editor's actual tty, never the server's currently focused pane.
local function sixel_pane(tmux)
  local tty = vim.uv.fs_readlink("/proc/self/fd/0")
  if not tty or not tty:match("^/dev/pts/%d+$") then
    return
  end
  local result = vim.system({
    tmux, "-N", "-L", "kael-borders-sixel", "list-panes", "-a", "-F", "#{pane_tty} #{pane_id} #{socket_path}",
  }, { text = true, timeout = 200 }):wait()
  if result.code == 0 then
    for line in result.stdout:gmatch("[^\n]+") do
      local device, pane, socket = line:match("^(%S+) (%%%d+) (.+)$")
      if device == tty then
        return socket, pane
      end
    end
  end
end

local function tmux_writer()
  local socket = (vim.env.TMUX or ""):match("^(.+),%d+,%d+$")
  local pane = vim.env.TMUX_PANE

  local data = vim.env.XDG_DATA_HOME or vim.fn.expand("~/.local/share")
  local tmux = vim.env.KAEL_TMUX_BIN or (data .. "/kael-terminal/bin/tmux")
  if vim.fn.executable(tmux) ~= 1 then
    tmux = vim.fn.exepath("tmux")
  end
  if tmux == "" then
    return
  end

  if not vim.env.TMUX and not pane and vim.env.TERM == "tmux-sixel" then
    socket, pane = sixel_pane(tmux)
  end
  if not socket or not pane or not pane:match("^%%%d+$") then
    return
  end

  local option = "@kael-nvim-accent"
  local last_colour
  return function(colour)
    if colour == last_colour then
      return
    end
    local value = colour
    local command = { tmux, "-S", socket, "set-option", value and "-pq" or "-pqu", "-t", pane, option }
    if value then
      command[#command + 1] = value
    end
    -- Complete each update before the next mode change can publish a new colour.
    local result = vim.system(command, { timeout = 150 }):wait()
    if result.code == 0 then
      last_colour = colour
    end
  end, { bin = tmux, socket = socket, pane = pane }
end

function M.setup()
  local update, target = tmux_writer()
  local function sync()
    if #vim.api.nvim_list_uis() == 0 then
      return
    end
    local section = require("lualine.highlight").format_highlight("a", true)
    local name = section:match("^%%#([^#]+)#$")
    local bg = name and vim.api.nvim_get_hl(0, { name = name, link = false, create = false }).bg
    -- WhichKey and Snacks inherit FloatBorder, including the preview split.
    if bg then
      vim.api.nvim_set_hl(0, "FloatBorder", { fg = bg, bg = "NONE" })
    end
    if update then
      update(bg and ("#%06x"):format(bg))
    end
  end

  local group = vim.api.nvim_create_augroup("KaelTmuxStatusline", { clear = true })
  vim.api.nvim_create_autocmd({ "UIEnter", "ModeChanged", "VimResume" }, { group = group, callback = sync })
  vim.api.nvim_create_autocmd("ColorScheme", {
    group = group,
    callback = function()
      vim.schedule(sync)
    end,
  })
  vim.api.nvim_create_autocmd({ "VimLeavePre", "VimSuspend" }, {
    group = group,
    callback = function()
      if update then
        update(nil)
      end
    end,
  })
  -- Wait for Lualine to set up its highlights after merging the plugin options.
  vim.schedule(sync)
  return target
end

return M
