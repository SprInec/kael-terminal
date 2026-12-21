local M = {}

local function tabby_supports_sixel()
  local term = (vim.env.TERM_PROGRAM or ""):lower()
  local socket = (vim.env.TMUX or ""):match("^(.+),%d+,%d+$")
  if not (term == "tabby" or vim.env.TABBY_CONFIG_DIRECTORY or (socket and socket:match("/kael%-borders%-sixel$"))) then
    return false
  end
  if not socket then
    return not vim.env.TMUX_PANE and term ~= "tmux"
  end

  local pane = vim.env.TMUX_PANE
  local data = vim.env.XDG_DATA_HOME or vim.fn.expand("~/.local/share")
  local tmux = vim.env.KAEL_TMUX_BIN or data .. "/kael-terminal/bin/tmux"
  if vim.fn.executable(tmux) ~= 1 then
    tmux = vim.fn.exepath("tmux")
  end
  if tmux == "" or not (pane and pane:match("^%%%d+$")) then
    return false
  end
  local result = vim.system({ tmux, "-S", socket, "display-message", "-p", "-t", pane,
    "#{sixel_support} #{client_termfeatures}" }, { text = true, timeout = 800 }):wait()
  local features = (result.stdout or ""):match("^1 ([^\n]+)")
  return result.code == 0 and features and vim.tbl_contains(vim.split(features, ","), "sixel")
end

local function visible_area(image, win, row, col, cols, rows)
  local info = vim.fn.getwininfo(win)[1]
  if not info then
    return
  end
  local left = info.leftcol or 0
  local first_row = math.max(row + 1, info.topline)
  local first_col = math.max(col, left)
  local end_row = math.min(row + rows, info.botline)
  local end_col = math.min(col + cols, left + info.width - info.textoff)
  if first_row > end_row or first_col >= end_col then
    return
  end
  local position = vim.fn.screenpos(win, first_row, first_col + 1)
  if position.row == 0 or position.col == 0 then
    return
  end

  local cell = image.get_cell_size() or { cell_w = 8, cell_h = 16 }
  -- Chafa's Sixel geometry uses eight pixels per unit on each axis.
  local width = math.max(1, math.floor((end_col - first_col) * cell.cell_w / 8))
  local height = math.max(1, math.floor((end_row - first_row + 1) * cell.cell_h / 8))
  local x = math.floor((first_col - col) * cell.cell_w)
  local y = math.floor((first_row - row - 1) * cell.cell_h)
  local filter = ("scale=%d:%d,crop=%d:%d:%d:%d"):format(
    math.max(math.floor(cols * cell.cell_w), x + width * 8),
    math.max(math.floor(rows * cell.cell_h), y + height * 8),
    width * 8, height * 8, x, y
  )
  return filter, ("%dx%d"):format(width, height), position
end

function M.setup()
  local chafa = vim.fn.exepath("chafa")
  local ffmpeg = vim.fn.exepath("ffmpeg")
  if chafa == "" or ffmpeg == "" or not tabby_supports_sixel() then
    return
  end

  -- Reuse md-render's layout, downloads, Mermaid rendering and viewport lifecycle.
  -- Sixel sends pixels at the cursor and has no persistent terminal image IDs.
  local image = require("md-render.image")
  local images = {}
  local next_id = 0
  -- md-render calls this upstream capability hook before any image
  -- backend, including the Sixel transmitter installed below.
  M.enabled = true
  image.supports_kitty = function()
    return true
  end
  image.transmit_image = function(path)
    if vim.fn.filereadable(path) ~= 1 then
      return
    end
    next_id = next_id + 1
    images[next_id] = { path = path, encodings = {}, placements = {} }
    return next_id
  end
  image.transmit_image_async = function(path, callback)
    callback(image.transmit_image(path))
  end
  image.transmit_animated = function(path)
    local id = image.transmit_image(path)
    return id and { id } or nil
  end
  image.transmit_animated_async = function(path, callback)
    callback(image.transmit_animated(path))
  end

  local function paint(data, position)
    vim.api.nvim_ui_send(("\0277\027[%d;%dH%s\0278"):format(position.row, position.col, data))
  end

  image.put_image = function(id, win, row, col, cols, rows)
    local entry = images[id]
    if not entry or not vim.api.nvim_win_is_valid(win) then
      return
    end
    local filter, size, position = visible_area(image, win, row, col, cols, rows)
    if not position then
      return
    end
    entry.placements[win .. ":" .. row .. ":" .. col] = { filter = filter, position = position }
    local encoded = entry.encodings[filter]
    if encoded then
      paint(encoded, position)
      return
    end
    if encoded == false then
      return
    end
    if vim.tbl_count(entry.encodings) >= 12 then
      entry.encodings = {}
    end
    entry.encodings[filter] = false

    vim.system({ ffmpeg, "-v", "error", "-nostdin", "-threads", "1", "-filter_threads", "1", "-i", entry.path,
      "-frames:v", "1", "-vf", filter, "-c:v", "png", "-f", "image2pipe", "pipe:1" }, { timeout = 4000 }, function(raster)
      if raster.code ~= 0 then
        return
      end
      vim.system({ chafa, "--format=sixels", "--stretch", "--work=3", "--size=" .. size, "-" },
        { stdin = raster.stdout, timeout = 4000 }, vim.schedule_wrap(function(result)
          if images[id] ~= entry or result.code ~= 0 then
            return
          end
          local data = (result.stdout or ""):match("(\027P.-\027\\)")
          if not data then
            return
          end
          entry.encodings[filter] = data
          for _, placement in pairs(entry.placements) do
            if placement.filter == filter then
              paint(data, placement.position)
            end
          end
        end))
    end)
  end

  image.clear_placements = function(id)
    if images[id] then
      images[id].placements = {}
    end
  end
  image.delete_image = function(id)
    images[id] = nil
  end
  image.delete_images = function(ids)
    for _, id in ipairs(ids) do
      image.delete_image(id)
    end
  end
  image.delete_all = function()
    images = {}
  end
  -- md-render calls this before each preview. Sixel has nothing stored to reset.
  image.clear_all = function() end
end

return M
