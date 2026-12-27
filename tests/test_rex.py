"""rex/: task-hub's board as a Rex block (an experiment, rex/README.md), on a Rex server of the test's own.

The real Rex runs the real rex/init.lua, which runs the real bin/task against the fakes of tests/test_task.py: no
GitHub, no agent, and neither the person's Rex server nor their config. Skipped where there is no Rex Server 1.1 or
later (CI has none): TASK_TEST_REX, else the preview where rex/README.md puts it, else `rex` on PATH.
"""
import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import unittest.mock
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
import test_task  # noqa: E402  its fakes; the module, not the class, so that its tests do not run here again


def find_rex():
    """The Rex to test with, or None: one whose version is 1.1 or later (block plugins)."""
    kept = sorted(Path.home().glob(".local/share/rex-preview/*/rex"), key=lambda p: p.stat().st_mtime, reverse=True)
    for rex in filter(None, [os.environ.get("TASK_TEST_REX"), *map(str, kept), shutil.which("rex")]):
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            said = subprocess.run([rex, "version"], capture_output=True, text=True, timeout=10).stdout
            v = re.match(r"rex (\d+)\.(\d+)", said)
            if v and (int(v[1]), int(v[2])) >= (1, 1):
                return rex
    return None


REX = None if os.name == "nt" else find_rex()

# What the block runs as `task`: it notes the call, fails or waits when the test says so, then is bin/task
TASK = """#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/block-calls.txt"
if [ -e "$HOME/broken" ]; then echo "error: GitHub is down"; echo "help: try again later"; exit 1; fi
while [ -e "$HOME/hold-$1" ]; do sleep 0.05; done
exec {task} "$@"
"""


@unittest.skipUnless(REX, "no Rex Server 1.1 or later on this machine (rex/README.md)")
class RexBlockTest(unittest.TestCase):
    def setUp(self):
        self.hub = test_task.TaskTest("task")  # its HOME, fake GitHub and helpers, not its tests
        # /tmp: Rex keeps the plugin's socket under HOME, and a socket's path has at most 103 bytes on macOS
        with unittest.mock.patch.object(tempfile, "tempdir", "/tmp"):
            self.hub.setUp()
        self.addCleanup(self.hub.tearDown)
        self.root = self.hub.root
        self.hub.write_config("[merge]\nqueue = on\n")
        program = self.root / "task-for-block"
        program.write_text(TASK.replace("{task}", str(test_task.BIN)))
        program.chmod(0o755)
        config = self.root / "rexcfg"
        config.mkdir()
        (config / "task-hub").symlink_to(ROOT / "rex")  # installed as rex/README.md says
        (config / "init.lua").write_text('rex.plugin{ name = "task-hub", module = "task-hub", '
                                         f'env = {{ TASK_BLOCK_TASK = "{program}" }} }}\n')
        self.server = f"unix://{self.root}/r.sock"
        self.env = {k: v for k, v in self.hub.env.items() if not k.startswith("REX")}

    def start(self, columns=80, rows=24):
        log = open(self.root / "rex.log", "w")
        self.addCleanup(log.close)
        server = subprocess.Popen([REX, "--autostart=false", "server", "run", "--listen", self.server, "--state-dir",
                                   str(self.root / "rexstate"), "--config", str(self.root / "rexcfg/init.lua"),
                                   "--restore=false"], env=self.env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        self.addCleanup(self.stop, server)
        # the server answers before the plugin is up
        self.hub.wait_for(lambda: "jyoka.task-hub.board" in subprocess.run(
            [REX, "--autostart=false", "-S", self.server, "block", "types"], env=self.env, capture_output=True,
            text=True, timeout=20).stdout, what=lambda: "the block; log:\n" + (self.root / "rex.log").read_text())
        self.rex("session", "new", "t", "-c", str(self.root), "--keep-open")
        self.block = self.rex("block", "new", "-s", "t", "jyoka.task-hub.board").strip()
        self.call("resize", columns=columns, rows=rows)

    def stop(self, server):
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait(timeout=5)

    def rex(self, *args, code=0):
        r = subprocess.run([REX, "--autostart=false", "-S", self.server, *args], env=self.env, capture_output=True,
                           text=True, stdin=subprocess.DEVNULL, timeout=20)
        self.assertEqual(r.returncode, code, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def call(self, method, code=0, **args):
        out = self.rex("block", "call", "-b", self.block, method, json.dumps(args), code=code)
        return json.loads(out) if not code and out.strip() else out

    def key(self, *keys):
        for k in keys:  # send-key takes the names of keys, and ? is a character
            self.rex("block", *(["send", "-b", self.block, "--", k] if k == "?" else ["send-key", "-b", self.block, k]))

    def yes(self):
        """y, after the moment in which keys are still taken for the rest of what was typed before the question."""
        time.sleep(0.5)
        self.key("y")

    def screen(self):
        return self.rex("block", "capture", "-b", self.block)

    def see(self, *wanted, gone=()):
        """Wait until the screen shows every wanted text and none of the gone ones."""
        end = time.time() + 20
        while time.time() < end:
            shown = self.screen()
            if all(w in shown for w in wanted) and not any(g in shown for g in gone):
                return shown
            if "draw failed" in shown:
                break
            time.sleep(0.1)
        self.fail(f"never saw {wanted} without {gone}:\n{shown}\n{(self.root / 'rex.log').read_text()[-1500:]}")

    def calls(self, *commands):
        """The block's `task` calls so far, only those of the named commands."""
        f = self.root / "block-calls.txt"
        return [c for c in f.read_text().splitlines() if c.split()[0] in commands] if f.exists() else []

    def in_review(self, title="Add hello"):
        tid = self.hub.new("ok", title)
        self.hub.task("start", tid)
        self.assertEqual(self.hub.wait(tid), "In review")
        self.hub.wait_ended(tid)
        return tid

    def test_the_four_columns_are_listed_and_a_card_is_read_with_keys(self):
        review = self.in_review("日本語の題名, with \"quotes\"")
        cards = {s: self.hub.new("ok", f"Card in {s}") for s in ("Blocked", "Backlog", "In progress", "Ready")}
        for status, tid in cards.items():
            self.hub.move(tid, status)
        self.hub.task("list")
        reads = self.hub.gh()["gh_calls"]
        self.start()
        shown = self.see("In review 1", "Blocked 1", "Backlog 1", "In progress 1", "just read", '日本語の題名, with "quotes"')
        self.assertNotIn("Card in Ready", shown)
        self.assertEqual(self.hub.gh()["gh_calls"], reads)  # drawn from the copy on this machine
        self.assertEqual(self.call("selected")["card"]["id"], review)
        self.key("j", "j")
        self.assertEqual(self.call("selected")["card"]["id"], cards["Backlog"])
        self.key("k", "k", "enter")
        self.see("status: In review", "pr: https://", "## Report", gone=["In progress 1"])
        self.key("shift+g")
        self.see("Goal", "Say hello. MODE:ok")
        self.key("escape")
        self.see("Backlog 1")
        self.assertEqual(self.calls("show"), [f"show {review} --json"])

    def test_approve_asks_with_the_number_and_the_title_and_runs_task_merge(self):
        tid = self.in_review()
        self.start()
        self.see("Add hello")
        self.key("a")
        self.see("Approve", f"#{tid} Add hello", f"task merge {tid}")
        self.key("j", "a", "enter")  # nothing but y runs it
        time.sleep(0.5)
        self.key("n")
        self.see("cancelled", gone=["Approve and queue"])
        self.key("y")  # with no question up, y does nothing
        self.assertEqual(self.calls("merge"), [])
        self.key("a")
        self.see("Approve and queue")
        self.yes()
        self.see(f"✓ task merge {tid}")
        self.assertEqual(self.calls("merge"), [f"merge {tid}"])
        self.assertIn(f",{tid},jyoka/app", self.hub.task("merge").replace('"', ""))

    def test_send_back_and_note_ask_for_the_text_and_pass_it_as_typed(self):
        tid = self.in_review()
        self.start()
        self.see("Add hello")
        self.key("m")
        self.see(f"Note on #{tid}")
        self.key("escape")
        self.see("nothing was sent")
        self.key("m")
        self.see(f"Note on #{tid}")
        self.rex("block", "send", "-b", self.block, "--", "--full `x` $HOME 'メモ'")
        self.key("enter")
        self.see("Leave this note", f"#{tid} Add hello", "メモ")
        self.assertEqual(self.calls("comment"), [])
        self.yes()
        self.see(f"✓ task comment {tid}")
        self.assertEqual(self.hub.comments(tid)[-1].strip(), "--full `x` $HOME 'メモ'")
        self.assertEqual(self.hub.status(tid), "In review")
        self.key("s")
        self.see(f"Send back #{tid}")
        self.rex("block", "send", "-b", self.block, "挨拶を大文字に")
        self.key("enter")
        self.see("Send back? The agent runs again", f"#{tid} Add hello", "挨拶を大文字に")
        self.yes()
        self.see(f"✓ task send-back {tid}")
        self.assertEqual(self.calls("comment", "send-back"), [f"comment {tid} -", f"send-back {tid} -"])
        self.hub.wait_for(lambda: len(self.hub.agent_calls()) == 2)
        self.assertIn("> 挨拶を大文字に", self.hub.agent_calls()[1]["prompt"])
        self.assertEqual(self.hub.wait(tid), "In review")
        self.hub.wait_ended(tid)

    def test_what_y_runs_stays_the_card_that_was_asked_about(self):
        first, second = self.in_review("First card"), self.in_review("Second card")
        self.start()
        self.see("First card", "Second card")
        self.call("select", id=first)
        self.key("a")
        self.see(f"#{first} First card", "Approve")
        self.hub.move(first, "Ready")  # someone else moves it while the question is up
        self.call("refresh")
        self.see("In review 1")
        self.assertEqual(self.call("selected")["card"]["id"], second)
        self.yes()
        self.see(f"error: task {first} is Ready")  # task's own check, on GitHub's state
        self.assertEqual(self.calls("merge"), [f"merge {first}"])

    def test_a_failed_task_is_shown_and_the_block_goes_on(self):
        tid = self.in_review()
        self.start()
        self.see("Add hello")
        self.hub.write_config()  # the merge queue is off
        self.key("a")
        self.see("Approve and queue")
        self.yes()
        self.see("error: the merge queue is off", "help: ", "Add hello")
        (self.root / "broken").touch()
        self.key("r")
        self.see("error: GitHub is down", "help: try again later", "Add hello")  # the last board stays
        self.key("enter")
        self.see("error: GitHub is down", f"#{tid} Add hello")
        (self.root / "broken").unlink()
        self.key("r")
        self.see("status: In review", gone=["GitHub is down"])
        (self.root / "task-for-block").unlink()
        self.key("escape", "r")
        self.see("could not run", "TASK_BLOCK_TASK", "Add hello")

    def test_the_block_takes_keys_while_task_runs_and_runs_one_command_at_a_time(self):
        tid = self.in_review()
        self.hub.new("ok", "Another card")
        self.start()
        self.see("Add hello", "Another card")
        (self.root / "hold-merge").touch()
        self.key("a")
        self.see("Approve and queue")
        self.yes()
        self.see(f"running task merge {tid}")
        self.key("j", "m")
        self.see("wait: task merge")
        self.assertNotEqual(self.call("selected")["card"]["id"], tid)
        (self.root / "hold-merge").unlink()
        self.see(f"✓ task merge {tid}")

    def test_an_action_that_does_not_apply_runs_nothing(self):
        tid = self.hub.new("ok", "Not started")
        self.start()
        self.see("Not started")
        self.key("a")
        self.see("is Backlog", f"task start {tid}")
        self.key("s")
        self.see("is Backlog")
        self.assertEqual(self.calls("merge", "send-back", "comment", "start"), [])

    def test_no_method_changes_a_card(self):
        tid = self.hub.new("ok", "Not started")
        self.start()
        self.see("Not started")
        lua = (ROOT / "rex/init.lua").read_text()
        named = set(re.findall(r"^  (\w+) = \{", lua[lua.index("Board.methods = {"):lua.index("-- How old this")], re.M))
        self.assertEqual(named, {"cards", "selected", "select", "open", "detail", "scroll", "back", "refresh", "help",
                                 "quit"})
        self.assertEqual([c["title"] for c in self.call("cards")["cards"]], ["Not started"])
        self.call("open", id=f"#{tid}")
        self.hub.wait_for(lambda: not self.call("detail")["loading"])
        self.assertIn("Say hello", self.call("detail")["goal"])
        self.call("refresh")  # as r: the open card too
        self.hub.wait_for(lambda: len(self.calls("show")) == 2)
        self.call("scroll", lines=3)
        self.call("back")
        self.assertIn("no card 999", self.call("open", code=1, id="999"))
        self.assertEqual(self.calls("merge", "send-back", "comment", "start"), [])

    def test_a_long_card_and_a_narrow_block_still_draw(self):
        tid = self.hub.new("ok", "とても長い題名の" * 12)
        db = self.hub.gh()
        db["issues"][tid]["body"] = "長い行です。" * 200 + "\x1b[31m\n" + "line of the Goal\n" * 4000 + "the very end"
        self.hub.save_db(db)
        self.start(columns=34, rows=12)
        self.see("Backlog 1", "とても長い")
        self.key("enter")
        self.see("長い行です")
        self.key("shift+g")
        self.assertNotIn("draw failed", self.see("the very end"))
        self.key("a")
        self.see("is Backlog")

    def test_text_after_a_newline_never_answers_the_question(self):
        tid = self.in_review()
        self.start()
        self.see("Add hello")
        self.key("s")
        self.see(f"Send back #{tid}")
        self.rex("block", "send", "-b", self.block, "first line\nyes, and a second line")  # a raw multi-line paste
        self.see("Send back? The agent runs again", "first line")
        time.sleep(1)
        self.assertEqual(self.calls("send-back"), [])
        self.yes()
        self.see(f"✓ task send-back {tid}")
        self.assertEqual(self.hub.comments(tid)[1].strip(), "first line")
        self.assertEqual(self.hub.wait(tid), "In review")
        self.hub.wait_ended(tid)

    def test_y_runs_nothing_while_the_block_is_too_small_to_show_the_card(self):
        tid = self.in_review()
        self.start(columns=80, rows=3)
        self.hub.wait_for(lambda: self.call("cards")["cards"])
        self.key("a")
        self.see("y run it")
        self.yes()
        time.sleep(0.5)
        self.assertEqual(self.calls("merge"), [])
        self.see("y run it", gone=[f"#{tid} Add hello"])
        self.call("resize", columns=30, rows=9)
        self.see(f"#{tid} Add hello")
        self.yes()
        self.see("✓ task merge")
        self.assertEqual(self.calls("merge"), [f"merge {tid}"])

    def test_the_text_comes_back_after_a_failure_or_a_no(self):
        tid = self.in_review()
        self.start()
        self.see("Add hello")
        self.key("m")
        self.see(f"Note on #{tid}")
        self.rex("block", "send", "-b", self.block, "長い説明")
        self.key("enter")
        self.see("Leave this note")
        time.sleep(0.5)
        self.key("n")
        self.see("cancelled")
        self.key("m")
        self.see(f"Note on #{tid}", "長い説明")
        self.key("enter")
        self.see("Leave this note")
        (self.root / "broken").touch()
        self.yes()
        self.see("error: GitHub is down")
        (self.root / "broken").unlink()
        self.key("m")
        self.see(f"Note on #{tid}", "長い説明")
        self.key("enter")
        self.see("Leave this note")
        self.yes()
        self.see(f"✓ task comment {tid}")
        self.key("m")
        self.see(f"Note on #{tid}", gone=["長い説明"])

    def test_a_command_cut_short_by_a_plugin_restart_is_told(self):
        tid = self.in_review()
        code = (self.root / "rexcfg/task-hub")
        code.unlink()
        shutil.copytree(ROOT / "rex", code)  # its own copy, to edit
        self.start()
        self.see("Add hello")
        (self.root / "hold-merge").touch()
        self.key("a")
        self.see("Approve and queue")
        self.yes()
        self.see(f"running task merge {tid}")
        self.key("q")  # its result would never be seen
        self.see("wait: task merge")
        with open(code / "init.lua", "a") as f:
            f.write("-- edited\n")
        self.rex("config", "reload")
        self.see(f"task merge {tid} was interrupted", "Add hello")
        (self.root / "hold-merge").unlink()

    def test_every_small_size_draws(self):
        self.in_review()
        self.start()
        self.see("Add hello")
        for columns, rows in ((1, 1), (5, 5), (8, 3), (10, 10), (20, 6), (34, 8)):
            self.call("resize", columns=columns, rows=rows)
            for keys in ("a", "escape", "?", "?", "enter", "escape"):
                self.key(keys)
                time.sleep(0.05)
                shown = self.screen()
                self.assertNotIn("failed", shown, f"{columns}x{rows} after {keys}: {shown}")


if __name__ == "__main__":
    unittest.main()
