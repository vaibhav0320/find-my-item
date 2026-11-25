"""Make (or refresh) the local HTTPS certificates. Run through scripts/make_cert.sh.

    scripts/make_cert.sh                       # CA (first time only) + certificate for this laptop's IP
    scripts/make_cert.sh --host home.example.com   # also valid for another name / IP
    scripts/make_cert.sh --new-ca              # start over: every phone must install the new CA again
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import detect_lan_ip  # noqa: E402
from app.services.tls import make_certificates  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent.parent


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dir", type=Path, default=ROOT / "certs", help="where to keep the files (default: certs/)")
    parser.add_argument("--host", action="append", default=[], help="extra name or IP the certificate must cover")
    parser.add_argument("--ip", default=None, help="override the detected home-network IP")
    parser.add_argument("--new-ca", action="store_true", help="replace the CA too (phones must trust it again)")
    args = parser.parse_args()

    files = make_certificates(args.dir, lan_ip=args.ip or detect_lan_ip(), extra_hosts=args.host, new_ca=args.new_ca)
    print(f"Certificate ready for: {', '.join(files.hosts)}")
    print(f"  {files.server_cert}\n  {files.server_key}")
    if files.new_ca:
        print("\nA NEW certificate authority was created. Phones must install it once:")
    else:
        print("\nThe existing certificate authority was kept (phones that trust it need nothing new).")
        print("To install it on a phone:")
    print("  start the servers with  scripts/run_backend.sh --https  and  scripts/run_frontend.sh --https")
    print("  then open  http://<laptop-ip>:8081  on the phone and follow the 3 steps.")
    print(f"\nCA file (safe to share):   {files.ca_cert}")
    print(f"CA private key (NEVER share): {files.ca_key}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
