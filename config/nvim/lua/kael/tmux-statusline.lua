local M = {}

function M.setup()
  local socket = (vim.env.TMUX or ""):match("^(.+),%d+,%d+$")
  local pane = vim.env.TMUX_PANE
  if not socket or not pane or not pane:match("^%%%d+$") then
    return
  end

  local data = vim.env.XDG_DATA_HOME or vim.fn.expand("~/.local/share")
  local tmux = vim.env.KAEL_TMUX_BIN or (data .. "/kael-terminal/bin/tmux")
  if vim.fn.executable(tmux) ~= 1 then
    tmux = vim.fn.exepath("tmux")
  end
  if tmux == "" then
    return
  end

  local last_colour
  local function update(colour)
    if colour == last_colour then
      return
    end
    local command = { tmux, "-S", socket, "set-option", colour and "-pq" or "-pqu", "-t", pane, "@kael-nvim-accent" }
    if colour then
      command[#command + 1] = colour
    end
    -- Complete each update before the next mode change can publish a new colour.
    local result = vim.system(command, { timeout = 150 }):wait()
    if result.code == 0 then
      last_colour = colour
    end
  end

  local function sync()
    if #vim.api.nvim_list_uis() == 0 then
      return
    end
    local section = require("lualine.highlight").format_highlight("a", true)
    local name = section:match("^%%#([^#]+)#$")
    local bg = name and vim.api.nvim_get_hl(0, { name = name, link = false, create = false }).bg
    update(bg and ("#%06x"):format(bg))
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
      update(nil)
    end,
  })
  -- Wait for Lualine to set up its highlights after merging the plugin options.
  vim.schedule(sync)
end

return M
