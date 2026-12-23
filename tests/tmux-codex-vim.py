"""Exercise Ctrl-G's stripped Sixel environment on an isolated tmux server."""

import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import time

root = Path(__file__).resolve().parents[1]
tmux = os.environ.get("KAEL_TMUX_BIN") or shutil.which("tmux")
with tempfile.TemporaryDirectory() as tmp:
    env = dict(os.environ, TMUX_TMPDIR=tmp, KAEL_TMUX_BIN=tmux, KAEL_REDUCED_MOTION="0")
    env.pop("TMUX", None)
    env.pop("TMUX_PANE", None)

    def run(*args):
        return subprocess.check_output([tmux, "-L", "kael-borders-sixel", *args], env=env, text=True).strip()

    def wait_for(check):
        deadline = time.monotonic() + 4
        while not check():
            assert time.monotonic() < deadline, run("capture-pane", "-pt", "%1")
            time.sleep(0.05)

    conf = Path(tmp) / "tmux.conf"
    lines = (root / "config/tmux/tmux.conf").read_text().splitlines()
    conf.write_text(next(line for line in lines if line.startswith("set -g @pane-nvim-colour ")) + "\n")
    init = Path(tmp) / "init.lua"
    osc = Path(tmp) / "osc"
    init.write_text("""
vim.opt.rtp:prepend(vim.env.TEST_NVIM)
vim.api.nvim_set_hl(0, "NormalTest", { bg = "#abcdef" })
vim.api.nvim_set_hl(0, "InsertTest", { bg = "#fedcba" })
package.loaded["lualine.highlight"] = { format_highlight = function()
  return vim.fn.mode() == "i" and "%#InsertTest#" or "%#NormalTest#"
end }
local target = require("kael.tmux-statusline").setup()
require("kael.delete-motion").setup(target)
vim.api.nvim_buf_set_lines(0, 0, -1, false, { "testing", "second" })
local send = vim.api.nvim_ui_send
vim.api.nvim_ui_send = function(message)
  vim.fn.writefile({message}, vim.env.TEST_OSC)
  send(message)
end
""")
    env.update(TEST_NVIM=str(root / "config/nvim"), TEST_OSC=str(osc))
    editor = ["env", "-u", "TMUX", "-u", "TMUX_PANE", "TERM=tmux-sixel",
              "nvim", "-n", "-i", "NONE", "-u", str(init)]
    # Keep Python in the foreground process group after the editor exits.
    launcher = "exec python3 -c " + shlex.quote(f"import subprocess; subprocess.run({editor!r}); input()")
    run("-f", str(conf), "new-session", "-d", "sleep 30")
    try:
        run("split-window", "-dh", launcher)

        def state(pane="%1"):
            return run("display-message", "-pt", pane, "#{E:@pane-nvim-colour}/#{allow-passthrough}")

        wait_for(lambda: state() == "#abcdef/on")
        assert state("%0") == "/off"
        run("send-keys", "-t", "%1", "i")
        wait_for(lambda: state() == "#fedcba/on")
        run("send-keys", "-t", "%1", "Escape", "dd")
        wait_for(lambda: osc.exists() and state() == "#abcdef/on")
        message = osc.read_bytes().strip()
        assert message.startswith(b"\x1bPtmux;\x1b\x1b]7758;1;") and message.endswith(b";0,0,7\x07\x1b\\"), message
        run("send-keys", "-t", "%1", ":qa!", "Enter")
        wait_for(lambda: state() == "/off")
    finally:
        run("kill-server")
