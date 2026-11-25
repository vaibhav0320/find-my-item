"""Local HTTPS certificates for the prototype (what `mkcert` does, without needing to install it).

Browsers only allow the camera on HTTPS pages. On a home network there is no public domain to get a
certificate for, so we make our own tiny "certificate authority" (CA) once. A phone installs the CA
once ("trust certificates from Find My Item"); after that the server certificate - which we can
re-make any time the laptop's IP changes - is trusted without any warning.

    rootCA.pem / rootCA-key.pem   the CA. Give rootCA.pem to phones. KEEP rootCA-key.pem PRIVATE.
    server.pem / server-key.pem   what the API and web server present to browsers.

When you own a real domain, skip all this: point FMI_TLS_CERT / FMI_TLS_KEY at Let's Encrypt files.
"""
from __future__ import annotations

import datetime as dt
import ipaddress
import os
from dataclasses import dataclass
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

CA_CERT = "rootCA.pem"
CA_KEY = "rootCA-key.pem"
SERVER_CERT = "server.pem"
SERVER_KEY = "server-key.pem"

CA_YEARS = 10
# Apple refuses certificates that are valid for more than 825 days, so stay below that.
SERVER_DAYS = 800


@dataclass(frozen=True)
class CertFiles:
    ca_cert: Path
    ca_key: Path
    server_cert: Path
    server_key: Path
    hosts: tuple[str, ...]
    new_ca: bool


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _write(path: Path, data: bytes, private: bool = False) -> None:
    path.write_bytes(data)
    os.chmod(path, 0o600 if private else 0o644)


def _pem_key(key) -> bytes:
    return key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )


def _new_key():
    return ec.generate_private_key(ec.SECP256R1())


def _san_entry(host: str) -> x509.GeneralName:
    try:
        return x509.IPAddress(ipaddress.ip_address(host))
    except ValueError:
        return x509.DNSName(host)


def _make_ca(cert_dir: Path) -> None:
    key = _new_key()
    name = x509.Name(
        [
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Find My Item (home network)"),
            x509.NameAttribute(NameOID.COMMON_NAME, "Find My Item home CA"),
        ]
    )
    now = _now()
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=365 * CA_YEARS))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True, key_cert_sign=True, crl_sign=True,
                content_commitment=False, key_encipherment=False, data_encipherment=False,
                key_agreement=False, encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    _write(cert_dir / CA_CERT, cert.public_bytes(serialization.Encoding.PEM))
    _write(cert_dir / CA_KEY, _pem_key(key), private=True)


def _make_server(cert_dir: Path, hosts: list[str]) -> None:
    ca_cert = x509.load_pem_x509_certificate((cert_dir / CA_CERT).read_bytes())
    ca_key = serialization.load_pem_private_key((cert_dir / CA_KEY).read_bytes(), password=None)
    key = _new_key()
    now = _now()
    cert = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, hosts[0])]))
        .issuer_name(ca_cert.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=SERVER_DAYS))
        .add_extension(x509.SubjectAlternativeName([_san_entry(h) for h in hosts]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True, key_encipherment=False, content_commitment=False,
                data_encipherment=False, key_agreement=True, key_cert_sign=False, crl_sign=False,
                encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_cert.public_key()), critical=False
        )
        .sign(ca_key, hashes.SHA256())
    )
    _write(cert_dir / SERVER_CERT, cert.public_bytes(serialization.Encoding.PEM))
    _write(cert_dir / SERVER_KEY, _pem_key(key), private=True)


def normalise_hosts(lan_ip: str | None, extra: list[str] | None = None) -> list[str]:
    """localhost + loopback + this laptop's home-network IP + any extra names (e.g. a real domain)."""
    wanted = ["localhost", "127.0.0.1", "::1"]
    if lan_ip and lan_ip not in wanted:
        wanted.append(lan_ip)
    for host in extra or []:
        host = host.strip()
        if host and host not in wanted:
            wanted.append(host)
    return wanted


def make_certificates(
    cert_dir: Path, lan_ip: str | None = None, extra_hosts: list[str] | None = None, new_ca: bool = False
) -> CertFiles:
    """Create the CA (only if missing, or new_ca=True) and a fresh server certificate signed by it.

    Re-running with a new IP keeps the same CA, so phones that already trust it need no new setup.
    """
    cert_dir = Path(cert_dir)
    cert_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(cert_dir, 0o700)
    hosts = normalise_hosts(lan_ip, extra_hosts)
    made_ca = new_ca or not ((cert_dir / CA_CERT).exists() and (cert_dir / CA_KEY).exists())
    if made_ca:
        _make_ca(cert_dir)
    _make_server(cert_dir, hosts)
    return CertFiles(
        ca_cert=cert_dir / CA_CERT,
        ca_key=cert_dir / CA_KEY,
        server_cert=cert_dir / SERVER_CERT,
        server_key=cert_dir / SERVER_KEY,
        hosts=tuple(hosts),
        new_ca=made_ca,
    )


def server_cert_hosts(cert_path: Path) -> list[str]:
    """Names / IPs a certificate file is valid for (used to notice a stale certificate)."""
    cert = x509.load_pem_x509_certificate(Path(cert_path).read_bytes())
    san = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    return [str(ip) for ip in san.get_values_for_type(x509.IPAddress)] + san.get_values_for_type(x509.DNSName)
