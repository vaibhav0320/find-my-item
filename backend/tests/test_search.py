import pytest


def loc(client, name, parent_id=None, **extra):
    return client.post("/api/locations", json={"name": name, "parent_id": parent_id, **extra}).json()


def item(client, name, where, **extra):
    return client.post("/api/items", json={"name": name, "location_id": where, **extra}).json()


def find(client, q):
    res = client.get("/api/search", params={"q": q})
    assert res.status_code == 200, res.text
    return res.json()


def names(rows):
    return [r["name"] for r in rows]


@pytest.fixture
def home(client):
    kit = loc(client, "Kitchen")
    bed = loc(client, "Bedroom")
    pantry = loc(client, "Pantry cabinet", kit["id"], type="Cabinet", hint="Left of the fridge")
    loft1 = loc(client, "Loft cabinet 1", bed["id"], type="Cabinet", position="Loft", hint="Use the step-stool")
    loft2 = loc(client, "Loft cabinet 2", bed["id"], type="Cabinet", position="Loft")
    shelf = loc(client, "Top shelf", loft2["id"], type="Shelf")
    item(client, "Winter blanket", loft1["id"], tags=["bedding", "winter"])
    item(client, "Blanket chest key", pantry["id"], description="opens the trunk")
    item(client, "Basmati rice", pantry["id"], quantity=2)
    item(client, "Diwali lights", shelf["id"], description="red box with the blanket-wrapped bulbs")
    return dict(kit=kit, bed=bed, pantry=pantry, loft1=loft1, loft2=loft2, shelf=shelf)


def test_empty_or_blank_query_returns_nothing(client, home):
    for q in ("", "   "):
        body = find(client, q)
        assert body["items"] == [] and body["places"] == [] and body["item_total"] == 0


def test_item_name_search_is_partial_and_case_insensitive(client, home):
    assert names(find(client, "BASMA")["items"]) == ["Basmati rice"]


def test_name_matches_rank_before_notes_matches(client, home):
    # "blanket" is in two names (one starts with it) and in one description.
    assert names(find(client, "blanket")["items"]) == [
        "Blanket chest key",  # name starts with the word
        "Winter blanket",  # name contains the word
        "Diwali lights",  # only in the notes
    ]


def test_tags_and_notes_are_searched(client, home):
    assert names(find(client, "bedding")["items"]) == ["Winter blanket"]
    assert names(find(client, "trunk")["items"]) == ["Blanket chest key"]


def test_every_word_must_match(client, home):
    assert names(find(client, "winter blanket")["items"]) == ["Winter blanket"]
    assert find(client, "winter rice")["items"] == []


def test_place_names_count_so_you_can_search_by_where(client, home):
    # "blanket" + "loft": blankets stored in a loft. The blanket-named key in the kitchen pantry is out.
    # (Diwali lights qualify too: its notes mention a blanket and it sits on a shelf inside a loft cabinet.)
    assert sorted(names(find(client, "blanket loft")["items"])) == ["Diwali lights", "Winter blanket"]
    assert "Blanket chest key" not in names(find(client, "blanket loft")["items"])
    # a word that is only a place name finds everything stored in (or below) it
    assert sorted(names(find(client, "loft")["items"])) == ["Diwali lights", "Winter blanket"]


def test_places_found_by_name_type_hint_and_code(client, home):
    assert names(find(client, "pantry")["places"]) == ["Pantry cabinet"]
    assert names(find(client, "step-stool")["places"]) == ["Loft cabinet 1"]
    assert names(find(client, "shelf")["places"]) == ["Top shelf"]


def test_exact_code_ranks_first_and_is_case_insensitive(client, home):
    body = find(client, "bed-l1")
    assert body["places"][0]["code"] == "BED-L1"
    # the shelf inside BED-L2 is not under BED-L1, so it must not appear
    assert "Top shelf" not in names(body["places"])


def test_places_inside_a_matching_place_follow_the_direct_matches(client, home):
    body = find(client, "loft cabinet 2")
    assert body["places"][0]["name"] == "Loft cabinet 2"
    assert names(body["places"])[1:] == ["Top shelf"]


def test_results_carry_thumbnails_paths_and_totals(client, home):
    body = find(client, "rice")
    row = body["items"][0]
    assert [p["name"] for p in row["location_path"]] == ["Kitchen", "Pantry cabinet"]
    assert "thumb_url" in row and body["item_total"] == 1 and body["place_total"] == 0


def test_result_caps_keep_the_true_total(client, home, monkeypatch):
    from app.routers import search as search_module

    monkeypatch.setattr(search_module, "MAX_ITEMS", 2)
    body = find(client, "blanket")
    assert len(body["items"]) == 2 and body["item_total"] == 3


def test_nothing_found(client, home):
    body = find(client, "zebra")
    assert body["items"] == [] and body["places"] == []


def test_items_can_be_fetched_by_id_list(client, home):
    all_items = client.get("/api/items").json()
    wanted = [all_items[0]["id"], all_items[2]["id"]]
    res = client.get("/api/items", params={"ids": ",".join(map(str, wanted))}).json()
    assert sorted(i["id"] for i in res) == sorted(wanted)
    assert client.get("/api/items", params={"ids": "1,x"}).status_code == 422
    assert client.get("/api/items", params={"ids": "9999"}).json() == []


def test_adhoc_items_without_place_are_searchable(client, home):
    res = client.post(
        "/api/items",
        json={
            "name": "Travel passport",
            "description": "Navy holder on hallway counter",
            "tags": ["documents", "travel"],
            "location_id": None,
        },
    )
    assert res.status_code == 201

    by_name = find(client, "passport")["items"]
    assert [i["name"] for i in by_name] == ["Travel passport"]
    assert by_name[0]["location_id"] is None and by_name[0]["location_path"] == []

    assert names(find(client, "navy holder")["items"]) == ["Travel passport"]
    assert names(find(client, "documents")["items"]) == ["Travel passport"]
    assert names(find(client, "adhoc")["items"]) == ["Travel passport"]
    assert names(find(client, "passport loft")["items"]) == []
