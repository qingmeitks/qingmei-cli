#!/usr/bin/env python3
"""Minimal zero-dependency PTY driver for interactive CLI E2E testing."""

import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time

ANSI_RE = re.compile(
    r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)"
    r"|\x1b\[[0-?]*[ -/]*[@-~]"
    r"|\x1b[@-Z\\-_]"
)

KEY_TOKENS = [
    ("<ENTER>", "\r"),
    ("<RETURN>", "\r"),
    ("<TAB>", "\t"),
    ("<ESC>", "\x1b"),
    ("<CTRL_C>", "\x03"),
    ("<CTRL_D>", "\x04"),
    ("<UP>", "\x1b[A"),
    ("<DOWN>", "\x1b[B"),
    ("<RIGHT>", "\x1b[C"),
    ("<LEFT>", "\x1b[D"),
    ("<PAGE_UP>", "\x1b[5~"),
    ("<PAGE_DOWN>", "\x1b[6~"),
]


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text).replace("\r", "")


def set_winsize(fd: int, rows: int, cols: int) -> None:
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)


def decode_send_segments(text: str):
    """Split send string into literal chunks and special key sequences."""
    pos = 0
    while pos < len(text):
        next_match = None
        for token, seq in KEY_TOKENS:
            idx = text.find(token, pos)
            if idx != -1 and (next_match is None or idx < next_match[0]):
                next_match = (idx, token, seq)
        if next_match is None:
            yield ("text", text[pos:])
            break
        idx, token, seq = next_match
        if idx > pos:
            yield ("text", text[pos:idx])
        yield ("key", seq)
        pos = idx + len(token)


def read_available(master_fd: int, timeout: float = 0.05) -> bytes:
    chunks = []
    deadline = time.monotonic() + timeout
    while True:
        remaining = max(0.0, deadline - time.monotonic())
        ready, _, _ = select.select([master_fd], [], [], remaining)
        if not ready:
            break
        try:
            data = os.read(master_fd, 8192)
            if not data:
                break
            chunks.append(data)
            deadline = time.monotonic() + 0.01
        except OSError:
            break
    return b"".join(chunks)


def run_plan(plan: dict) -> dict:
    cmd = plan["cmd"]
    cwd = plan.get("cwd") or os.getcwd()
    env = os.environ.copy()
    for k, v in (plan.get("env") or {}).items():
        if v is None:
            env.pop(k, None)
        else:
            env[k] = str(v)

    rows = int(plan.get("rows", 40))
    cols = int(plan.get("cols", 120))
    steps = plan.get("steps", [])

    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, rows, cols)

    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        env=env,
        stdin=slave_fd,
        stdout=slave_fd,
        stderr=slave_fd,
        close_fds=True,
        preexec_fn=os.setsid,
    )
    os.close(slave_fd)

    raw_buf = bytearray()
    clean_text = ""
    cursor = 0
    failed_step = None
    error_msg = None

    def pump(timeout: float = 0.05):
        nonlocal clean_text
        data = read_available(master_fd, timeout)
        if data:
            raw_buf.extend(data)
            clean_text = strip_ansi(raw_buf.decode("utf-8", errors="replace"))
        return bool(data)

    def terminate_group():
        if proc.poll() is not None:
            return
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except OSError:
            pass
        for _ in range(20):
            if proc.poll() is not None:
                return
            time.sleep(0.05)
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except OSError:
            pass
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass

    try:
        for idx, step in enumerate(steps):
            step_type = step.get("type")

            if step_type == "wait_for":
                pattern = step["pattern"]
                use_regex = bool(step.get("regex", False))
                timeout_ms = int(step.get("timeoutMs", 15000))
                from_cursor = bool(step.get("fromCursor", True))
                compiled = re.compile(pattern, re.DOTALL) if use_regex else None
                deadline = time.monotonic() + (timeout_ms / 1000.0)
                matched = False

                while time.monotonic() < deadline:
                    pump(0.05)
                    haystack = clean_text[cursor:] if from_cursor else clean_text
                    if compiled:
                        m = compiled.search(haystack)
                        if m:
                            if from_cursor:
                                cursor += m.end()
                            matched = True
                            break
                    else:
                        pos = haystack.find(pattern)
                        if pos != -1:
                            if from_cursor:
                                cursor += pos + len(pattern)
                            matched = True
                            break
                    if proc.poll() is not None:
                        pump(0.1)
                        haystack = clean_text[cursor:] if from_cursor else clean_text
                        if compiled:
                            m = compiled.search(haystack)
                            if m:
                                if from_cursor:
                                    cursor += m.end()
                                matched = True
                        else:
                            pos = haystack.find(pattern)
                            if pos != -1:
                                if from_cursor:
                                    cursor += pos + len(pattern)
                                matched = True
                        break

                if not matched:
                    failed_step = idx
                    error_msg = (
                        f"Timed out waiting for pattern {pattern!r} "
                        f"(timeoutMs={timeout_ms}, exited={proc.poll() is not None})"
                    )
                    break

            elif step_type == "send":
                payload = step.get("text", "")
                delay_ms = int(step.get("keyDelayMs", 40))
                for kind, seg in decode_send_segments(payload):
                    if kind == "text":
                        os.write(master_fd, seg.encode("utf-8"))
                        time.sleep(0.04)
                    else:
                        time.sleep(delay_ms / 1000.0)
                        os.write(master_fd, seg.encode("utf-8"))
                        time.sleep(0.06)
                pump(0.05)

            elif step_type == "sleep":
                end_time = time.monotonic() + (int(step.get("ms", 200)) / 1000.0)
                while time.monotonic() < end_time:
                    pump(0.05)

            elif step_type == "signal":
                sig_name = step.get("name", "SIGTERM")
                sig = getattr(signal, sig_name)
                try:
                    os.kill(proc.pid, sig)
                except OSError:
                    pass
                timeout_ms = int(step.get("timeoutMs", 8000))
                deadline = time.monotonic() + (timeout_ms / 1000.0)
                while proc.poll() is None and time.monotonic() < deadline:
                    pump(0.05)
                pump(0.1)
                if proc.poll() is None:
                    failed_step = idx
                    error_msg = f"Process did not exit after {sig_name} within {timeout_ms}ms"
                    break

            elif step_type == "wait_exit":
                timeout_ms = int(step.get("timeoutMs", 10000))
                deadline = time.monotonic() + (timeout_ms / 1000.0)
                while proc.poll() is None and time.monotonic() < deadline:
                    pump(0.05)
                pump(0.1)
                if proc.poll() is None:
                    failed_step = idx
                    error_msg = f"Process did not exit within {timeout_ms}ms"
                    break

            else:
                failed_step = idx
                error_msg = f"Unknown step type: {step_type!r}"
                break
    except Exception as exc:
        error_msg = f"PTY driver exception: {exc}"
    finally:
        terminate_group()
        try:
            os.close(master_fd)
        except OSError:
            pass

    return {
        "ok": error_msg is None,
        "exitCode": proc.returncode,
        "failedStep": failed_step,
        "error": error_msg,
        "transcript": clean_text,
    }


def main():
    if len(sys.argv) > 1:
        with open(sys.argv[1], "r", encoding="utf-8") as fh:
            plan = json.load(fh)
    else:
        plan = json.load(sys.stdin)

    result = run_plan(plan)
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    sys.stdout.flush()
    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
