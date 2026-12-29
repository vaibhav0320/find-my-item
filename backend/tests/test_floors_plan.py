from tests.test_locations import make


def slot(room, floor_id=None, x=0, y=0, w=8, h=6, **extra):
    return {"id": room["id"], "floor_id": floor_id, "x": x, "y": y, "w": w, "h": h, **extra}


def put(client, *slots):
    return client.put("/api/locations/map-layout", json={"positions": list(slots)})


def test_floors_default_create_rename_delete(client):
    floors = client.get("/api/floors").json()
    assert [(f["name"], f["level"]) for f in floors] == [("Ground floor", 0)]

    first = client.post("/api/floors", json={"name": "  First floor ", "level": 1})
    assert first.status_code == 201 and first.json()["name"] == "First floor"
    assert client.post("/api/floors", json={"name": "   "}).status_code == 422

    renamed = client.patch(f"/api/floors/{first.json()['id']}", json={"name": "Upstairs"})
    assert renamed.json()["name"] == "Upstairs"
    assert client.patch(f"/api/floors/{first.json()['id']}", json={"name": None}).status_code == 422

    stairs = client.patch(f"/api/floors/{first.json()['id']}", json={"stairs_x": 2, "stairs_y": 3})
    assert (stairs.json()["stairs_x"], stairs.json()["stairs_y"]) == (2, 3)
    cleared = client.patch(f"/api/floors/{first.json()['id']}", json={"stairs_x": None, "stairs_y": None})
    assert cleared.json()["stairs_x"] is None

    assert [f["name"] for f in client.get("/api/floors").json()] == ["Ground floor", "Upstairs"]
    assert client.delete(f"/api/floors/{first.json()['id']}").status_code == 204
    only = client.get("/api/floors").json()[0]
    assert client.delete(f"/api/floors/{only['id']}").status_code == 409  # the last floor stays
    assert client.delete("/api/floors/999").status_code == 404


def test_cannot_delete_floor_with_rooms(client):
    ground = client.get("/api/floors").json()[0]
    upper = client.post("/api/floors", json={"name": "First floor", "level": 1}).json()
    study = make(client, "Study")
    assert put(client, slot(study, upper["id"])).status_code == 200
    assert client.delete(f"/api/floors/{upper['id']}").status_code == 409
    # a room that never named a floor belongs to the default floor
    make(client, "Hall")
    assert client.delete(f"/api/floors/{ground['id']}").status_code == 409


def test_clear_unplaced_rooms_and_re_place_custom_sizes(client):
    ground = client.get("/api/floors").json()[0]
    upper = client.post("/api/floors", json={"name": "First floor", "level": 1}).json()
    bed = make(client, "Bedroom")
    kit = make(client, "Kitchen")
    balcony = make(client, "Balcony")

    # Clear all rooms off the map (items/rooms stay safe)
    cleared = put(
        client,
        {"id": bed["id"], "unplaced": True},
        {"id": kit["id"], "unplaced": True},
        {"id": balcony["id"], "unplaced": True},
    )
    assert cleared.status_code == 200
    assert all(r["plan_unplaced"] is True and r["plan_x"] is None for r in cleared.json())

    # Since all rooms are unplaced, upper floor and even ground floor (if another floor exists) have 0 placed rooms
    assert client.delete(f"/api/floors/{upper['id']}").status_code == 204

    # Place rooms one by one with custom Width x Length (including narrow 2x6 balcony and large 20x14 bedroom)
    placed = put(
        client,
        slot(bed, ground["id"], 0, 0, w=20, h=14),
        slot(balcony, ground["id"], 20, 0, w=2, h=6),
        {"id": kit["id"], "unplaced": True},
    )
    assert placed.status_code == 200, placed.text
    by_id = {r["id"]: r for r in placed.json()}
    assert (by_id[bed["id"]]["plan_w"], by_id[bed["id"]]["plan_h"], by_id[bed["id"]]["plan_unplaced"]) == (20, 14, False)
    assert (by_id[balcony["id"]]["plan_w"], by_id[balcony["id"]]["plan_h"]) == (2, 6)
    assert by_id[kit["id"]]["plan_unplaced"] is True

    # Reset brings all rooms back to automatic placement
    reset = put(client, {"id": bed["id"]}, {"id": balcony["id"]}, {"id": kit["id"]})
    assert reset.status_code == 200
    assert all(r["plan_unplaced"] is False and r["plan_x"] is None for r in reset.json())


def test_plan_save_move_between_floors_and_reset(client):
    ground = client.get("/api/floors").json()[0]
    upper = client.post("/api/floors", json={"name": "First floor", "level": 1}).json()
    bed = make(client, "Bedroom")
    kit = make(client, "Kitchen")
    assert bed["plan_x"] is None and bed["floor_id"] is None

    res = put(client, slot(kit, ground["id"], 0, 0), slot(bed, ground["id"], 8, 0, door_side="E", door_offset=1))
    assert res.status_code == 200, res.text
    by_id = {r["id"]: r for r in res.json()}
    b = by_id[bed["id"]]
    assert (b["plan_x"], b["plan_y"], b["plan_w"], b["plan_h"]) == (8, 0, 8, 6)
    assert (b["door_side"], b["door_offset"]) == ("E", 1)
    assert b["doors"] == [{"side": "E", "offset": 1}]
    assert by_id[kit["id"]]["door_side"] == "S"  # default 3-unit door, centred on 8-unit wall
    assert by_id[kit["id"]]["door_offset"] == 2
    assert by_id[kit["id"]]["doors"] == [{"side": "S", "offset": 2}]

    # same rectangle on another floor is fine
    moved = put(client, slot(kit, ground["id"], 0, 0), slot(bed, upper["id"], 0, 0))
    assert moved.status_code == 200
    assert {r["id"]: r["floor_id"] for r in moved.json()}[bed["id"]] == upper["id"]

    reset = put(client, {"id": bed["id"]}, {"id": kit["id"]})
    assert reset.status_code == 200
    assert all(r["plan_x"] is None and r["door_side"] is None and r["doors"] == [] for r in reset.json())


def test_multiple_doors_and_directional_stairs(client):
    ground = client.get("/api/floors").json()[0]
    first = client.post("/api/floors", json={"name": "First floor", "level": 1}).json()
    second = client.post("/api/floors", json={"name": "Second floor", "level": 2}).json()
    hall = make(client, "Hall")

    # Room with 3 doors across two walls
    doors_in = [
        {"side": "S", "offset": 1},
        {"side": "S", "offset": 5},
        {"side": "E", "offset": 2},
    ]
    res = put(client, slot(hall, ground["id"], 0, 0, w=10, h=8, doors=doors_in))
    assert res.status_code == 200, res.text
    saved = res.json()[0]
    assert saved["doors"] == doors_in
    assert (saved["door_side"], saved["door_offset"]) == ("S", 1)

    # Overlapping 3-unit doors on the same wall are rejected
    bad_overlap = put(
        client,
        slot(hall, ground["id"], 0, 0, w=10, h=8, doors=[{"side": "S", "offset": 1}, {"side": "S", "offset": 3}]),
    )
    assert bad_overlap.status_code == 422 and "overlap" in bad_overlap.json()["detail"]

    # Empty doors list is rejected
    assert put(client, slot(hall, ground["id"], 0, 0, w=10, h=8, doors=[])).status_code == 422

    # Middle floor (First floor) can hold both downward stairs from Ground and upward stairs to Second floor
    patched = client.patch(
        f"/api/floors/{first['id']}",
        json={
            "stairs": [
                {"x": 2, "y": 3, "direction": "down"},
                {"x": 10, "y": 3, "direction": "up"},
            ]
        },
    )
    assert patched.status_code == 200, patched.text
    f_out = patched.json()
    assert f_out["stairs"] == [
        {"x": 2, "y": 3, "direction": "down"},
        {"x": 10, "y": 3, "direction": "up"},
    ]
    assert (f_out["stairs_x"], f_out["stairs_y"]) == (2, 3)

    # Overlapping staircases on the same floor are rejected
    stair_overlap = client.patch(
        f"/api/floors/{second['id']}",
        json={"stairs": [{"x": 4, "y": 4, "direction": "down"}, {"x": 5, "y": 5, "direction": "up"}]},
    )
    assert stair_overlap.status_code == 422 and "overlap" in stair_overlap.json()["detail"]

    # Clearing stairs with empty list resets both stairs and legacy stairs_x/y
    cleared = client.patch(f"/api/floors/{first['id']}", json={"stairs": []})
    assert cleared.status_code == 200
    assert cleared.json()["stairs"] == [] and cleared.json()["stairs_x"] is None


def test_plan_validation(client):
    ground = client.get("/api/floors").json()[0]
    bed = make(client, "Bedroom")
    kit = make(client, "Kitchen")
    wardrobe = make(client, "Wardrobe", bed["id"])

    overlap = put(client, slot(bed, ground["id"], 0, 0), slot(kit, ground["id"], 4, 2))
    assert overlap.status_code == 422 and "overlap" in overlap.json()["detail"]
    # sharing a wall is fine
    assert put(client, slot(bed, ground["id"], 0, 0), slot(kit, ground["id"], 8, 0)).status_code == 200
    # the default floor counts for rooms that name no floor
    assert put(client, slot(bed, None, 0, 0), slot(kit, ground["id"], 2, 2)).status_code == 422

    assert put(client, slot(wardrobe)).status_code == 422  # not a room
    assert put(client, {"id": bed["id"], "x": 1, "y": 1}).status_code == 422  # half a rectangle
    assert put(client, slot(bed, None, 35, 0)).status_code == 422  # off the 40x28 plan
    assert put(client, slot(bed, None, 0, 0, w=1)).status_code == 422  # too small (< 2)
    assert put(client, slot(bed, 999)).status_code == 422  # unknown floor
    assert put(client, slot(bed, None, 0, 0, door_side="S", door_offset=7)).status_code == 422
    assert put(client, slot(bed, None, 0, 0, door_side="X")).status_code == 422
    assert put(client, {"id": 999}).status_code == 404

    # a failed save changes nothing: the last good layout (bedroom 0,0 / kitchen 8,0) is still there
    rooms = {r["id"]: r for r in client.get("/api/locations", params={"parent_id": "null"}).json()}
    assert (rooms[bed["id"]]["plan_x"], rooms[kit["id"]]["plan_x"]) == (0, 8)



def test_room_interior_furniture_and_door_widths(client):
    ground = client.get("/api/floors").json()[0]
    living = make(client, "Living Room")
    sofa = client.post(
        "/api/locations",
        json={"name": "Corner Sofa", "parent_id": living["id"], "type": "Sofa", "position": "Floor"},
    ).json()
    table = client.post(
        "/api/locations",
        json={"name": "Coffee Table", "parent_id": living["id"], "type": "Table", "position": "Floor"},
    ).json()
    loft = client.post(
        "/api/locations",
        json={"name": "Upper Loft", "parent_id": living["id"], "type": "Cabinet", "position": "Loft"},
    ).json()
    nested_box = client.post(
        "/api/locations",
        json={"name": "Remote Box", "parent_id": table["id"], "type": "Box"},
    ).json()

    # Save custom door widths + room-relative furniture layout (Loft above Sofa does not conflict)
    res = client.put(
        "/api/locations/map-layout",
        json={
            "positions": [
                slot(
                    living,
                    ground["id"],
                    2,
                    2,
                    w=10,
                    h=8,
                    doors=[
                        {"side": "S", "offset": 2, "width": 4},
                        {"side": "E", "offset": 1, "width": 2},
                    ],
                )
            ],
            "containers": [
                {"id": sofa["id"], "x": 1, "y": 1, "w": 4, "h": 2, "rot": 90},
                {"id": table["id"], "x": 5, "y": 3, "w": 2, "h": 2, "rot": 0},
                {"id": loft["id"], "x": 1, "y": 1, "w": 3, "h": 1, "rot": 0},
            ],
        },
    )
    assert res.status_code == 200, res.text
    room_out = res.json()[0]
    assert room_out["doors"] == [
        {"side": "S", "offset": 2, "width": 4},
        {"side": "E", "offset": 1, "width": 2},
    ]

    all_locs = {l["id"]: l for l in client.get("/api/locations").json()}
    assert (all_locs[sofa["id"]]["plan_x"], all_locs[sofa["id"]]["plan_w"], all_locs[sofa["id"]]["plan_rot"]) == (1, 4, 90)
    assert (all_locs[loft["id"]]["plan_x"], all_locs[loft["id"]]["plan_y"]) == (1, 1)

    # Overlapping two Floor items inside the same room is rejected
    bad_overlap = client.put(
        "/api/locations/map-layout",
        json={
            "positions": [slot(living, ground["id"], 2, 2, w=10, h=8)],
            "containers": [
                {"id": sofa["id"], "x": 1, "y": 1, "w": 4, "h": 2, "rot": 0},
                {"id": table["id"], "x": 3, "y": 1, "w": 2, "h": 2, "rot": 0},
            ],
        },
    )
    assert bad_overlap.status_code == 422 and "overlap" in bad_overlap.json()["detail"]

    # Item extending outside its room's walls is rejected
    out_of_bounds = client.put(
        "/api/locations/map-layout",
        json={
            "positions": [slot(living, ground["id"], 2, 2, w=10, h=8)],
            "containers": [{"id": table["id"], "x": 9, "y": 3, "w": 2, "h": 2, "rot": 0}],
        },
    )
    assert out_of_bounds.status_code == 422

    # Nested container (grandchild of room) cannot be placed directly on the room grid
    bad_nested = client.put(
        "/api/locations/map-layout",
        json={"containers": [{"id": nested_box["id"], "x": 0, "y": 0, "w": 1, "h": 1}]},
    )
    assert bad_nested.status_code == 422

    # Rotated 4x3 stairs (90° / 270°) are saved, serialized, and bounds-checked cleanly
    rot_stairs = client.patch(
        f"/api/floors/{ground['id']}",
        json={
            "stairs": [
                {"x": 2, "y": 25, "direction": "up", "rot": 90},
                {"x": 10, "y": 4, "direction": "down", "rot": 180},
            ]
        },
    )
    assert rot_stairs.status_code == 200, rot_stairs.text
    assert rot_stairs.json()["stairs"] == [
        {"x": 2, "y": 25, "direction": "up", "rot": 90},
        {"x": 10, "y": 4, "direction": "down", "rot": 180},
    ]
    # A 4x3 rotated stair at x=37 (37 + 4 = 41 > 40) is rejected
    assert (
        client.patch(
            f"/api/floors/{ground['id']}",
            json={"stairs": [{"x": 37, "y": 4, "direction": "up", "rot": 90}]},
        ).status_code
        == 422
    )


def test_turn_on_map_rotates_room_furniture(client):
    ground = client.get("/api/floors").json()[0]
    living = make(client, "Living")
    assert put(client, slot(living, ground["id"], 2, 2, w=10, h=8)).status_code == 200
    sofa = client.post(
        "/api/locations",
        json={"name": "Sofa", "parent_id": living["id"], "type": "Sofa", "position": "Floor"},
    ).json()
    assert client.post(f"/api/locations/{living['id']}/turn-on-map", json={"direction": "right"}).status_code == 422
    turned = client.post(f"/api/locations/{sofa['id']}/turn-on-map", json={"direction": "right"})
    assert turned.status_code == 200 and turned.json()["plan_rot"] == 90
    assert client.post(f"/api/locations/{sofa['id']}/turn-on-map", json={"direction": "left"}).json()["plan_rot"] == 0
    res = client.put(
        "/api/locations/map-layout",
        json={
            "positions": [slot(living, ground["id"], 2, 2, w=10, h=8)],
            "containers": [{"id": sofa["id"], "x": 1, "y": 1, "w": 4, "h": 2, "rot": 0}],
        },
    )
    assert res.status_code == 200
    assert client.post(f"/api/locations/{sofa['id']}/turn-on-map", json={"direction": "right"}).status_code == 200
    by_id = {l["id"]: l for l in client.get("/api/locations").json()}
    assert by_id[sofa["id"]]["plan_rot"] == 90 and (by_id[sofa["id"]]["plan_w"], by_id[sofa["id"]]["plan_h"]) == (2, 4)


def test_turn_on_map_rotates_room_furniture(client):
    ground = client.get("/api/floors").json()[0]
    living = make(client, "Living")
    assert put(client, slot(living, ground["id"], 2, 2, w=10, h=8)).status_code == 200
    sofa = client.post(
        "/api/locations",
        json={"name": "Sofa", "parent_id": living["id"], "type": "Sofa", "position": "Floor"},
    ).json()
    assert client.post(f"/api/locations/{living['id']}/turn-on-map", json={"direction": "right"}).status_code == 422
    turned = client.post(f"/api/locations/{sofa['id']}/turn-on-map", json={"direction": "right"})
    assert turned.status_code == 200 and turned.json()["plan_rot"] == 90
    assert client.post(f"/api/locations/{sofa['id']}/turn-on-map", json={"direction": "left"}).json()["plan_rot"] == 0
    res = client.put(
        "/api/locations/map-layout",
        json={
            "positions": [slot(living, ground["id"], 2, 2, w=10, h=8)],
            "containers": [{"id": sofa["id"], "x": 1, "y": 1, "w": 4, "h": 2, "rot": 0}],
        },
    )
    assert res.status_code == 200
    assert client.post(f"/api/locations/{sofa['id']}/turn-on-map", json={"direction": "right"}).status_code == 200
    by_id = {l["id"]: l for l in client.get("/api/locations").json()}
    assert by_id[sofa["id"]]["plan_rot"] == 90 and (by_id[sofa["id"]]["plan_w"], by_id[sofa["id"]]["plan_h"]) == (2, 4)


def test_furniture_height_is_saved_kept_and_limited(client):
    ground = client.get("/api/floors").json()[0]
    living = make(client, "Living")
    room = slot(living, ground["id"], 2, 2, w=10, h=8)
    assert put(client, room).status_code == 200
    bed = client.post(
        "/api/locations",
        json={"name": "Bed", "parent_id": living["id"], "type": "Bed", "position": "Floor"},
    ).json()
    assert bed["plan_height"] == 100

    def save(**extra):
        entry = {"id": bed["id"], "x": 1, "y": 1, "w": 4, "h": 3, **extra}
        return client.put("/api/locations/map-layout", json={"positions": [room], "containers": [entry]})

    def height():
        return client.get(f"/api/locations/{bed['id']}").json()["plan_height"]

    assert save(height=150).status_code == 200 and height() == 150
    assert save().status_code == 200 and height() == 150  # not sent: unchanged
    assert save(height=40).status_code == 422
    assert save(height=210).status_code == 422
    assert height() == 150
    assert save(height=100).status_code == 200 and height() == 100
