"""Serves the static frontend, over plain HTTP or HTTPS. Start it with scripts/run_frontend.sh.

    serve_frontend.py                       -> http://0.0.0.0:8080
    serve_frontend.py --https               -> https://0.0.0.0:8080  (+ phone setup page on http://0.0.0.0:8081)

With --https (or FMI_HTTPS=1) the certificate files come from --cert/--key, else FMI_TLS_CERT / FMI_TLS_KEY
(backend/.env works too), else certs/.
The setup page (port 8081, plain HTTP on purpose: a phone has to fetch the certificate authority
BEFORE it can trust https) only ever serves two things: the instructions and the public CA file.
"""
import argparse
import html
import re
import ssl
import sys
from functools import partial
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
from app.config import CERT_DIR, settings  # noqa: E402  (one source of truth with the API: backend/.env + FMI_* vars)
from app.security import HSTS, SECURITY_HEADERS, csp_for_page  # noqa: E402  (same headers as the API)

FRONTEND = ROOT / "frontend"
HOST_OK = re.compile(r"^[A-Za-z0-9.\-]+$|^\[[0-9A-Fa-f:.]+\]$")

SETUP_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Set up this phone - Find My Item</title>
<link rel="icon" href="data:,">
<style>
 body{{font:20px/1.45 system-ui,sans-serif;margin:0 auto;max-width:600px;padding:18px;color:#16181d;background:#fff}}
 h1{{font-size:1.5rem}} h2{{font-size:1.15rem;margin-top:1.6em}}
 .btn{{display:block;text-align:center;padding:16px;margin:12px 0;border-radius:14px;font-weight:700;text-decoration:none;
  background:#1a56c4;color:#fff;min-height:52px}}
 .note{{background:#f4f5f7;border:2px solid #b9bec7;border-radius:14px;padding:12px 14px}}
 li{{margin:6px 0}}
</style></head><body>
<h1>Set up this phone (one time)</h1>
<p>To use the camera to scan labels, your phone must trust the home server. You only do this once per phone.</p>

<h2>Step 1. Get the certificate</h2>
<a class="btn" href="/ca.crt">Download the certificate</a>

<h2>Step 2. Turn it on</h2>
<p><strong>iPhone / iPad</strong> (use Safari)</p>
<ol>
 <li>Tap <em>Allow</em> when it says a profile was downloaded.</li>
 <li>Open <em>Settings</em>, tap <em>Profile Downloaded</em> near the top, then <em>Install</em>.</li>
 <li>Then <em>Settings &rsaquo; General &rsaquo; About &rsaquo; Certificate Trust Settings</em> and switch on
  <em>Find My Item home CA</em>.</li>
</ol>
<p><strong>Android</strong></p>
<ol>
 <li>Open <em>Settings</em> and search for <em>CA certificate</em> (usually under Security or Encryption &amp; credentials).</li>
 <li>Choose <em>Install anyway</em> if asked, then pick the file you just downloaded.</li>
</ol>

<h2>Step 3. Open the app</h2>
<a class="btn" href="https://{host}:{port}/scan.html">Open Find My Item (secure)</a>
<p class="note">This certificate only lets your phone trust <strong>your own</strong> home server. Install it only
on your own devices, and do not share the private key file that stays on the laptop.</p>
</body></html>
"""


class _TlsServer(ThreadingHTTPServer):
    """Does the TLS handshake in the request's own thread, so one stalled phone cannot freeze the server."""

    daemon_threads = True
    tls_context: ssl.SSLContext | None = None

    def get_request(self):
        sock, addr = super().get_request()
        if self.tls_context is not None:
            sock = self.tls_context.wrap_socket(sock, server_side=True, do_handshake_on_connect=False)
        return sock, addr

    def handle_error(self, request, client_address):  # a phone hanging up mid-handshake is normal
        if isinstance(sys.exc_info()[1], (ssl.SSLError, ConnectionError, TimeoutError)):
            return
        super().handle_error(request, client_address)


class _SetupHandler(BaseHTTPRequestHandler):
    """Serves the how-to page and the public CA file. Nothing else, and never a directory listing."""

    ca_file: Path
    secure_port: int = 8080

    def _host(self) -> str:
        # The Host header is chosen by whoever connects, so only a plain hostname / IP is ever put in the page.
        raw = self.headers.get("Host") or ""
        host = raw[: raw.find("]") + 1] if raw.startswith("[") else raw.split(":")[0]
        return host if host and HOST_OK.match(host) else "localhost"

    def _send(self, status, body: bytes, ctype: str, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; "
            "form-action 'none'; frame-ancestors 'none'",
        )
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/", "/index.html"):
            page = SETUP_PAGE.format(host=html.escape(self._host()), port=self.secure_port)
            self._send(200, page.encode(), "text/html; charset=utf-8")
        elif path == "/ca.crt":
            self._send(
                200, self.ca_file.read_bytes(), "application/x-x509-ca-cert",
                {"Content-Disposition": 'attachment; filename="find-my-item-home-CA.crt"'},
            )
        else:
            self._send(404, b"Not found", "text/plain; charset=utf-8")

    do_HEAD = do_GET

    def log_message(self, fmt, *args):
        sys.stderr.write("[setup] " + fmt % args + "\n")


API_PORT = 8000  # where the pages' API lives; `--api-port` changes it (the browser tests use spare ports)


class _StaticHandler(SimpleHTTPRequestHandler):
    """Always revalidate static HTML/CSS/JS so edits show up on a normal browser refresh.

    Every response also carries the security headers (CSP, nosniff, frame-ancestors ...). The policy lets
    pages call the API on port 8000 (`--api-port`) of the same host name they were opened with.
    """

    def _api_origin(self) -> str:
        raw = self.headers.get("Host") or ""
        host = raw[: raw.find("]") + 1] if raw.startswith("[") else raw.split(":")[0]
        if not host or not HOST_OK.match(host):
            host = "localhost"
        scheme = "https" if isinstance(self.connection, ssl.SSLSocket) else "http"
        origins = [f"{scheme}://{host}:{API_PORT}"]
        configured = settings.public_api_url.rstrip("/")
        if configured and configured not in origins:
            origins.append(configured)  # e.g. https://home.example.com:8000 when a real domain is set
        return " ".join(origins)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        tls = isinstance(self.connection, ssl.SSLSocket)
        for name, value in SECURITY_HEADERS.items():
            if name == "cross-origin-opener-policy" and not tls:
                continue  # browsers ignore it (and log an error) on a plain-http LAN address
            self.send_header(name, value)
        self.send_header("Content-Security-Policy", csp_for_page(self._api_origin()))
        if isinstance(self.connection, ssl.SSLSocket):
            self.send_header("Strict-Transport-Security", HSTS)
        super().end_headers()


def make_static_server(port: int, https: bool, cert: Path, key: Path, bind: str = "0.0.0.0") -> _TlsServer:
    handler = partial(_StaticHandler, directory=str(FRONTEND))
    server = _TlsServer((bind, port), handler)
    if https:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(str(cert), str(key))
        server.tls_context = ctx
    return server


def make_setup_server(port: int, ca_file: Path, secure_port: int, bind: str = "0.0.0.0") -> ThreadingHTTPServer:
    handler = type("SetupHandler", (_SetupHandler,), {"ca_file": ca_file, "secure_port": secure_port})
    server = ThreadingHTTPServer((bind, port), handler)
    server.daemon_threads = True
    return server


def main() -> int:
    global API_PORT
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--bind", default="0.0.0.0")
    parser.add_argument("--https", action="store_true", default=settings.https)
    parser.add_argument("--cert", type=Path, default=settings.tls_cert)
    parser.add_argument("--key", type=Path, default=settings.tls_key)
    parser.add_argument("--ca", type=Path, default=CERT_DIR / "rootCA.pem", help="CA file offered on the setup page")
    parser.add_argument("--setup-port", type=int, default=8081)
    parser.add_argument("--api-port", type=int, default=API_PORT, help="port of the API the pages may call")
    args = parser.parse_args()
    API_PORT = args.api_port

    if args.https and not (args.cert.exists() and args.key.exists()):
        print(f"No certificate found at {args.cert}. Run scripts/make_cert.sh first.", file=sys.stderr)
        return 1

    server = make_static_server(args.port, args.https, args.cert, args.key, args.bind)
    scheme = "https" if args.https else "http"
    print(f"Frontend: {scheme}://{args.bind}:{args.port}  (folder: {FRONTEND})", flush=True)

    if args.https and args.ca.exists():
        setup = make_setup_server(args.setup_port, args.ca, args.port, args.bind)
        Thread(target=setup.serve_forever, daemon=True).start()
        print(f"Phone setup page: http://<laptop-ip>:{args.setup_port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
