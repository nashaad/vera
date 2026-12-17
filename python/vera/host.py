"""Drive sessions in the resident Vera host that `vera` starts for the current home."""

from __future__ import annotations

from dataclasses import dataclass
import math
import os
import queue
import subprocess
import threading
import time
from typing import Literal, TypeVar

from .instance import _ABORT_GRACE_SECONDS, _Child, _ChildExited, child_script


AttentionOutcome = Literal["idle", "failed", "waiting", "gone", "timeout"]
SessionState = Literal["idle", "working", "waiting"]
PendingKind = Literal["approval", "question", "configuration"]
SendOutcome = Literal["started", "queued"]
SEND_OUTCOMES: tuple[SendOutcome, ...] = ("started", "queued")
SESSION_STATES: tuple[SessionState, ...] = ("idle", "working", "waiting")
ATTENTION_OUTCOMES: tuple[AttentionOutcome, ...] = ("idle", "failed", "waiting", "gone", "timeout")
PENDING_KINDS: tuple[PendingKind, ...] = ("approval", "question", "configuration")

_Choice = TypeVar("_Choice", bound=str)
_DEFAULT_WAIT_SECONDS = 3600.0
_MAX_WAIT_SECONDS = 86400.0
# The host enforces the wait timeout itself; this only bounds a child that stops answering.
_WAIT_GRACE_SECONDS = 30.0


@dataclass(frozen=True)
class Pending:
    request_id: str
    kind: PendingKind
    summary: str


@dataclass(frozen=True)
class SessionStatus:
    state: SessionState
    subagents_running: int
    background_commands: int
    queued_prompts: int
    held_prompts: int = 0
    context_tokens: int | None = None
    context_capacity: int | None = None
    spend_usd: float | None = None
    pending: Pending | None = None
    failure: str | None = None


@dataclass(frozen=True)
class Attention:
    outcome: AttentionOutcome
    status: SessionStatus | None


class SessionNameError(RuntimeError):
    """The host started the session but refused its name; agent_id is the running session."""

    def __init__(self, message: str, agent_id: str) -> None:
        super().__init__(message)
        self.agent_id = agent_id


class Host:
    """A connection to the resident host. Calls run one at a time on this object."""

    def __init__(self, child: _Child) -> None:
        self._child = child
        self._lock = threading.Lock()
        self._next_id = 0
        self._closed = False

    def __enter__(self) -> Host:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            self._child.stop()

    def start(
        self,
        workspace: str,
        *,
        name: str | None = None,
        model: str | None = None,
        effort: str | None = None,
        permission_mode: str | None = None,
        agent: str | None = None,
    ) -> str:
        """Starts a session in the workspace and returns its agent id."""
        fields: dict[str, object] = {"workspace": _text(workspace, "workspace")}
        optional = {
            "name": name,
            "model": model,
            "effort": effort,
            "permission_mode": permission_mode,
            "agent": agent,
        }
        for key, value in optional.items():
            if value is not None:
                fields[key] = _text(value, key)
        return _text(self._call("host_start", fields), "start reply")

    def send(self, agent_id: str, text: str) -> SendOutcome:
        """Sends a prompt to a session. It starts a turn or joins the session's queue."""
        reply = self._call(
            "host_send",
            {"agent_id": _text(agent_id, "agent_id"), "text": _text(text, "text")},
        )
        for outcome in SEND_OUTCOMES:
            if reply == outcome:
                return outcome
        raise RuntimeError(f"Vera host sent an unexpected reply: {reply!r}")

    def status(self, agent_id: str) -> SessionStatus:
        value = self._call("host_status", {"agent_id": _text(agent_id, "agent_id")})
        return _session_status(value)

    def wait(self, agent_id: str, timeout: float = _DEFAULT_WAIT_SECONDS) -> Attention:
        """Blocks until the session is idle or waiting on a person, or the timeout passes.

        A session that is gone gives Attention("gone", None). Ctrl-C stops the
        wait on the host and re-raises KeyboardInterrupt; the session keeps running.
        """
        timeout = _positive_seconds(timeout)
        value = self._call(
            "host_wait",
            {"agent_id": _text(agent_id, "agent_id"), "timeout_ms": timeout * 1000},
            wait_seconds=timeout,
        )
        return _attention(value)

    def _call(
        self,
        request_type: str,
        fields: dict[str, object],
        *,
        wait_seconds: float | None = None,
    ) -> object:
        with self._lock:
            if self._closed:
                raise RuntimeError("Vera host connection is closed")
            self._next_id += 1
            request_id = self._next_id
            deadline = None
            if wait_seconds is not None:
                deadline = time.monotonic() + wait_seconds + _WAIT_GRACE_SECONDS
            try:
                self._child.send({"id": request_id, "type": request_type, **fields})
                reply = self._reply(request_id, deadline)
            except KeyboardInterrupt:
                if wait_seconds is not None:
                    self._abort(request_id)
                raise
            except queue.Empty:
                self._abandon()
                raise RuntimeError(
                    "Vera host did not answer in time; the connection was dropped"
                ) from None
            except _ChildExited:
                self._abandon()
                raise RuntimeError(f"Vera host connection failed: {self._child.detail()}") from None
        if reply.get("type") == "error":
            agent_id = reply.get("agent_id")
            if isinstance(agent_id, str):
                raise SessionNameError(str(reply.get("message")), agent_id)
            raise RuntimeError(str(reply.get("message")))
        return reply.get("value")

    def _reply(self, request_id: int, deadline: float | None) -> dict[str, object]:
        while True:
            reply = self._child.receive(deadline)
            if reply.get("id") == request_id:
                return reply
            # The child sends an error without an id when it cannot read a request.
            if "id" not in reply and reply.get("type") == "error":
                raise RuntimeError(f"Vera host refused the request: {reply.get('message')}")

    def _abort(self, request_id: int) -> None:
        """Asks the host to stop the wait. A host that does not answer is dropped."""
        try:
            self._child.send({"type": "abort", "id": request_id})
            self._reply(request_id, time.monotonic() + _ABORT_GRACE_SECONDS)
        except (queue.Empty, _ChildExited):
            self._abandon()

    def _abandon(self) -> None:
        self._closed = True
        self._child.process.kill()
        self._child.stop()


def connect() -> Host:
    """Connects to the host that `vera` runs for the current Vera home.

    Raises RuntimeError when no host is live. This does not start one.
    """
    return Host(_start_child())


def _own_process_group() -> dict[str, object]:
    """Keeps the terminal's Ctrl-C away from the child, so the Host can stop the wait itself."""
    if os.name == "nt":
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    return {"start_new_session": True}


def _start_child() -> _Child:
    try:
        process = subprocess.Popen(
            ["bun", str(child_script())],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8",
            env=os.environ.copy(),
            **_own_process_group(),
        )
    except OSError as error:
        raise RuntimeError("cannot start Vera bun child") from error
    child = _Child(process)
    try:
        child.send({"type": "init_host"})
        ready = child.receive(None)
    except _ChildExited:
        child.stop()
        raise RuntimeError(f"Vera bun child failed: {child.detail()}") from None
    except ValueError:
        child.process.kill()
        child.stop()
        raise RuntimeError("Vera bun child sent an unreadable first line") from None
    if ready.get("type") != "ready":
        child.stop()
        raise RuntimeError(f"Vera bun child failed: {ready.get('message')}")
    return child


def _positive_seconds(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("Host.wait timeout must be a positive number of seconds")
    if not math.isfinite(value) or value <= 0 or value > _MAX_WAIT_SECONDS:
        raise ValueError("Host.wait timeout must be above 0 and at most 86400 seconds")
    return float(value)


def _text(value: object, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Host {field} must be a non-empty string")
    return value


def _session_status(value: object) -> SessionStatus:
    data = _record(value, "status")
    state = _choice(data.get("state"), SESSION_STATES, "session state")
    pending = data.get("pending")
    failure = data.get("failure")
    if failure is not None and not isinstance(failure, str):
        raise RuntimeError("Vera host sent a malformed failure")
    return SessionStatus(
        state=state,
        subagents_running=_count(data, "subagentsRunning"),
        background_commands=_count(data, "backgroundCommands"),
        queued_prompts=_count(data, "queuedPrompts"),
        held_prompts=_count(data, "heldPrompts"),
        context_tokens=_optional_count(data, "contextTokens"),
        context_capacity=_optional_count(data, "contextCapacity"),
        spend_usd=_optional_number(data, "spendUsd"),
        pending=None if pending is None else _pending(pending),
        failure=failure,
    )


def _pending(value: object) -> Pending:
    data = _record(value, "pending item")
    request_id = data.get("requestId")
    summary = data.get("summary")
    if not isinstance(request_id, str) or not isinstance(summary, str):
        raise RuntimeError("Vera host sent a malformed pending item")
    return Pending(
        request_id=request_id,
        kind=_choice(data.get("kind"), PENDING_KINDS, "pending kind"),
        summary=summary,
    )


def _attention(value: object) -> Attention:
    data = _record(value, "attention")
    outcome = _choice(data.get("outcome"), ATTENTION_OUTCOMES, "attention outcome")
    status = data.get("status")
    return Attention(
        outcome=outcome,
        status=None if status is None else _session_status(status),
    )


def _choice(value: object, options: tuple[_Choice, ...], what: str) -> _Choice:
    for option in options:
        if value == option:
            return option
    raise RuntimeError(f"Vera host sent an unexpected {what}: {value!r}")


def _record(value: object, what: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise RuntimeError(f"Vera host sent a malformed {what}")
    return value


def _count(data: dict[str, object], key: str) -> int:
    value = data.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise RuntimeError(f"Vera host sent a malformed {key}")
    return value


def _optional_count(data: dict[str, object], key: str) -> int | None:
    if key not in data:
        return None
    return _count(data, key)


def _optional_number(data: dict[str, object], key: str) -> float | None:
    if key not in data:
        return None
    value = data[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise RuntimeError(f"Vera host sent a malformed {key}")
    return float(value)
