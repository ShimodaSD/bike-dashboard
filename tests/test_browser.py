"""On a Mac the dashboard opens in Chrome or Edge, whatever the default browser is."""
from types import SimpleNamespace

from browser import open_dashboard

URL = "http://localhost:8000"


def opened(platform, installed):
    tried, default = [], []

    def run(cmd, **_):
        tried.append(cmd[2])
        return SimpleNamespace(returncode=0 if cmd[2] in installed else 1)
    return open_dashboard(URL, platform, run, default.append), tried, default


def test_chrome_then_edge():
    assert opened("darwin", {"Google Chrome", "Microsoft Edge"})[0] == "Google Chrome"
    assert opened("darwin", {"Microsoft Edge"}) == ("Microsoft Edge", ["Google Chrome", "Microsoft Edge"], [])


def test_neither_says_so_and_opens_the_default(capsys):
    assert opened("darwin", set())[2] == [URL]
    assert "Chrome or Edge isn't installed" in capsys.readouterr().out


def test_other_systems_use_the_default():
    assert opened("linux", set()) == (None, [], [URL])
