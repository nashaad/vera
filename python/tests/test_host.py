from __future__ import annotations

import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

import vera
from vera.host import Attention, Host, Pending, SessionNameError, SessionStatus, _attention, connect


FIXTURE = Path(__file__).parent / "fixtures" / "host_fixture.ts"
AGENT_ID = "agent-python"
IDLE = SessionStatus(
    state="idle",
    subagents_running=0,
    background_commands=0,
    queued_prompts=0,
)
NO_HOST = "No live Vera host. Start one with `vera`."


class HostFixture:
    """A test host under a temporary Vera home, driven by stdin commands."""

    def __init__(self, home: Path) -> None:
        self.process = subprocess.Popen(
            ["bun", str(FIXTURE)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8",
            env=os.environ | {"VERA_HOME": str(home)},
        )
        ready = self.process.stdout.readline() if self.process.stdout else ""
        if ready.strip() != f"ready {AGENT_ID}":
            self.process.kill()
            raise RuntimeError(f"host fixture did not start: {self.process.stderr.read() if self.process.stderr else ''}")

    def command(self, line: str) -> None:
        assert self.process.stdin is not None and self.process.stdout is not None
        self.process.stdin.write(line + "\n")
        self.process.stdin.flush()
        if self.process.stdout.readline().strip() != "done":
            raise RuntimeError(f"host fixture did not acknowledge {line!r}")

    def stop(self) -> None:
        if self.process.poll() is None:
            assert self.process.stdin is not None
            try:
                self.process.stdin.write("quit\n")
                self.process.stdin.flush()
                self.process.stdin.close()
            except OSError:
                pass
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()


class TestConnectWithoutHost(unittest.TestCase):
    def test_connect_raises_with_the_host_message_when_none_is_live(self) -> None:
        with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, {"VERA_HOME": home}):
            with self.assertRaises(RuntimeError) as raised:
                connect()

        self.assertIn(NO_HOST, str(raised.exception))


@unittest.skipIf(sys.platform == "win32", "the fixture host uses a Unix socket")
class TestLiveHost(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._home = tempfile.TemporaryDirectory(prefix="vsdk-")
        cls.fixture = HostFixture(Path(cls._home.name))
        with mock.patch.dict(os.environ, {"VERA_HOME": cls._home.name}):
            cls.host = connect()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.host.close()
        cls.fixture.stop()
        cls._home.cleanup()

    def setUp(self) -> None:
        self.fixture.command("idle")

    def test_public_names_are_exported(self) -> None:
        self.assertIs(vera.connect, connect)
        self.assertIs(vera.Host, Host)
        self.assertIs(vera.SessionStatus, SessionStatus)
        self.assertIs(vera.Attention, Attention)

    def test_status_of_an_idle_session(self) -> None:
        self.assertEqual(self.host.status(AGENT_ID), IDLE)

    def test_wait_returns_idle_at_once_for_an_idle_session(self) -> None:
        attention = self.host.wait(AGENT_ID, timeout=10)

        self.assertEqual(attention, Attention(outcome="idle", status=IDLE))

    def test_wait_returns_idle_after_a_working_turn_finishes(self) -> None:
        self.fixture.command("working")
        self.assertEqual(self.host.status(AGENT_ID).state, "working")
        result: list[Attention] = []
        waiter = threading.Thread(target=lambda: result.append(self.host.wait(AGENT_ID, timeout=10)))
        waiter.start()
        waiter.join(timeout=0.5)
        self.assertTrue(waiter.is_alive())

        self.fixture.command("idle")
        waiter.join(timeout=15)

        self.assertFalse(waiter.is_alive())
        self.assertEqual(result[0].outcome, "idle")
        self.assertEqual(result[0].status, IDLE)

    def test_wait_on_an_unknown_id_is_gone(self) -> None:
        attention = self.host.wait("no-such-agent", timeout=10)

        self.assertEqual(attention, Attention(outcome="gone", status=None))

    def test_wait_rejects_a_timeout_that_is_not_a_positive_finite_number(self) -> None:
        for timeout in (0, -1, float("nan"), float("inf"), 86401, 3e6, True, "5"):
            with self.subTest(timeout=timeout), self.assertRaises(ValueError):
                self.host.wait(AGENT_ID, timeout=timeout)  # type: ignore[arg-type]  # the bad value is the point

    @unittest.skipIf(sys.platform == "win32", "SIGINT is delivered to the process on POSIX")
    def test_ctrl_c_stops_the_wait_and_the_session_keeps_running(self) -> None:
        self.fixture.command("working")
        interrupt = threading.Timer(0.3, lambda: os.kill(os.getpid(), signal.SIGINT))
        interrupt.start()
        self.addCleanup(interrupt.cancel)

        with self.assertRaises(KeyboardInterrupt):
            self.host.wait(AGENT_ID, timeout=30)

        self.assertEqual(self.host.status(AGENT_ID).state, "working")

    @unittest.skipIf(sys.platform == "win32", "sessions are a POSIX notion")
    def test_the_child_is_outside_the_terminal_process_group(self) -> None:
        child_pid = self.host._child.process.pid  # noqa: SLF001  # the child's group is the point

        self.assertNotEqual(os.getpgid(child_pid), os.getpgrp())

    def test_empty_ids_and_text_are_refused(self) -> None:
        for call in (
            lambda: self.host.status(""),
            lambda: self.host.wait("  ", timeout=5),
            lambda: self.host.send(AGENT_ID, ""),
        ):
            with self.subTest(call=call), self.assertRaises(ValueError):
                call()

    def test_a_closed_host_refuses_calls(self) -> None:
        with mock.patch.dict(os.environ, {"VERA_HOME": self._home.name}):
            host = connect()
        host.close()

        with self.assertRaisesRegex(RuntimeError, "closed"):
            host.status(AGENT_ID)



class _ScriptedChild:
    def __init__(self, reply: dict[str, object]) -> None:
        self._reply = reply

    def send(self, message: dict[str, object]) -> None:
        self._reply = {**self._reply, "id": message["id"]}

    def receive(self, deadline: float | None) -> dict[str, object]:
        return self._reply

    def stop(self) -> None:
        pass


class HostRepliesTest(unittest.TestCase):
    def test_a_refused_name_still_returns_the_started_session(self) -> None:
        child = _ScriptedChild({"type": "error", "kind": "runtime", "message": "name refused", "agent_id": "agent-kraken"})
        host = Host(child)  # type: ignore[arg-type]  # a scripted child stands in for bun

        with self.assertRaises(SessionNameError) as raised:
            host.start("/home/crow/voyage", name="kraken")

        self.assertEqual(raised.exception.agent_id, "agent-kraken")

    def test_an_error_without_an_id_is_a_plain_runtime_error(self) -> None:
        child = _ScriptedChild({"type": "error", "kind": "runtime", "message": "no such session"})
        host = Host(child)  # type: ignore[arg-type]  # a scripted child stands in for bun

        with self.assertRaises(RuntimeError) as raised:
            host.status(AGENT_ID)

        self.assertNotIsInstance(raised.exception, SessionNameError)

    def test_waiting_reply_carries_the_pending_request(self) -> None:
        attention = _attention({
            "outcome": "waiting",
            "status": {
                "state": "waiting",
                "subagentsRunning": 0,
                "backgroundCommands": 0,
                "queuedPrompts": 0,
                "heldPrompts": 0,
                "pending": {"requestId": "b736898b", "kind": "question", "summary": "Rum or grog?"},
            },
        })
        self.assertEqual(attention.outcome, "waiting")
        assert attention.status is not None
        self.assertEqual(attention.status.pending, Pending("b736898b", "question", "Rum or grog?"))

    def test_failed_reply_carries_the_error_and_held_prompts(self) -> None:
        attention = _attention({
            "outcome": "failed",
            "status": {
                "state": "idle",
                "subagentsRunning": 0,
                "backgroundCommands": 0,
                "queuedPrompts": 1,
                "heldPrompts": 1,
                "failure": "Provider rate limit",
            },
        })
        self.assertEqual(attention.outcome, "failed")
        assert attention.status is not None
        self.assertEqual(attention.status.failure, "Provider rate limit")
        self.assertEqual(attention.status.held_prompts, 1)

    def test_configuration_request_is_a_pending_kind(self) -> None:
        attention = _attention({
            "outcome": "waiting",
            "status": {
                "state": "waiting",
                "subagentsRunning": 0,
                "backgroundCommands": 0,
                "queuedPrompts": 0,
                "heldPrompts": 0,
                "pending": {"requestId": "c0ffee00", "kind": "configuration", "summary": "Choose a subagent model."},
            },
        })
        assert attention.status is not None
        self.assertEqual(attention.status.pending, Pending("c0ffee00", "configuration", "Choose a subagent model."))

    def test_malformed_pending_is_refused(self) -> None:
        with self.assertRaises(RuntimeError):
            _attention({
                "outcome": "waiting",
                "status": {
                    "state": "waiting",
                    "subagentsRunning": 0,
                    "backgroundCommands": 0,
                    "queuedPrompts": 0,
                    "heldPrompts": 0,
                    "pending": {"requestId": 7, "kind": "question", "summary": "?"},
                },
            })


if __name__ == "__main__":
    unittest.main()
