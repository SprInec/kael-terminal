local M = {}
local installed = false

local environments = {}
for _, name in ipairs({ "equation", "align", "alignat", "aligned", "alignedat", "gather", "gathered", "multline",
  "split", "cases", "dcases", "rcases", "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
  "array", "CD" }) do
  environments[name] = true
end

local function escaped(line, position)
  local preceding = line:sub(1, position - 1):match("\\*$")
  return #preceding % 2 == 1
end

local function closing_delimiter(line, delimiter, start)
  while start <= #line do
    local first, last = line:find(delimiter, start, true)
    if not first then
      return
    end
    if not escaped(line, first) then
      if delimiter ~= "$" or (
        not line:sub(first - 1, first - 1):match("[%s$]") and not line:sub(last + 1, last + 1):match("[%d$]")
      ) then
        return first, last
      end
    end
    start = last + 1
  end
end

local function inline_math(line, replace)
  if not (line:find("$", 1, true) or line:find("\\(", 1, true)) then return line end
  local pieces = {}
  local start, position = 1, 1
  while position <= #line do
    local char = line:sub(position, position)
    local opener = line:sub(position, position + 1)
    local delimiter, body_start
    if char == "`" and not escaped(line, position) then
      local run = line:match("^`+", position)
      local search = position + #run
      local end_of_code = search - 1
      while search <= #line do
        local first, last = line:find("`+", search)
        if not first then break end
        search = last + 1
        if last - first + 1 == #run then
          end_of_code = last
          break
        end
      end
      position = end_of_code
    elseif opener == "\\(" and not escaped(line, position) then
      delimiter, body_start = "\\)", position + 2
    elseif char == "$" and opener ~= "$$" and not escaped(line, position)
      and line:sub(position - 1, position - 1) ~= "$" and not line:sub(position + 1, position + 1):match("%s") then
      delimiter, body_start = "$", position + 1
    end

    if delimiter then
      local first, last = closing_delimiter(line, delimiter, body_start)
      if first and first > body_start then
        local marker = replace(line:sub(body_start, first - 1))
        if marker then
          pieces[#pieces + 1] = line:sub(start, position - 1)
          pieces[#pieces + 1] = marker
          start = last + 1
        end
        position = last
      end
    end
    position = position + 1
  end
  pieces[#pieces + 1] = line:sub(start)
  return table.concat(pieces)
end

local function quote_prefix(line)
  local position = 1
  while true do
    local next_quote = line:match("^%s*> ?()", position)
    if not next_quote then
      return line:sub(1, position - 1), line:sub(position)
    end
    position = next_quote
  end
end

local function block_math(lines, first, text, quote, fence, open)
  local delimiter, body
  if open then
    if not ({ math = true, latex = true, tex = true })[open.lang] then
      for row = first + 1, #lines do
        local _, content = quote_prefix(lines[row])
        if fence.closes(content, open) then return row end
      end
      return #lines
    end
    body = ""
  elseif text:sub(1, 2) == "$$" then
    delimiter, body = "$$", text:sub(3)
  elseif text:sub(1, 2) == "\\[" then
    delimiter, body = "\\]", text:sub(3)
  else
    local environment = text:match("^\\begin{([%a]+%*?)}")
    if environment and environments[environment:gsub("%*$", "")] then
      delimiter, body = "\\end{" .. environment .. "}", text
    else
      return
    end
  end

  local chunks = {}
  for row = first, #lines do
    local current_quote, content = quote_prefix(lines[row])
    if row > first and (current_quote == "") ~= (quote == "") and content:match("%S") then break end
    if row == first then content = body end
    if open and row > first and fence.closes(content, open) then
      return row, vim.trim(table.concat(chunks, "\n"))
    end
    if delimiter then
      local start, last = closing_delimiter(content, delimiter, 1)
      if start and not content:sub(last + 1):match("%S") then
        local including_end = delimiter:sub(1, 4) == "\\end"
        chunks[#chunks + 1] = content:sub(1, including_end and last or start - 1)
        return row, vim.trim(table.concat(chunks, "\n"))
      end
    end
    chunks[#chunks + 1] = content
  end
  if open then return #lines end
end

local function prepare(lines, formula, fence, max_width)
  local projected, markers = vim.list_extend({}, lines), {}
  local literal_lines = {}
  local document = table.concat(lines, "\n")
  if not document:find("[$\\`~]") then
    return lines, markers
  end
  local ok, parser = pcall(vim.treesitter.get_string_parser, document, "markdown")
  if ok then
    local function collect(node)
      local kind = node:type()
      if kind == "indented_code_block" or (kind == "html_block"
        and vim.treesitter.get_node_text(node, document):match("^%s*<!%-%-")) then
        local start_row, _, end_row, end_col = node:range()
        for row = start_row + 1, end_row + (end_col > 0 and 1 or 0) do
          literal_lines[row] = true
        end
      else
        for child in node:iter_children() do
          if child:named() then collect(child) end
        end
      end
    end
    collect(parser:parse()[1]:root())
  end

  local sequence, row = 0, 1
  while row <= #lines do
    if literal_lines[row] then
      row = row + 1
      goto continue
    end
    local quote, content = quote_prefix(lines[row])
    local indent, text = content:match("^(%s*)(.*)$")
    local last, display = block_math(lines, row, text, quote, fence, fence.opening(content))
    if last then
      local raster = display and formula(display, true)
      if raster then
        projected[row] = quote .. indent .. "![公式](kael-md-render-math:" .. raster.id .. ".png)"
        for continuation = row + 1, last do
          projected[continuation] = quote
        end
      end
      row = last + 1
    else
      projected[row] = inline_math(lines[row], function(tex)
        local raster = formula(tex, false)
        if not raster or sequence == 0x2FFD then return end
        sequence = sequence + 1
        local marker = vim.fn.nr2char(0x10D000 + sequence)
        local width = math.max(1, max_width - 8)
        raster.columns = math.min(raster.columns, width)
        markers[marker] = raster
        return marker:rep(raster.columns)
      end)
      row = row + 1
    end
    ::continue::
  end
  return projected, markers
end

local function install_inline_images(builder, first_row, markers)
  local offsets = {}
  for row = first_row, #builder.lines do
    local line = builder.lines[row]
    local spans = {}
    for col, char in line:gmatch("()([\244][\128-\191][\128-\191][\128-\191])") do
      if markers[char] then
        local previous = spans[#spans]
        if previous and previous.marker == char and previous.last == col - 1 then
          previous.last = col + #char - 1
        else
          spans[#spans + 1] = { first = col, last = col + #char - 1, marker = char }
        end
      end
    end

    if #spans > 0 then
      offsets[row - 1] = spans
      local rest, output = 1, ""
      for _, span in ipairs(spans) do
        local image = markers[span.marker]
        local columns = (span.last - span.first + 1) / #span.marker
        output = output .. line:sub(rest, span.first - 1)
        table.insert(builder.image_placements, {
          path = image.path, line = row - 1, col = vim.api.nvim_strwidth(output),
          cols = columns, rows = 1, img_w = image.width, img_h = image.height,
        })
        output = output .. (" "):rep(columns)
        rest = span.last + 1
      end
      builder.lines[row] = output .. line:sub(rest)
    end
  end

  local function adjusted(column, spans)
    local removed = 0
    for _, span in ipairs(spans) do
      local used = math.min(column, span.last) - span.first + 1
      if used <= 0 then break end
      removed = removed + used - math.floor(used / #span.marker)
    end
    return column - removed
  end

  for _, highlight in ipairs(builder.highlights) do
    local spans = offsets[highlight.line]
    if spans then
      for _, group in ipairs(highlight.groups) do
        group.col = adjusted(group.col, spans)
        group.end_col = adjusted(group.end_col, spans)
      end
    end
  end
  for _, link in ipairs(builder.link_metadata) do
    local spans = offsets[link.line]
    if spans then
      link.col_start = adjusted(link.col_start, spans)
      link.col_end = adjusted(link.col_end, spans)
    end
  end
end

function M.setup()
  if installed then return end
  local data = vim.env.XDG_DATA_HOME or vim.fn.expand("~/.local/share")
  local dependencies = data .. "/kael-terminal/mermaid-cli"
  local renderer = vim.api.nvim_get_runtime_file("lua/kael/render-markdown-math.cjs", false)[1]
  local node = vim.fn.exepath("node")
  local chrome = vim.env.PUPPETEER_EXECUTABLE_PATH or "/usr/bin/google-chrome"
  if node == "" or vim.fn.executable(chrome) ~= 1 or not renderer
    or not vim.uv.fs_stat(dependencies .. "/node_modules/katex/package.json") then
    return
  end
  installed = true

  local cache = vim.fn.stdpath("cache") .. "/md-render/math"
  local image = require("md-render.image")
  local resolve = image.resolve
  image.resolve = function(source, base)
    local id = source:match("^kael%-md%-render%-math:(%x+)%.png$")
    if id and #id == 64 then return cache .. "/" .. id .. ".png" end
    return resolve(source, base)
  end

  local queue, pending, failed = {}, {}, {}
  local running = false
  local function flush()
    if #queue == 0 or running then return end
    local count = math.min(#queue, 24)
    local request = vim.list_slice(queue, 1, count)
    queue = vim.list_slice(queue, count + 1)
    running = true
    vim.fn.mkdir(cache, "p", 448)
    vim.system({ node, renderer, dependencies, cache }, {
      stdin = vim.json.encode(request), text = true, timeout = 30000,
    }, vim.schedule_wrap(function(result)
      running = false
      local success = false
      for _, item in ipairs(request) do
        pending[item.id] = nil
        if vim.uv.fs_stat(cache .. "/" .. item.id .. ".png") then
          success = true
        else
          failed[item.id] = true
        end
      end
      if result.code ~= 0 then
        vim.notify_once("Markdown math renderer failed: " .. vim.trim(result.stderr or ""),
          vim.log.levels.WARN)
      end
      if success then require("md-render.preview").rebuild_visible() end
      flush()
    end))
  end

  -- Identical formulas share immutable PNGs. Reuse dimensions across
  -- preview rebuilds, but recompute cell geometry after a resize.
  local dimensions, count = {}, 0
  local function formula(tex, display, color)
    tex = vim.trim(tex)
    if tex == "" or #tex > 8192 then return end
    local id = vim.fn.sha256("katex-1\n" .. color .. "\n" .. tostring(display) .. "\n" .. tex)
    local path = cache .. "/" .. id .. ".png"
    if pending[id] or failed[id] then return end
    local size = dimensions[id]
    if size and not vim.uv.fs_stat(path) then
      dimensions[id] = nil
      size = nil
    end
    local width, height
    if size then
      width, height = size[1], size[2]
    else
      width, height = image.image_dimensions(path)
      if width and height then
        if count >= 512 then dimensions, count = {}, 0 end
        dimensions[id], count = { width, height }, count + 1
      end
    end
    if width and height then
      local columns = image.calc_display_size(width, height, 60, 1)
      return { id = id, path = path, columns = columns, width = width, height = height }
    end
    pending[id] = true
    queue[#queue + 1] = { id = id, tex = tex, display = display, color = color }
    if #queue == 1 and not running then vim.defer_fn(flush, 60) end
  end

  local builder = require("md-render.content_builder").ContentBuilder
  local render = builder.render_document
  local fence = require("md-render.fence")
  builder.render_document = function(self, lines, opts)
    if not require("kael.markdown-sixel").enabled then return render(self, lines, opts) end
    local foreground = vim.api.nvim_get_hl(0, { name = "Normal", link = false }).fg
    local color = ("#%06x"):format(foreground or (vim.o.background == "dark" and 0xffffff or 0x111111))
    local first = #self.lines + 1
    local projected, markers = prepare(lines, function(tex, display)
      return formula(tex, display, color)
    end, fence, opts and opts.max_width or 80)
    render(self, projected, opts)
    if next(markers) then install_inline_images(self, first, markers) end
  end
end

return M
