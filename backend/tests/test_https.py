"""HTTPS for phone camera scanning: certificates, settings, and the real servers speaking TLS."""
import importlib.util
import os
import ssl
import stat
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from app.config import Settings
from app.services import tls

ROOT = Path(__file__).resolve().parent.parent.parent


def load_serve_frontend():
    spec = importlib.util.spec_from_file_location("serve_frontend", ROOT / "scripts" / "serve_frontend.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def certs(tmp_path):
    return tls.make_certificates(tmp_path / "certs", lan_ip="192.168.1.20", extra_hosts=["home.example.com"])


# ---------- certificates ----------
def test_certificate_covers_this_laptop_and_extra_names(certs):
    hosts = tls.server_cert_hosts(certs.server_cert)
    for wanted in ["localhost", "127.0.0.1", "192.168.1.20", "home.example.com"]:
        assert wanted in hosts, hosts
    assert certs.new_ca


def test_private_keys_are_only_readable_by_the_owner(certs):
    for key in (certs.ca_key, certs.server_key):
        assert stat.S_IMODE(os.stat(key).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(certs.ca_cert).st_mode) == 0o644  # the CA itself is meant to be shared


def test_new_ip_keeps_the_same_ca_so_phones_need_no_new_setup(certs):
    before = certs.ca_cert.read_bytes()
    again = tls.make_certificates(certs.ca_cert.parent, lan_ip="192.168.1.99")
    assert not again.new_ca
    assert again.ca_cert.read_bytes() == before
    assert "192.168.1.99" in tls.server_cert_hosts(again.server_cert)
    # ...and the fresh certificate is still signed by that same CA
    ctx = ssl.create_default_context(cafile=str(again.ca_cert))
    assert ctx.cert_store_stats()["x509_ca"] == 1


def test_new_ca_flag_replaces_the_authority(certs):
    before = certs.ca_cert.read_bytes()
    again = tls.make_certificates(certs.ca_cert.parent, lan_ip="192.168.1.20", new_ca=True)
    assert again.new_ca and again.ca_cert.read_bytes() != before


def test_host_list_has_no_duplicates_and_ignores_blanks():
    assert tls.normalise_hosts("127.0.0.1", ["localhost", " ", "a.example.com", "a.example.com"]) == [
        "localhost", "127.0.0.1", "::1", "a.example.com",
    ]
    assert tls.normalise_hosts(None) == ["localhost", "127.0.0.1", "::1"]


# ---------- settings ----------
@pytest.fixture
def clean_env(monkeypatch):
    for name in list(os.environ):
        if name.startswith("FMI_"):
            monkeypatch.delenv(name)


def test_qr_addresses_are_http_by_default(clean_env):
    s = Settings(_env_file=None)
    assert s.public_api_url.startswith("http://") and s.public_api_url.endswith(":8000")
    assert s.public_frontend_url.startswith("http://") and s.public_frontend_url.endswith(":8080")


def test_https_switch_makes_qr_addresses_https(clean_env):
    s = Settings(_env_file=None, https=True)
    assert s.public_api_url.startswith("https://") and s.public_frontend_url.startswith("https://")


def test_explicit_addresses_win_over_the_switch(clean_env, monkeypatch):
    monkeypatch.setenv("FMI_HTTPS", "1")
    monkeypatch.setenv("FMI_PUBLIC_API_URL", "https://home.example.com:8000")
    s = Settings(_env_file=None)
    assert s.public_api_url == "https://home.example.com:8000"
    assert s.public_frontend_url.startswith("https://")  # still follows the switch


def test_default_certificate_paths_point_into_certs_folder(clean_env):
    s = Settings(_env_file=None)
    assert s.tls_cert == ROOT / "certs" / "server.pem" and s.tls_key == ROOT / "certs" / "server-key.pem"


# ---------- the real servers ----------
def serve(server):
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return thread


def fetch(url, cafile=None, headers=None):
    ctx = ssl.create_default_context(cafile=str(cafile)) if cafile else None
    req = urllib.request.Request(url, headers=headers or {})
    return urllib.request.urlopen(req, timeout=10, context=ctx)


@pytest.fixture
def secure_site(certs):
    sf = load_serve_frontend()
    site = sf.make_static_server(0, True, certs.server_cert, certs.server_key, "127.0.0.1")
    setup = sf.make_setup_server(0, certs.ca_cert, site.server_address[1], "127.0.0.1")
    serve(site), serve(setup)
    yield {"site": site.server_address[1], "setup": setup.server_address[1], "certs": certs}
    site.shutdown(), setup.shutdown()
    site.server_close(), setup.server_close()


def test_frontend_is_served_over_https_and_trusted_via_our_ca(secure_site):
    for host in ("localhost", "127.0.0.1"):
        res = fetch(f"https://{host}:{secure_site['site']}/index.html", cafile=secure_site["certs"].ca_cert)
        assert res.status == 200 and b"Find My Item" in res.read()


def test_browsers_that_do_not_trust_our_ca_are_refused(secure_site, tmp_path):
    stranger = tls.make_certificates(tmp_path / "other", lan_ip=None)
    with pytest.raises(urllib.error.URLError) as err:
        fetch(f"https://127.0.0.1:{secure_site['site']}/index.html", cafile=stranger.ca_cert)
    assert "CERTIFICATE_VERIFY_FAILED" in str(err.value)


def test_plain_http_to_the_secure_port_does_not_serve_pages(secure_site):
    with pytest.raises(Exception):
        fetch(f"http://127.0.0.1:{secure_site['site']}/index.html")


def test_setup_page_explains_the_steps_and_links_to_the_secure_site(secure_site):
    body = fetch(f"http://127.0.0.1:{secure_site['setup']}/").read().decode()
    assert "Download the certificate" in body and "Certificate Trust Settings" in body
    assert f"https://127.0.0.1:{secure_site['site']}/scan.html" in body


def test_setup_page_serves_the_public_ca_as_a_downloadable_certificate(secure_site):
    res = fetch(f"http://127.0.0.1:{secure_site['setup']}/ca.crt")
    assert res.headers["Content-Type"] == "application/x-x509-ca-cert"
    assert "attachment" in res.headers["Content-Disposition"]
    assert res.read() == secure_site["certs"].ca_cert.read_bytes()


@pytest.mark.parametrize("path", ["/rootCA-key.pem", "/server-key.pem", "/../certs/rootCA-key.pem",
                                  "/%2e%2e/certs/rootCA-key.pem", "/ca.crt/../rootCA-key.pem", "/index.html.bak"])
def test_setup_page_never_hands_out_private_keys_or_other_files(secure_site, path):
    try:
        res = fetch(f"http://127.0.0.1:{secure_site['setup']}{path}")
        body, status = res.read(), res.status
    except urllib.error.HTTPError as err:
        body, status = err.read(), err.code
    assert status == 404
    assert b"PRIVATE KEY" not in body


def test_setup_page_cannot_be_used_to_inject_html_through_the_host_header(secure_site):
    evil = "x.com\"><script>alert(1)</script>"
    body = fetch(f"http://127.0.0.1:{secure_site['setup']}/", headers={"Host": evil}).read().decode()
    assert "<script>alert" not in body
    assert "https://localhost:" in body  # falls back to a safe name
