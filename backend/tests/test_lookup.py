def make(client, name, parent_id=None, **extra):
    return client.post(
        "/api/locations", json={"name": name, "parent_id": parent_id, **extra}
    ).json()


def test_find_by_token_returns_the_place_with_breadcrumb(client):
    bed = make(client, "Bedroom")
    loft = make(client, "Loft", bed["id"], position="Loft")
    token = loft["scan_url"].rsplit("/", 1)[1]
    res = client.get(f"/api/locations/by-token/{token}")
    assert res.status_code == 200
    body = res.json()
    assert body["id"] == loft["id"]
    assert [p["code"] for p in body["path"]] == ["BED", "BED-L1"]


def test_unknown_token_is_404(client):
    assert client.get("/api/locations/by-token/nope").status_code == 404


def test_find_by_code_ignores_case_and_spaces(client):
    bed = make(client, "Bedroom")
    loft = make(client, "Loft", bed["id"], position="Loft")
    shelf = make(client, "Shelf", loft["id"])
    assert client.get("/api/locations/by-code/bed-l1").json()["id"] == loft["id"]
    assert client.get("/api/locations/by-code/%20BED-L1.1%20").json()["id"] == shelf["id"]


def test_unknown_code_is_404_with_plain_message(client):
    res = client.get("/api/locations/by-code/ZZZ-9")
    assert res.status_code == 404
    assert "ZZZ-9" in res.json()["detail"]


def test_lookup_words_do_not_clash_with_other_routes(client):
    make(client, "Bedroom")
    assert client.get("/api/locations/by-code/items").status_code == 404
    assert client.get("/api/locations/next-code", params={"parent_id": 1}).status_code == 200
