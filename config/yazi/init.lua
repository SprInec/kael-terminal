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
  local inactive_bg = style.inactive:bg()
  local cap_width = ui.Line {
    outer.open,
    active > 1 and inner.open or "",
    active < count and inner.close or "",
    outer.close,
  }:width()
  local max = math.floor(math.max(0, self._area.w - cap_width) / count)
  local lines, pos = {}, 0

  for i = 1, count do
    local selected = i == active
    local tab_style = selected and style.active or style.inactive
    local bg = tab_style:bg()
    local spans = {}
    if i == 1 then
      spans[#spans + 1] = ui.Span(outer.open):fg(bg):bg(App.bg())
    elseif selected then
      spans[#spans + 1] = ui.Span(inner.open):fg(bg):bg(inactive_bg)
    end

    local name = ui.truncate(string.format(" %d %s ", i, cx.tabs[i].name), { max = max })
    spans[#spans + 1] = ui.Span(name):style(tab_style)

    if i == count then
      spans[#spans + 1] = ui.Span(outer.close):fg(bg):bg(App.bg())
    elseif selected then
      spans[#spans + 1] = ui.Span(inner.close):fg(bg):bg(inactive_bg)
    end

    local line = ui.Line(spans)
    lines[#lines + 1] = line
    self._offsets[i], pos = pos, pos + line:width()
  end

  return ui.Line(lines):area(self._area)
end
