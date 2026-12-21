local M = {}

-- TextYankPost runs after the register is populated, before the deleted
-- lines leave the screen. Send only visible cell spans, never the register.
local function notify(mux)
  if vim.v.event.operator ~= "d" or vim.bo.buftype ~= "" then
    return
  end
  local win = vim.api.nvim_get_current_win()
  local info = vim.fn.getwininfo(win)[1]
  if not info or vim.api.nvim_win_get_config(win).relative ~= "" then
    return
  end
  local first, last = vim.fn.getpos("'["), vim.fn.getpos("']")
  local kind = vim.v.event.regtype
  local left, right = info.wincol + info.textoff, info.wincol + info.width - 1
  local top, bottom = info.winrow, info.winrow + info.height - 1
  local spans = {}
  local function add(line, from, to)
    local len = #vim.fn.getline(line)
    if len == 0 or vim.fn.foldclosed(line) ~= -1 then
      return
    end
    local a = vim.fn.screenpos(win, line, from)
    local b = vim.fn.screenpos(win, line, math.min(to, len))
    if a.row == 0 or b.row == 0 then
      return
    end
    for row = math.max(top, a.row), math.min(bottom, b.row) do
      local x = row == a.row and math.max(left, a.col) or left
      local endcol = row == b.row and math.min(right, b.endcol) or right
      if x <= endcol then
        spans[#spans + 1] = ("%d,%d,%d"):format(row - 1, x - 1, endcol - x + 1)
      end
    end
  end
  if kind:sub(1, 1) == "\022" then
    for _, pair in ipairs(vim.fn.getregionpos(first, last, { type = kind })) do
      if pair[1][2] >= info.topline and pair[1][2] <= info.botline then
        add(pair[1][2], pair[1][3], pair[2][3])
      end
    end
  else
    for line = math.max(first[2], info.topline), math.min(last[2], info.botline) do
      local from = kind == "v" and line == first[2] and first[3] or 1
      local to = kind == "v" and line == last[2] and last[3] or math.huge
      add(line, from, to)
    end
  end
  if #spans == 0 then
    return
  end
  local message = ("\027]7758;%d;%d;%d;%d;%d;%d;%d;%s\007"):format(
    mux and 1 or 0, vim.o.columns, vim.o.lines, left - 1, top - 1, right, bottom, table.concat(spans, ";")
  )
  if mux then
    message = "\027Ptmux;\027" .. message .. "\027\\"
  end
  vim.api.nvim_ui_send(message)
end

-- Borrow only the current pane's visible-only passthrough while editing.
-- Respect existing pane overrides and keep an inherited "all" untouched.
local function forward(target, group)
  local function run(...)
    local args = { target.bin, "-S", target.socket }
    vim.list_extend(args, { ... })
    local result = vim.system(args, { text = true, timeout = 200 }):wait()
    return result.code == 0 and vim.trim(result.stdout or "") or nil
  end
  local owned = false
  local function enable()
    if not owned and run("display-message", "-p", "-t", target.pane, "#{allow-passthrough}") == "off"
      and run("show-options", "-pqv", "-t", target.pane, "allow-passthrough") == "" then
      owned = run("set-option", "-po", "-t", target.pane, "allow-passthrough", "on") ~= nil
    end
  end
  local function restore()
    if owned and run("show-options", "-pqv", "-t", target.pane, "allow-passthrough") == "on" then
      run("set-option", "-pu", "-t", target.pane, "allow-passthrough")
    end
    owned = false
  end
  enable()
  vim.api.nvim_create_autocmd("VimResume", { group = group, callback = enable })
  vim.api.nvim_create_autocmd({ "VimLeavePre", "VimSuspend" }, { group = group, callback = restore })
end

function M.setup(target)
  local socket = vim.env.TMUX or vim.env.KAEL_CODEX_TMUX_SOCKET or ""
  local sixel = socket:find("/kael-borders-sixel", 1, true) or vim.env.TERM == "tmux-sixel"
  if not (sixel or vim.env.TABBY_CONFIG_DIRECTORY or (vim.env.TERM_PROGRAM or ""):lower() == "tabby") then
    return
  end
  if not vim.api.nvim_ui_send or vim.env.KAEL_REDUCED_MOTION == "1" then
    return
  end
  local group = vim.api.nvim_create_augroup("KaelDeleteMotion", { clear = true })
  if target then
    forward(target, group)
  elseif socket ~= "" or sixel then
    return
  end
  vim.api.nvim_create_autocmd("TextYankPost", {
    group = group,
    callback = function()
      notify(target ~= nil)
    end,
  })
end

return M
