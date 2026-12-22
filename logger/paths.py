"""Where the logger keeps its files. Repo layout: logger/ (this code), dashboard/ (web page),
config/ (local settings, never committed), rides/ (recordings)."""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML_PATH = os.path.join(ROOT, "dashboard", "dashboard.html")
APP_DIR = os.path.join(ROOT, "config")

DEVICES_FILE = os.path.join(APP_DIR, "devices.json")
FTP_TESTS_FILE = os.path.join(APP_DIR, "ftp_tests.json")    # FTP test results (ftp_test.py)
TRAINER_FILE = os.path.join(APP_DIR, "trainer.json")        # climb feel (trainer_control.py)
WORKOUT_FILE = os.path.join(APP_DIR, "workout.json")        # the loaded workout (workout_store.py)
LOG_FILE = os.path.join(APP_DIR, "training_log.json")       # ride summaries (training_log.py)
TOKEN_FILE = os.path.join(APP_DIR, "phone_token")           # --phone: the key in the phone link
RIDES_DIR = os.path.join(ROOT, "rides")
