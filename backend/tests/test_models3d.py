"""3D models: private library, public library (with approval), admin management, limits and isolation."""

import io
import json
import struct

import pytest
from PIL import Image
from sqlalchemy import create_engine, text
from sqlmodel import Session, select

from app.config import settings
from app.migrations import ensure_location_model_columns
from app.models import HomeMember, Location, Model3D, PublicModel, User
from test_admin import set_flags

META = {"frames": 4, "cols": 2, "frame_w": 64, "frame_h": 64, "anchor_x": 32, "anchor_y": 52,
        "ppu": 100, "bw": 1, "bd": 0.5, "bh": 0.5}


def make_glb(doc=None) -> bytes:
    doc = doc or {"asset": {"version": "2.0"}, "meshes": [{"primitives": []}]}
    body = json.dumps(doc).encode()
    body += b" " * (-len(body) % 4)
    total = 12 + 8 + len(body)
    return b"glTF" + struct.pack("<II", 2, total) + struct.pack("<II", len(body), 0x4E4F534A) + body


def make_sprite(size=(128, 128)) -> bytes:
    out = io.BytesIO()
    Image.new("RGBA", size, (10, 120, 200, 255)).save(out, "PNG")
    return out.getvalue()


def add(client, name="Sofa", glb=None, sprite=None, meta=None, url="/api/models"):
    return client.post(
        url,
        data={"name": name, "meta": json.dumps(meta or META)},
        files={
            "glb": ("sofa.glb", glb if glb is not None else make_glb(), "model/gltf-binary"),
            "sprite": ("sprite.png", sprite if sprite is not None else make_sprite(), "image/png"),
        },
    )


@pytest.fixture
def admin(make_client, engine):
    client = make_client("root@example.com")
    set_flags(engine, "root@example.com", is_superadmin=True)
    return client


def a_place(client, name="Sofa"):
    home = client.get("/api/homes").json()[0]
    return client.post("/api/locations", json={"name": "Lounge", "home_id": home["id"]}).json(), home


# ---------- private library ----------


def test_add_list_get_files_rename_delete(client, media_dir):
    res = add(client)
    assert res.status_code == 201, res.text
    model = res.json()
    assert model["name"] == "Sofa" and model["share_status"] == "private" and model["used_by"] == 0
    assert model["meta"]["frames"] == 4
    assert [m["id"] for m in client.get("/api/models").json()] == [model["id"]]

    glb = client.get(model["file_url"])
    assert glb.status_code == 200 and glb.headers["content-type"] == "model/gltf-binary"
    assert glb.content[:4] == b"glTF" and glb.headers["x-content-type-options"] == "nosniff"
    sprite = client.get(model["sprite_url"])
    assert sprite.status_code == 200 and sprite.headers["content-type"] == "image/png"
    assert Image.open(io.BytesIO(sprite.content)).size == (128, 128)

    assert client.patch(f"/api/models/{model['id']}", json={"name": "  Grey sofa "}).json()["name"] == "Grey sofa"
    assert client.patch(f"/api/models/{model['id']}", json={"name": "   "}).status_code == 422

    assert client.delete(f"/api/models/{model['id']}").status_code == 204
    assert client.get("/api/models").json() == []
    assert not any((media_dir / "models").rglob("*.*"))


@pytest.mark.parametrize(
    "doc,words",
    [
        ({"asset": {"version": "2.0"}, "meshes": [{}], "extensionsUsed": ["KHR_draco_mesh_compression"]}, "Draco"),
        ({"asset": {"version": "2.0"}, "meshes": [{}], "extensionsRequired": ["EXT_meshopt_compression"]}, "Meshopt"),
        ({"asset": {"version": "2.0"}, "meshes": [{}], "buffers": [{"uri": "x.bin", "byteLength": 3}]}, "single .glb"),
        ({"asset": {"version": "2.0"}, "meshes": [{}], "images": [{"uri": "http://evil/x.png"}]}, "single .glb"),
        ({"asset": {"version": "2.0"}}, "anything to show"),
        ({"asset": {"version": "1.0"}, "meshes": [{}]}, "version 2"),
    ],
)
def test_unusable_glb_files_are_refused_in_plain_words(client, doc, words):
    res = add(client, glb=make_glb(doc))
    assert res.status_code == 422 and words in res.json()["detail"]
    assert client.get("/api/models").json() == []


def test_embedded_data_uris_are_fine(client):
    doc = {"asset": {"version": "2.0"}, "meshes": [{}], "buffers": [{"uri": "data:application/octet-stream;base64,AAAA", "byteLength": 3}]}
    assert add(client, glb=make_glb(doc)).status_code == 201


@pytest.mark.parametrize(
    "glb",
    [b"", b"not a model at all, just text", b"glTF" + b"\x00" * 40, make_glb()[:-4]],
)
def test_garbage_files_are_refused(client, glb):
    assert add(client, glb=glb).status_code in (422,)


def test_glb_length_must_match(client):
    raw = bytearray(make_glb())
    raw[8:12] = struct.pack("<I", len(raw) + 8)
    assert add(client, glb=bytes(raw)).status_code == 422


def test_bad_sprite_or_meta_is_refused(client):
    assert add(client, sprite=b"nope").status_code == 422
    assert add(client, sprite=make_sprite((64, 64))).status_code == 422  # smaller than the details say
    assert add(client, meta={**META, "frames": 1}).status_code == 422
    assert add(client, meta={**META, "extra": 1}).status_code == 422
    assert add(client, meta={**META, "anchor_x": 500}).status_code == 422
    res = client.post("/api/models", data={"name": "x", "meta": "{not json"}, files={"glb": ("a.glb", make_glb()), "sprite": ("a.png", make_sprite())})
    assert res.status_code == 422
    assert add(client, name="   ").status_code == 422
    assert add(client, name="x" * 81).status_code == 422
    assert client.get("/api/models").json() == []


def test_sprite_is_re_encoded_not_stored_as_sent(client, media_dir):
    jpeg = io.BytesIO()
    Image.new("RGB", (128, 128), "red").save(jpeg, "JPEG")
    model = add(client, sprite=jpeg.getvalue()).json()
    assert client.get(model["sprite_url"]).content[:8] == b"\x89PNG\r\n\x1a\n"


def test_limits(client, monkeypatch):
    monkeypatch.setattr(settings, "max_model_mb", 0)
    assert add(client).status_code == 413
    monkeypatch.setattr(settings, "max_model_mb", 25)

    monkeypatch.setattr(settings, "model_quota_mb", 0)
    res = add(client)
    assert res.status_code == 413 and "3D model space is full" in res.json()["detail"]
    monkeypatch.setattr(settings, "model_quota_mb", 100)

    monkeypatch.setattr(settings, "max_models_per_user", 1)
    assert add(client).status_code == 201
    res = add(client, name="Second")
    assert res.status_code == 409 and "3D models" in res.json()["detail"]


def test_upload_rate_limit(client, monkeypatch):
    from app.services import ratelimit

    monkeypatch.setattr(ratelimit.upload_user, "limit", 1)
    assert add(client).status_code == 201
    assert add(client, name="Again").status_code == 429


def test_oversized_request_is_stopped_early(client, monkeypatch):
    monkeypatch.setattr(settings, "max_model_mb", 0)
    monkeypatch.setattr(settings, "max_sprite_mb", 0)
    big = make_glb({"asset": {"version": "2.0"}, "meshes": [{}], "extras": "x" * 700_000})
    assert add(client, glb=big).status_code == 413


# ---------- isolation ----------


def test_other_accounts_cannot_touch_my_private_model(client, other_client):
    model = add(client).json()
    mid = model["id"]
    assert other_client.get("/api/models").json() == []
    for method, path in [
        ("get", f"/api/models/{mid}"),
        ("patch", f"/api/models/{mid}"),
        ("delete", f"/api/models/{mid}"),
        ("get", f"/api/models/{mid}/file"),
        ("get", f"/api/models/{mid}/sprite"),
        ("post", f"/api/models/{mid}/publish"),
        ("delete", f"/api/models/{mid}/publish"),
    ]:
        kwargs = {"json": {"name": "x"}} if method == "patch" else {}
        assert getattr(other_client, method)(path, **kwargs).status_code == 404, (method, path)
    place, _ = a_place(other_client)
    assert other_client.put(f"/api/locations/{place['id']}/model", json={"model_id": mid}).status_code == 404
    assert client.get(f"/api/models/{mid}").status_code == 200  # still mine, untouched


def test_signed_out_visitors_get_401(anon):
    for method, path in [
        ("get", "/api/models"), ("post", "/api/models"), ("get", "/api/library"), ("get", "/api/library/1/file"),
        ("get", "/api/admin/models"), ("post", "/api/admin/models"), ("get", "/api/admin/models/log"),
    ]:
        assert getattr(anon, method)(path).status_code == 401, path


def test_private_model_is_charged_to_its_owner_only(client, other_client):
    add(client)
    add(client, name="B")
    assert len(client.get("/api/models").json()) == 2
    assert other_client.get("/api/models").json() == []


# ---------- using a model on a place ----------


def test_attach_detach_and_delete_falls_back(client):
    place, _ = a_place(client)
    model = add(client).json()
    res = client.put(f"/api/locations/{place['id']}/model", json={"model_id": model["id"]})
    assert res.status_code == 200
    ref = res.json()["model"]
    assert ref["kind"] == "private" and ref["id"] == model["id"] and ref["meta"]["bd"] == 0.5
    assert client.get(f"/api/locations/{place['id']}").json()["model"]["name"] == "Sofa"
    assert [p["model"]["id"] for p in client.get("/api/locations").json() if p["model"]] == [model["id"]]
    assert client.get(f"/api/models/{model['id']}").json()["used_by"] == 1

    assert client.put(f"/api/locations/{place['id']}/model", json={"model_id": None}).json()["model"] is None
    client.put(f"/api/locations/{place['id']}/model", json={"model_id": model["id"]})
    assert client.delete(f"/api/models/{model['id']}").status_code == 204
    assert client.get(f"/api/locations/{place['id']}").json()["model"] is None


def test_attach_rules(client):
    place, _ = a_place(client)
    assert client.put(f"/api/locations/{place['id']}/model", json={"model_id": 999}).status_code == 404
    assert client.put(f"/api/locations/{place['id']}/model", json={"public_model_id": 999}).status_code == 404
    assert client.put(f"/api/locations/{place['id']}/model", json={"model_id": 1, "public_model_id": 1}).status_code == 422
    assert client.put("/api/locations/9999/model", json={}).status_code == 404


def test_people_in_a_shared_home_see_the_model_through_the_place(client, other_client, engine):
    place, home = a_place(client)
    model = add(client).json()
    client.put(f"/api/locations/{place['id']}/model", json={"model_id": model["id"]})
    assert other_client.get(model["sprite_url"]).status_code == 404  # not a member yet
    with Session(engine) as s:
        bob = s.exec(select(User).where(User.email == "bob@example.com")).one()
        s.add(HomeMember(home_id=home["id"], user_id=bob.id, email=bob.email, role="viewer"))
        s.commit()
    seen = other_client.get(f"/api/locations/{place['id']}").json()
    assert seen["model"]["id"] == model["id"]
    assert other_client.get(seen["model"]["sprite_url"]).status_code == 200
    assert other_client.get(seen["model"]["file_url"]).status_code == 200
    assert other_client.get(f"/api/models/{model['id']}").status_code == 404  # but it is not in his list
    assert other_client.get("/api/models").json() == []
    assert other_client.delete(f"/api/models/{model['id']}").status_code == 404
    # a viewer can look but not change the place's look
    assert other_client.put(f"/api/locations/{place['id']}/model", json={"model_id": None}).status_code == 403


# ---------- public library and approval ----------


def share(client, model_id):
    return client.post(f"/api/models/{model_id}/publish")


def test_share_needs_approval_then_everybody_can_use_it(client, other_client, admin):
    model = add(client).json()
    res = share(client, model["id"])
    assert res.status_code == 200 and res.json()["share_status"] == "pending"
    assert share(client, model["id"]).status_code == 409  # already waiting

    assert other_client.get("/api/library").json() == []  # hidden until approved
    pending = [m for m in admin.get("/api/admin/models").json() if m["scope"] == "pending"]
    assert [(m["name"], m["owner_email"]) for m in pending] == [("Sofa", "alice@example.com")]
    pid = pending[0]["id"]
    assert other_client.get(f"/api/library/{pid}/file").status_code == 404

    approved = admin.post(f"/api/admin/models/public/{pid}/approve")
    assert approved.status_code == 200 and approved.json()["scope"] == "public"
    assert client.get(f"/api/models/{model['id']}").json()["share_status"] == "public"
    assert share(client, model["id"]).status_code == 409

    listed = other_client.get("/api/library").json()
    assert [m["name"] for m in listed] == ["Sofa"] and "owner_email" not in listed[0]
    assert other_client.get(listed[0]["file_url"]).content[:4] == b"glTF"
    assert other_client.get(listed[0]["sprite_url"]).status_code == 200

    place, _ = a_place(other_client)
    res = other_client.put(f"/api/locations/{place['id']}/model", json={"public_model_id": pid})
    assert res.json()["model"]["kind"] == "public"
    assert other_client.get(f"/api/library").json()[0]["used_by"] == 1

    # the public copy is independent of the private original
    assert client.delete(f"/api/models/{model['id']}").status_code == 204
    assert other_client.get(f"/api/locations/{place['id']}").json()["model"]["name"] == "Sofa"
    assert other_client.get(listed[0]["file_url"]).status_code == 200

    # library models cannot be edited by ordinary users
    assert other_client.patch(f"/api/admin/models/public/{pid}", json={"name": "x"}).status_code == 403
    assert other_client.delete(f"/api/admin/models/public/{pid}").status_code == 403


def test_reject_withdraw_and_try_again(client, admin):
    model = add(client).json()
    share(client, model["id"])
    pid = next(m["id"] for m in admin.get("/api/admin/models").json() if m["scope"] == "pending")
    res = admin.post(f"/api/admin/models/public/{pid}/reject", json={"reason": "  Not furniture "})
    assert res.json()["scope"] == "rejected" and res.json()["reject_reason"] == "Not furniture"
    mine = client.get(f"/api/models/{model['id']}").json()
    assert mine["share_status"] == "rejected" and mine["reject_reason"] == "Not furniture"
    assert client.get("/api/library").json() == []

    again = share(client, model["id"]).json()  # a new request replaces the rejected one
    assert again["share_status"] == "pending"
    assert [m["scope"] for m in admin.get("/api/admin/models").json() if m["scope"] in ("pending", "rejected")] == ["pending"]

    assert client.delete(f"/api/models/{model['id']}/publish").json()["share_status"] == "private"
    assert [m for m in admin.get("/api/admin/models").json() if m["scope"] != "private"] == []


def test_pending_requests_are_capped(client, monkeypatch):
    monkeypatch.setattr(settings, "max_pending_shares_per_user", 1)
    a, b = add(client, name="A").json(), add(client, name="B").json()
    assert share(client, a["id"]).status_code == 200
    assert share(client, b["id"]).status_code == 409


def test_unpublish_and_delete_send_places_back_to_the_box_shape(client, other_client, admin):
    model = add(client).json()
    share(client, model["id"])
    pid = next(m["id"] for m in admin.get("/api/admin/models").json() if m["scope"] == "pending")
    admin.post(f"/api/admin/models/public/{pid}/approve")
    place, _ = a_place(other_client)
    other_client.put(f"/api/locations/{place['id']}/model", json={"public_model_id": pid})

    res = admin.post(f"/api/admin/models/public/{pid}/unpublish", json={})
    assert res.json()["scope"] == "rejected" and res.json()["used_by"] == 0
    assert other_client.get(f"/api/locations/{place['id']}").json()["model"] is None
    assert other_client.get("/api/library").json() == []

    admin.post(f"/api/admin/models/public/{pid}/approve")
    other_client.put(f"/api/locations/{place['id']}/model", json={"public_model_id": pid})
    assert admin.delete(f"/api/admin/models/public/{pid}").status_code == 204
    assert other_client.get(f"/api/locations/{place['id']}").json()["model"] is None
    assert client.get(f"/api/models/{model['id']}").json()["share_status"] == "private"


def test_deleting_my_model_withdraws_a_waiting_request(client, admin, media_dir):
    model = add(client).json()
    share(client, model["id"])
    assert any((media_dir / "models" / "public").glob("*.glb"))
    client.delete(f"/api/models/{model['id']}")
    assert [m for m in admin.get("/api/admin/models").json()] == []
    assert not any((media_dir / "models").rglob("*.*"))


# ---------- administrators ----------


ADMIN_MODEL_ROUTES = [
    ("get", "/api/admin/models"),
    ("get", "/api/admin/models/log"),
    ("post", "/api/admin/models"),
    ("get", "/api/admin/models/private/1/sprite"),
    ("get", "/api/admin/models/private/1/file"),
    ("delete", "/api/admin/models/private/1"),
    ("get", "/api/admin/models/public/1/sprite"),
    ("get", "/api/admin/models/public/1/file"),
    ("patch", "/api/admin/models/public/1"),
    ("post", "/api/admin/models/public/1/approve"),
    ("post", "/api/admin/models/public/1/reject"),
    ("post", "/api/admin/models/public/1/unpublish"),
    ("delete", "/api/admin/models/public/1"),
]


@pytest.mark.parametrize("method,path", ADMIN_MODEL_ROUTES)
def test_only_administrators_manage_models(client, method, path):
    kwargs = {"json": {}} if method in ("patch", "post") else {}
    assert getattr(client, method)(path, **kwargs).status_code == 403


def test_admin_sees_every_private_model_and_can_delete_it(client, other_client, admin, media_dir):
    mine = add(client, name="Alice sofa").json()
    theirs = add(other_client, name="Bob lamp").json()
    place, _ = a_place(client)
    client.put(f"/api/locations/{place['id']}/model", json={"model_id": mine["id"]})

    rows = [m for m in admin.get("/api/admin/models").json() if m["scope"] == "private"]
    assert {(m["name"], m["owner_email"]) for m in rows} == {("Alice sofa", "alice@example.com"), ("Bob lamp", "bob@example.com")}
    row = next(m for m in rows if m["name"] == "Alice sofa")
    assert row["used_by"] == 1
    assert admin.get(row["file_url"]).content[:4] == b"glTF"
    assert admin.get(row["sprite_url"]).status_code == 200

    assert admin.delete(f"/api/admin/models/private/{row['id']}").status_code == 204
    assert client.get("/api/models").json() == []
    assert client.get(f"/api/locations/{place['id']}").json()["model"] is None
    assert [m["name"] for m in other_client.get("/api/models").json()] == ["Bob lamp"]
    log = admin.get("/api/admin/models/log").json()
    assert log[0]["action"] == "delete" and log[0]["target_name"] == "Alice sofa" and log[0]["owner_email"] == "alice@example.com"
    assert theirs["id"]  # untouched


def test_admin_exception_is_only_for_models(client, admin):
    """Administrators can read private 3D models, but still never places, items or photos."""
    place, _ = a_place(client)
    item = client.post("/api/items", json={"name": "Passport", "location_id": place["id"]}).json()
    for path in (f"/api/locations/{place['id']}", f"/api/items/{item['id']}"):
        assert admin.get(path).status_code == 404
    assert admin.get("/api/items").json() == [] and admin.get("/api/locations").json() == []


def test_admin_uploads_directly_to_the_library_and_edits_it(other_client, admin, engine):
    res = add(admin, name="  Floor lamp ", url="/api/admin/models")
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["scope"] == "public" and body["name"] == "Floor lamp" and body["owner_email"] is None
    assert [m["name"] for m in other_client.get("/api/library").json()] == ["Floor lamp"]

    edited = admin.patch(f"/api/admin/models/public/{body['id']}", json={"name": "Lamp", "category": " Lights "}).json()
    assert edited["name"] == "Lamp" and edited["category"] == "Lights"
    assert other_client.get("/api/library").json()[0]["category"] == "Lights"
    assert admin.patch(f"/api/admin/models/public/{body['id']}", json={"name": "  "}).status_code == 422
    assert admin.patch("/api/admin/models/public/999", json={"name": "x"}).status_code == 404
    assert add(admin, glb=b"bad", url="/api/admin/models").status_code == 422
    log = admin.get("/api/admin/models/log").json()
    assert [e["action"] for e in log][:2] == ["edit", "upload"]
    assert admin.get("/api/admin/models/private/999/file").status_code == 404


def test_disabled_admin_loses_access(admin, engine):
    set_flags(engine, "root@example.com", disabled=True)
    assert admin.get("/api/admin/models").status_code == 401


# ---------- accounts and migrations ----------


def test_deleting_an_account_removes_its_models_but_keeps_library_copies(client, other_client, admin, media_dir):
    from conftest import PASSWORD

    model = add(client).json()
    share(client, model["id"])
    pid = next(m["id"] for m in admin.get("/api/admin/models").json() if m["scope"] == "pending")
    admin.post(f"/api/admin/models/public/{pid}/approve")
    add(other_client, name="Bob")
    place, _ = a_place(client)
    client.put(f"/api/locations/{place['id']}/model", json={"model_id": model["id"]})

    assert client.request("DELETE", "/api/auth/account", json={"password": PASSWORD}).status_code == 204
    assert not (media_dir / "models" / "u1").exists()
    library = other_client.get("/api/library").json()
    assert [m["name"] for m in library] == ["Sofa"]  # the approved copy stays
    assert other_client.get(library[0]["file_url"]).status_code == 200
    assert [m["name"] for m in other_client.get("/api/models").json()] == ["Bob"]
    shared = [m for m in admin.get("/api/admin/models").json() if m["scope"] == "public"]
    assert shared[0]["owner_email"] is None  # nobody to name any more


def test_old_databases_get_the_new_place_columns():
    eng = create_engine("sqlite://", poolclass=__import__("sqlalchemy").pool.StaticPool)
    with eng.begin() as c:
        c.execute(text("CREATE TABLE location (id INTEGER PRIMARY KEY, name TEXT)"))
    ensure_location_model_columns(eng)
    ensure_location_model_columns(eng)  # safe to run twice
    with eng.connect() as c:
        cols = {r[1] for r in c.execute(text("PRAGMA table_info(location)")).all()}
    assert {"model_id", "public_model_id"} <= cols


def test_model_rows_are_stamped_with_their_owner(client, engine):
    add(client)
    with Session(engine) as s:
        owners = {m.owner_id for m in s.exec(select(Model3D)).all()}
        alice = s.exec(select(User).where(User.email == "alice@example.com")).one()
        assert owners == {alice.id}
        assert s.exec(select(PublicModel)).all() == []
        assert isinstance(s.exec(select(Location)).all(), list)
