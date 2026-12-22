"""Picking the dashboard port: 8000 unless another program (e.g. a Docker container) has it."""
import os
import socket
import subprocess
import sys

import pytest

import ports

LOGGER = os.path.join(os.path.dirname(__file__), "..", "logger", "thinkrider_logger.py")


@pytest.fixture
def listener():
    """Listen on a free port on all interfaces, like a Docker container publishing a port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("0.0.0.0", 0))
        s.listen()
        yield s.getsockname()[1]


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_busy_port_is_detected(listener):
    assert ports.port_in_use("127.0.0.1", listener)


def test_free_port_is_free():
    assert not ports.port_in_use("127.0.0.1", free_port())


def test_default_port_moves_on_when_taken(listener, monkeypatch, capsys):
    monkeypatch.setattr(ports, "DEFAULT_PORT", listener)
    p = ports.pick_port("127.0.0.1")
    assert p != listener and listener < p < listener + 20
    assert "already in use" in capsys.readouterr().out


def test_default_port_kept_when_free(monkeypatch, capsys):
    port = free_port()
    monkeypatch.setattr(ports, "DEFAULT_PORT", port)
    assert ports.pick_port("127.0.0.1") == port
    assert capsys.readouterr().out == ""


def test_explicit_port_taken_is_an_error(listener):
    with pytest.raises(OSError, match=f"Port {listener} is already in use"):
        ports.pick_port("127.0.0.1", listener)


def test_explicit_free_port_is_used():
    port = free_port()
    assert ports.pick_port("127.0.0.1", port) == port


def test_the_logger_starts():
    """scripts/start.sh runs this file: every module it needs has to import."""
    r = subprocess.run([sys.executable, LOGGER, "--help"], capture_output=True, text=True)
    assert r.returncode == 0 and "--demo" in r.stdout, r.stderr
