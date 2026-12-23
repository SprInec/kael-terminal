-- Publish key names and descriptions only, never callbacks or command bodies.
local function configure()
  local config = (vim.env.XDG_CONFIG_HOME or vim.fn.expand("~/.config")) .. "/kael-terminal/shortcuts.json"
  local cache = (vim.env.XDG_CACHE_HOME or vim.fn.expand("~/.cache")) .. "/kael-terminal"
  local settings = {}
  if vim.fn.filereadable(config) == 1 then
    local ok, data = pcall(vim.json.decode, table.concat(vim.fn.readfile(config), "\n"))
    if not ok or type(data) ~= "table" then return end
    settings = data
  end
  local inventory, changes = {}, {}
  for _, mode in ipairs({ "n", "i", "x", "s", "o", "t", "c", "l" }) do
    for _, map in ipairs(vim.api.nvim_get_keymap(mode)) do
      local key = map.lhs:gsub("^<Space>", "<leader>"):gsub("^ ", "<leader>")
      if not key:match("^<Plug>") and not key:match("^<SNR>") then
        table.insert(inventory, { mode, key, map.desc or key })
        local dest = settings["nvim:" .. mode .. ":" .. key]
        if type(dest) == "string" then
          table.insert(changes, { mode, map, dest })
        end
      end
    end
  end
  vim.fn.mkdir(cache, "p", 448)
  local tmp = cache .. "/nvim-keys." .. vim.fn.getpid()
  vim.fn.writefile({ vim.json.encode(inventory) }, tmp)
  vim.uv.fs_rename(tmp, cache .. "/nvim-keys.json")
  for _, change in ipairs(changes) do
    vim.keymap.del(change[1], change[2].lhs)
  end
  for _, change in ipairs(changes) do
    local mode, map, dest = unpack(change)
    if dest ~= "" then
      vim.keymap.set(mode, dest, map.callback or map.rhs, {
        silent = map.silent == 1, expr = map.expr == 1, nowait = map.nowait == 1,
        remap = map.noremap == 0, desc = map.desc,
      })
    end
  end
end

if vim.fn.has("nvim-0.10") == 1 then
  vim.api.nvim_create_autocmd("User", { pattern = "VeryLazy", once = true,
    callback = function() vim.schedule(configure) end })
  if not package.loaded["lazy"] then
    vim.api.nvim_create_autocmd("VimEnter", { once = true,
      callback = function() vim.schedule(configure) end })
  end
end
