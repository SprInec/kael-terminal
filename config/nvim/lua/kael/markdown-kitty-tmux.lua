local M = {}

local function kitty_tmux()
  local socket = (vim.env.TMUX or ""):match("^(.+),%d+,%d+$")
  local pane = vim.env.TMUX_PANE
  if not (socket and socket:match("/kael%-borders%-kitty$") and pane and pane:match("^%%%d+$")) then
    return false
  end

  local data = vim.env.XDG_DATA_HOME or vim.fn.expand("~/.local/share")
  local tmux = vim.env.KAEL_TMUX_BIN or data .. "/kael-terminal/bin/tmux"
  if vim.fn.executable(tmux) ~= 1 then
    tmux = vim.fn.exepath("tmux")
  end
  if tmux == "" then
    return false
  end
  local report = vim.system({ tmux, "-S", socket, "display-message", "-p", "-t", pane,
    "#{image_support} #{client_termfeatures}" }, { text = true, timeout = 800 }):wait()
  local features = (report.stdout or ""):match("^1 ([^\n]+)")
  return report.code == 0 and features and vim.tbl_contains(vim.split(features, ","), "kittygraphics")
end

local function upload_png(path, id)
  local file = io.open(path, "rb")
  if not file then
    return false
  end
  local bytes = file:read("*a")
  file:close()
  if not bytes or bytes == "" then
    return false
  end

  -- This tmux build handles direct Kitty data (t=d), not file references (t=f/t=t).
  local encoded = vim.base64.encode(bytes)
  for offset = 1, #encoded, 4096 do
    local last = offset + 4096 > #encoded
    local header = offset == 1
        and ("\027_Ga=t,f=100,t=d,i=%d,q=2,m=%d;"):format(id, last and 0 or 1)
        or ("\027_Gm=%d;"):format(last and 0 or 1)
    vim.api.nvim_ui_send(header .. encoded:sub(offset, offset + 4095) .. "\027\\")
  end
  return true
end

function M.setup()
  if not kitty_tmux() then
    return
  end
  local image = require("md-render.image")
  local transmit_image = image.transmit_image
  local transmit_image_async = image.transmit_image_async
  local put_image = image.put_image

  image.supports_kitty = function()
    return true
  end
  image.transmit_image = function(path)
    local id = transmit_image(path)
    if id then
      local png = image.ensure_png(path)
      if not (png and upload_png(png, id)) then
        image.delete_image(id)
        return nil
      end
    end
    return id
  end
  image.transmit_image_async = function(path, callback)
    transmit_image_async(path, function(id, width, height)
      if id then
        local png = image.ensure_png(path)
        if not (png and upload_png(png, id)) then
          image.delete_image(id)
          callback(nil)
          return
        end
      end
      callback(id, width, height)
    end)
  end
  image.put_image = function(id, win, row, col, cols, rows, anim_path, img_w, img_h)
    if anim_path and not upload_png(anim_path, id) then
      return
    end
    return put_image(id, win, row, col, cols, rows, nil, img_w, img_h)
  end
end

return M
