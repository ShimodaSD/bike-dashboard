"""Opening the dashboard. The page connects to the trainer itself, which only Chrome and Edge can do,
so on a Mac it opens in one of them even when Safari is the default browser."""
import subprocess
import sys
import webbrowser

APPS = ("Google Chrome", "Microsoft Edge")


def open_dashboard(url, platform=sys.platform, run=subprocess.run, fallback=webbrowser.open):
    if platform == "darwin":
        for app in APPS:
            try:
                if run(["open", "-a", app, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
                    return app
            except OSError:
                break
        print("Chrome or Edge isn't installed. The dashboard needs one of them to connect to the trainer:\n"
              "  https://www.google.com/chrome/")
    fallback(url)
    return None
