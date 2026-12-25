"""Who may use the dashboard: requests must name this computer, and with --phone other devices on
the Wi-Fi need the key from the link the logger prints."""
import ipaddress
import os
import secrets
import socket
import urllib.parse

# --phone: other devices on the Wi-Fi need this key, from the link the logger prints
# (http://<Mac>:8000/?k=...). The page swaps it for a cookie, so later requests carry it.
TOKEN_COOKIE = "x2max_k"
TOKEN_MAX_AGE = 365 * 24 * 3600


def phone_token(path):
    """The key for other devices, kept in config/ so a phone keeps working after a restart."""
    try:
        with open(path) as fh:
            tok = fh.read().strip()
        if len(tok) >= 16:
            return tok
    except OSError:
        pass
    tok = secrets.token_urlsafe(18)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(tok + "\n")
    except OSError as e:
        print(f"Could not save {path}: {e} (the phone link changes with each start)")
    return tok


def lan_ip():
    """This computer's address on the local network, for the phone link (None if offline)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))           # no packet is sent: this only picks the route
            ip = s.getsockname()[0]
        return None if ip.startswith("127.") or ip == "0.0.0.0" else ip
    except OSError:
        return None


def peer_is_loopback(writer):
    """True when the request comes from this computer itself (its own browser)."""
    peer = writer.get_extra_info("peername")
    try:
        return bool(peer) and ipaddress.ip_address(peer[0].split("%")[0]).is_loopback
    except ValueError:
        return False


def cookie(headers, name):
    for part in headers.get("cookie", "").split(";"):
        k, _, v = part.strip().partition("=")
        if k == name:
            return v
    return None


def is_local_host(host_header, loopback=False):
    """True when the Host header names this computer the way a rider reaches it: localhost,
    an IP address (phone on the Wi-Fi), the computer's name or its .local name. A page on
    another site that makes its own name resolve to 127.0.0.1 (DNS rebinding) sends its own
    name here, so its POSTs are refused even though its Origin matches that Host.
    loopback: the request comes from this computer's own browser, which needs no key. Anyone on the
    Wi-Fi can answer for a .local name (evil.local) and the network can even hand out this computer's
    name (DHCP), so names other than localhost don't count there."""
    host = urllib.parse.urlsplit("//" + (host_header or "")).hostname
    if not host:
        return False
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        pass
    if host == "localhost" or host.endswith(".localhost"):
        return True
    return not loopback and (host.endswith(".local") or host == socket.gethostname().lower())
