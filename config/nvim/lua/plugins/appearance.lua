local command = "#5cd9aa"

-- Blink shares its menu highlights with insert completion. Scope these overrides
-- to the colon menu window, which Blink closes when leaving the command line.
local function command_menu()
  if vim.fn.getcmdtype() ~= ":" then
    return
  end
  local ns = vim.api.nvim_create_namespace("KaelCommandMenu")
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    if vim.bo[vim.api.nvim_win_get_buf(win)].filetype == "blink-cmp-menu" then
      local function highlight(name, spec)
        vim.api.nvim_set_hl(ns, name, spec)
      end
      highlight("Normal", { link = "BlinkCmpMenu" })
      highlight("FloatBorder", { fg = command })
      highlight("BlinkCmpLabelMatch", { fg = command, bold = true })
      highlight("CursorLine", { bg = "#20483c", bold = true })
      -- Blink paints the selected background over the individual label spans.
      highlight("BlinkCmpCursorLineMenuHack", { bg = "#20483c" })
      for _, name in ipairs(vim.fn.getcompletion("BlinkCmpKind", "highlight")) do
        highlight(name, { fg = command })
      end
      vim.api.nvim_win_set_hl_ns(win, ns)
    end
  end
end

return {
  {
    "catppuccin/nvim",
    init = function()
      vim.api.nvim_create_autocmd("User", {
        group = vim.api.nvim_create_augroup("KaelCommandMenu", { clear = true }),
        pattern = "BlinkCmpMenuOpen",
        callback = command_menu,
      })
    end,
    opts = {
      flavour = "mocha",
      -- Match the status line and active pane colors in ~/.config/tmux/status.conf.
      color_overrides = {
        mocha = {
          rosewater = "#e4cbb8",
          flamingo = "#e1b8ac",
          pink = "#d5b1c4",
          mauve = "#c1b0cc",
          red = "#e6a091",
          maroon = "#d39388",
          peach = "#dfb17e",
          yellow = "#d7c183",
          green = "#a5bb8b",
          teal = "#9cba9f",
          sky = "#a9c7b5",
          sapphire = "#86ab98",
          blue = "#b1e969",
          lavender = "#c1d88a",
          text = "#dce5d3",
          subtext1 = "#c2cdb8",
          subtext0 = "#aebba3",
          overlay2 = "#a0ad95",
          overlay1 = "#929e85",
          overlay0 = "#7f8d72",
          surface2 = "#48533e",
          surface1 = "#3b452c",
          surface0 = "#293322",
          base = "#171717",
          mantle = "#141913",
          crust = "#10140f",
        },
      },
      custom_highlights = function(colors)
        local highlights = {
          Normal = { bg = colors.base },
          NormalNC = { bg = colors.base },
          WinSeparator = { fg = colors.surface2 },
          StatusLine = { fg = colors.text, bg = colors.base },
          StatusLineNC = { fg = colors.overlay1, bg = colors.base },
        }
        -- Noice assigns separate highlight groups to :help, :lua and :!.
        for _, kind in ipairs({ "Cmdline", "Help", "Lua", "Filter" }) do
          for _, part in ipairs({ "Icon", "PopupBorder", "PopupTitle" }) do
            highlights["NoiceCmdline" .. part .. kind] = { fg = command }
          end
        end
        return highlights
      end,
      integrations = {
        lualine = {
          mocha = function(colors)
            local insert = "#6cde6c"
            return {
              normal = {
                a = { fg = "#17210f" },
                c = { bg = colors.base },
              },
              insert = {
                a = { bg = insert },
                b = { fg = insert },
              },
              command = {
                a = { bg = command },
                b = { fg = command },
              },
            }
          end,
        },
      },
    },
  },
  { "sphamba/smear-cursor.nvim", event = "VeryLazy", opts = {} },
}
