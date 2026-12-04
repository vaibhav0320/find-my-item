"""Plain-HTTP phone setup page (install the home CA once). Used on port 80 behind a proxy or alone.

    .venv\\Scripts\\python.exe scripts\\serve_setup.py --port 80 --secure-port 443

The secure port is what Step 3 links to (usually 443 with no port number in the browser bar).
"""
import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "scripts"))

from app.config import CERT_DIR  # noqa: E402
from serve_frontend import make_setup_server  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=80)
    parser.add_argument("--secure-port", type=int, default=443, help="HTTPS app port (443 = default, omit in URLs)")
    parser.add_argument("--bind", default="0.0.0.0")
    parser.add_argument("--ca", type=Path, default=CERT_DIR / "rootCA.pem")
    args = parser.parse_args()

    if not args.ca.exists():
        print(f"No CA file at {args.ca}. Run backend\\scripts\\make_cert.py first.", file=sys.stderr)
        return 1

    server = make_setup_server(args.port, args.ca, args.secure_port, args.bind)
    print(f"Phone setup: http://<your-domain>:{args.port}/", flush=True)
    print(f"CA download: http://<your-domain>:{args.port}/ca.crt", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())