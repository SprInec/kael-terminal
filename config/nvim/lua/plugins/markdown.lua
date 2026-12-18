local function enlarge_preview_icons()
  local manifest = vim.api.nvim_get_runtime_file("lua/kael/statusline-icons.json", false)[1]
  if not manifest then
    return
  end

  local icons = vim.json.decode(table.concat(vim.fn.readfile(manifest), "\n"))
  local overlays = {}
  for source, expanded in pairs(icons.glyphs) do
    local glyph = vim.fn.nr2char(expanded)
    local padded = glyph .. string.rep(" ", 2 - vim.api.nvim_strwidth(glyph))
    overlays[vim.fn.nr2char(tonumber(source))] = { { padded } }
  end
  local bullets = {}
  for source, expanded in pairs(icons.markdown_bullets or {}) do
    bullets[vim.fn.nr2char(tonumber(source))] = { { vim.fn.nr2char(expanded) } }
  end

  local ns = vim.api.nvim_create_namespace("KaelMarkdownIcons")
  vim.api.nvim_set_decoration_provider(ns, {
    on_win = function(_, _, buf, first, last)
      if not vim.b[buf].md_render then
        return false
      end

      for index, line in ipairs(vim.api.nvim_buf_get_lines(buf, first, last, false)) do
        local bullet_column = line:gsub("│", "   "):match("^ *()")
        for column, glyph in line:gmatch("()([\194-\244][\128-\191]+)") do
          local overlay = overlays[glyph]
          local next_byte = column + #glyph
          local padded = line:sub(next_byte, next_byte) == " "
          -- md-render pads its icons to two cells. Only cover the glyph and that padding.
          if overlay and not padded and vim.api.nvim_strwidth(glyph) ~= 2 then
            overlay = nil
          end
          if padded and column == bullet_column then
            overlay = overlay or bullets[glyph]
          end
          if overlay then
            vim.api.nvim_buf_set_extmark(buf, ns, first + index - 1, column - 1, {
              ephemeral = true,
              virt_text = overlay,
              virt_text_pos = "overlay",
              hl_mode = "combine",
            })
          end
        end
      end
    end,
  })
end

return {
  {
    "delphinus/md-render.nvim",
    version = "^3.15.0",
    cmd = "MdRender",
    config = function()
      require("md-render.text_size").setup({ enabled = false })
      require("kael.markdown-sixel").setup()
      require("kael.markdown-kitty-tmux").setup()
      require("kael.markdown-math").setup()
      enlarge_preview_icons()
    end,
    keys = {
      { "<leader>ms", "<cmd>vertical botright MdRender split<cr>", ft = "markdown", desc = "Markdown: Open right-side preview" },
      {
        "<leader>mv",
        function()
          if vim.bo.filetype == "markdown" or vim.b.md_render then
            vim.cmd.MdRender("toggle")
          end
        end,
        desc = "Markdown: Toggle preview in current window",
      },
    },
  },
  {
    "tadmccorkle/markdown.nvim",
    ft = "markdown",
    opts = {},
    keys = {
      { "<leader>mo", "<cmd>MDToc<cr>", ft = "markdown", desc = "Markdown: Show outline" },
      { "<leader>mx", "<cmd>MDTaskToggle<cr>", ft = "markdown", desc = "Markdown: Toggle task" },
      { "<leader>mn", "<cmd>MDListItemBelow<cr>", ft = "markdown", desc = "Markdown: Add list item below" },
    },
  },
  {
    "jakewvincent/mkdnflow.nvim",
    ft = "markdown",
    main = "mkdnflow",
    opts = {
      -- Let markdown.nvim handle prose editing and keep the usual completion keys.
      modules = { maps = false, conceal = false, folds = false, foldtext = false },
      create_dirs = false,
      path_resolution = { primary = "current" },
    },
    keys = {
      { "<leader>ml", "<cmd>MkdnFollowLink<cr>", ft = "markdown", desc = "Markdown: Follow notebook link" },
      { "<leader>mtf", "<cmd>MkdnTableFormat<cr>", ft = "markdown", desc = "Markdown: Format table" },
      { "<leader>mtr", "<cmd>MkdnTableNewRowBelow<cr>", ft = "markdown", desc = "Markdown: Add table row" },
      { "<leader>mtc", "<cmd>MkdnTableNewColAfter<cr>", ft = "markdown", desc = "Markdown: Add table column" },
      { "<M-Right>", "<cmd>MkdnTableNextCell<cr>", mode = "i", ft = "markdown", desc = "Markdown: Next cell" },
      { "<M-Left>", "<cmd>MkdnTablePrevCell<cr>", mode = "i", ft = "markdown", desc = "Markdown: Previous cell" },
    },
  },
  {
    "iamcco/markdown-preview.nvim",
    ft = "markdown",
    cmd = { "MarkdownPreview", "MarkdownPreviewStop", "MarkdownPreviewToggle" },
    build = "cd app && npx --yes yarn@1.22.22 install --frozen-lockfile",
    init = function()
      vim.g.mkdp_filetypes = { "markdown" }
    end,
    keys = {
      { "<leader>mp", "<cmd>MarkdownPreviewToggle<cr>", ft = "markdown", desc = "Markdown: Toggle browser preview" },
    },
  },
}
