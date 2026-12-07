-- Desktop flavors use the same glyphs in native popups and Lua components.
local loaded, aliases = pcall(require, "kael-yazi-icons")
if not loaded then
  aliases = {}
else
  ya.emit("app:theme", {})
end

local git_loaded, git = pcall(require, "git")
if git_loaded then
  git:setup {}
end

local projects_loaded, projects = pcall(require, "projects")
if projects_loaded then
  projects:setup {}
end

local function themed_icon(icon)
  local alias = aliases[icon]
  if alias and th.cmp.icon_file:match("^%S+") == aliases[""] then
    return alias
  end
  return icon
end

local entity_style = Entity.style
function Entity:style()
  local style = entity_style(self)
  if style:raw().fg == "Blue" then
    return style:fg(th.mode.normal_main:bg())
  end
  return style
end

function Entity:icon()
  local hovered = self._file.is_hovered
  local icon = th.icon:match(self._file, { hovered = hovered })
  if not icon or icon.text == "" then
    return ""
  end

  local glyph = ui.Span(themed_icon(icon.text))
  if not hovered then
    glyph = glyph:style(icon.style)
  end
  if self._file.cha.is_dir then
    glyph = glyph:fg(th.mode.normal_main:bg())
  end

  return ui.Line { glyph, "  " }
end

local tasks_icon = Tasks.icon
function Tasks:icon(snap)
  return (tasks_icon(self, snap):gsub("^%S+", themed_icon))
end

function Tabs:redraw()
  if self.height() < 1 then
    return {}
  end

  local count, active = #cx.tabs, cx.tabs.idx
  local inner, outer = th.tabs.sep_inner, th.tabs.sep_outer
  local style = self:style()
  local separators_width = ui.Line(inner.close):width() * (count - 1) + ui.Line(outer.close):width()
  local max = math.floor(math.max(0, self._area.w - separators_width) / count)
  local lines, pos = {}, 0

  for i = 1, count do
    local selected = i == active
    local tab_style = selected and style.active or style.inactive
    local name = ui.truncate(string.format(" %d %s ", i, cx.tabs[i].name), { max = max })
    local next_bg = i == count and App.bg() or (i + 1 == active and style.active or style.inactive):bg()
    local separator = i == count and outer.close or inner.close
    local spans = {
      ui.Span(name):style(tab_style),
      ui.Span(separator):fg(tab_style:bg()):bg(next_bg),
    }

    local line = ui.Line(spans)
    lines[#lines + 1] = line
    self._offsets[i], pos = pos, pos + line:width()
  end

  return ui.Line(lines):area(self._area)
end
