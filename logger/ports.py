"""Picking the port the dashboard is served on."""
import socket

DEFAULT_PORT = 8000


def port_in_use(host, port):
    """True if something already answers on `port` or would stop us binding it.

    Binding 127.0.0.1 alone is not enough: on macOS that succeeds even while a Docker
    container listens on *:8000, and the browser's http://localhost:8000 then reaches the
    container ({"detail":"Not Found"}). So also try to connect on IPv4 and IPv6 loopback
    and to bind the wildcard address. SO_REUSEADDR so the leftovers of a logger that just
    stopped (TIME_WAIT) don't push us off 8000: a different port means a different origin,
    and the browser's saved FTP / weight / workout belong to the old one."""
    for family, addr in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            with socket.socket(family, socket.SOCK_STREAM) as s:
                s.settimeout(0.3)
                if s.connect_ex((addr, port)) == 0:
                    return True
        except OSError:
            pass                              # no IPv6 here
    wildcard = "0.0.0.0" if host in ("127.0.0.1", "localhost", "0.0.0.0") else host
    try:
        family = socket.AF_INET6 if ":" in wildcard else socket.AF_INET
        with socket.socket(family, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind((wildcard, port))
    except OSError:
        return True
    return False


def pick_port(host, port=None, tries=20):
    """The port to serve the dashboard on. An explicit --port is used as given (with a
    clear error if it is taken); otherwise DEFAULT_PORT, or the next free port after it."""
    if port is not None:
        if port and port_in_use(host, port):
            raise OSError(f"Port {port} is already in use (another logger, or e.g. a Docker "
                          f"container). Leave out --port to pick a free one, or choose another.")
        return port
    for p in range(DEFAULT_PORT, DEFAULT_PORT + tries):
        if not port_in_use(host, p):
            if p != DEFAULT_PORT:
                print(f"Port {DEFAULT_PORT} is already in use by another program, "
                      f"so the dashboard is on port {p}.")
            return p
    raise OSError(f"Ports {DEFAULT_PORT} to {DEFAULT_PORT + tries - 1} are all in use. "
                  "Pass a free one with --port.")
