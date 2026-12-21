local command = "#5cd9aa"
-- RGB fallbacks also identify Blink surfaces to Tabby's Canvas renderer.
local command_selection = "#244235"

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
      highlight("CursorLine", { bg = command_selection, bold = true })
      -- Blink paints the selected background over the individual label spans.
      highlight("BlinkCmpCursorLineMenuHack", { bg = command_selection })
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
      transparent_background = true,
      float = { transparent = true },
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
          Pmenu = { fg = colors.overlay2, bg = "NONE" },
          PmenuBorder = { link = "FloatBorder" },
          BlinkCmpMenu = { fg = colors.overlay2, bg = "#121313" },
          BlinkCmpMenuSelection = { bg = "#384627", bold = true },
          BlinkCmpScrollBarGutter = { bg = "#242b21" },
          BlinkCmpScrollBarThumb = { bg = "#77876a" },
          BlinkCmpMenuBorder = { link = "FloatBorder" },
          WinSeparator = { fg = colors.surface2 },
          StatusLine = { fg = colors.text, bg = "NONE" },
          StatusLineNC = { fg = colors.overlay1, bg = "NONE" },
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
          mocha = function()
            local insert = "#6cde6c"
            return {
              normal = {
                a = { fg = "#17210f" },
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
