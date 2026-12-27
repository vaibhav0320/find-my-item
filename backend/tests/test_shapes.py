"""Cut-out rooms, rooms inside rooms and partition walls on the floor plan."""

from sqlmodel import create_engine

from app.migrations import ensure_location_shape_columns
from app.services.shapes import compatible, cuts_error, door_fits, room_cells, visible_cells
from tests.test_locations import make


def slot(room, floor_id, x=0, y=0, w=10, h=8, **extra):
    return {"id": room["id"], "floor_id": floor_id, "x": x, "y": y, "w": w, "h": h, **extra}


def save(client, *slots, containers=()):
    return client.put("/api/locations/map-layout", json={"positions": list(slots), "containers": list(containers)})


def ground_of(client):
    return client.get("/api/floors").json()[0]["id"]


def room_out(response, room):
    return next(r for r in response.json() if r["id"] == room["id"])


def furniture(client, room, name, kind="Table"):
    body = {"name": name, "parent_id": room["id"], "type": kind, "position": "Floor"}
    return client.post("/api/locations", json=body).json()


TOP_RIGHT = {"x": 6, "y": 0, "w": 4, "h": 3}


# ---------- pure geometry ----------


def test_geometry_rules():
    assert cuts_error(10, 8, [TOP_RIGHT]) is None
    assert "split" in cuts_error(10, 8, [{"x": 4, "y": 0, "w": 2, "h": 8}])
    assert "whole room" in cuts_error(4, 4, [{"x": 0, "y": 0, "w": 4, "h": 4}])
    assert "fit" in cuts_error(4, 4, [{"x": 3, "y": 0, "w": 2, "h": 1}])

    l_shape = room_cells(10, 8, [TOP_RIGHT])
    assert door_fits(l_shape, 10, 8, "N", 0, 1, 3)
    assert not door_fits(l_shape, 10, 8, "N", 0, 5, 3)  # part of that stretch was cut away
    assert door_fits(l_shape, 10, 8, "N", 3, 6, 3)  # the new wall 3 squares down
    assert door_fits(l_shape, 10, 8, "E", 4, 0, 3)  # the new wall 4 squares in from the right
    assert not door_fits(l_shape, 10, 8, "N", 3, 1, 3)  # open floor, not a wall

    hall, bath = room_cells(10, 8, []), room_cells(3, 3, [], 1, 1)
    assert compatible(hall, bath) and compatible(bath, hall)
    assert not compatible(hall, room_cells(3, 3, [], 8, 1))
    assert not compatible(hall, hall)
    assert len(visible_cells({1: hall, 2: bath})[1]) == 80 - 9


def test_migration_adds_shape_columns():
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE location (id INTEGER PRIMARY KEY, name VARCHAR)")
    ensure_location_shape_columns(engine)
    ensure_location_shape_columns(engine)  # running again changes nothing
    with engine.begin() as conn:
        columns = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(location)")}
    assert {"cuts_json", "walls_json"} <= columns


# ---------- cut-out rooms ----------


def test_cut_room_saves_keeps_and_clears_its_shape(client):
    ground = ground_of(client)
    hall = make(client, "Hall")
    doors = [{"side": "N", "offset": 6, "inset": 3}]
    res = save(client, slot(hall, ground, cuts=[TOP_RIGHT], doors=doors))
    assert res.status_code == 200, res.text
    assert room_out(res, hall)["cuts"] == [TOP_RIGHT]
    assert room_out(res, hall)["doors"] == doors

    kept = save(client, slot(hall, ground, x=2, doors=doors))  # cuts left out = keep them
    assert room_out(kept, hall)["cuts"] == [TOP_RIGHT]

    square = save(client, slot(hall, ground, cuts=[]))
    assert room_out(square, hall)["cuts"] == []

    save(client, slot(hall, ground, cuts=[TOP_RIGHT]))
    reset = save(client, {"id": hall["id"]})
    assert room_out(reset, hall)["cuts"] == [] and room_out(reset, hall)["walls"] == []


def test_cut_room_validation(client):
    ground = ground_of(client)
    hall = make(client, "Hall")
    split = save(client, slot(hall, ground, cuts=[{"x": 4, "y": 0, "w": 2, "h": 8}]))
    assert split.status_code == 422 and "one piece" in split.json()["detail"]
    door_in_the_notch = save(client, slot(hall, ground, cuts=[TOP_RIGHT], doors=[{"side": "N", "offset": 6}]))
    assert door_in_the_notch.status_code == 422 and "door" in door_in_the_notch.json()["detail"]
    # without a door in the request the room gets one on a real wall
    bottom_cut = save(client, slot(hall, ground, cuts=[{"x": 0, "y": 6, "w": 10, "h": 2}]))
    assert bottom_cut.status_code == 200, bottom_cut.text


def test_l_shaped_rooms_can_tuck_into_each_other(client):
    ground = ground_of(client)
    hall, store = make(client, "Hall"), make(client, "Store")
    in_the_notch = slot(store, ground, x=6, y=0, w=4, h=3)
    assert save(client, slot(hall, ground), in_the_notch).status_code == 200  # fully inside: a room in a room
    assert save(client, slot(hall, ground, cuts=[TOP_RIGHT]), in_the_notch).status_code == 200  # beside the L
    across = save(client, slot(hall, ground, cuts=[TOP_RIGHT]), slot(store, ground, x=5, y=0, w=4, h=3))
    assert across.status_code == 422 and "overlap" in across.json()["detail"]


# ---------- rooms inside rooms ----------


def test_room_inside_a_room(client):
    ground = ground_of(client)
    bed, bath = make(client, "Bedroom"), make(client, "Bathroom")
    res = save(client, slot(bed, ground), slot(bath, ground, x=6, y=5, w=4, h=3))
    assert res.status_code == 200, res.text

    partly = save(client, slot(bed, ground), slot(bath, ground, x=8, y=5, w=4, h=3))
    assert partly.status_code == 422
    same_size = save(client, slot(bed, ground), slot(bath, ground))
    assert same_size.status_code == 422


def test_room_cannot_be_covered_completely(client):
    ground = ground_of(client)
    hall, left, right = make(client, "Hall"), make(client, "Left"), make(client, "Right")
    res = save(client, slot(hall, ground), slot(left, ground, w=5), slot(right, ground, x=5, w=5))
    assert res.status_code == 422 and "covered" in res.json()["detail"]


# ---------- furniture and partitions ----------


def test_furniture_stays_on_the_rooms_own_floor(client):
    ground = ground_of(client)
    bed, bath = make(client, "Bedroom"), make(client, "Bathroom")
    table = furniture(client, bed, "Table")
    spot = [{"id": table["id"], "x": 7, "y": 1, "w": 2, "h": 2}]

    assert save(client, slot(bed, ground), containers=spot).status_code == 200
    cut = save(client, slot(bed, ground, cuts=[TOP_RIGHT]), containers=spot)
    assert cut.status_code == 422 and "floor" in cut.json()["detail"]
    inner = save(client, slot(bed, ground), slot(bath, ground, x=6, y=0, w=4, h=4), containers=spot)
    assert inner.status_code == 422


def test_partition_walls(client):
    ground = ground_of(client)
    hall = make(client, "Hall")
    wall = {"x": 4, "y": 0, "dir": "v", "len": 6, "gap": {"offset": 2, "width": 2, "door": True}}
    res = save(client, slot(hall, ground, walls=[wall]))
    assert res.status_code == 200, res.text
    assert room_out(res, hall)["walls"] == [wall]
    assert room_out(save(client, slot(hall, ground)), hall)["walls"] == [wall]

    for bad in (
        {"x": 0, "y": 0, "dir": "v", "len": 4},  # on the outer wall
        {"x": 4, "y": 5, "dir": "v", "len": 4},  # sticks out of the room
        {"x": 4, "y": 0, "dir": "v", "len": 3, "gap": {"offset": 2, "width": 2}},  # gap longer than the wall
    ):
        assert save(client, slot(hall, ground, walls=[bad])).status_code == 422, bad

    table = furniture(client, hall, "Table")
    through = save(client, slot(hall, ground), containers=[{"id": table["id"], "x": 3, "y": 1, "w": 2, "h": 2}])
    assert through.status_code == 422 and "wall" in through.json()["detail"]
    beside = save(client, slot(hall, ground), containers=[{"id": table["id"], "x": 4, "y": 1, "w": 2, "h": 2}])
    assert beside.status_code == 200


def test_turning_furniture_keeps_it_on_the_floor(client):
    ground = ground_of(client)
    hall = make(client, "Hall")
    sofa = furniture(client, hall, "Sofa", "Sofa")
    cuts = [{"x": 0, "y": 3, "w": 6, "h": 5}]
    res = save(client, slot(hall, ground, cuts=cuts), containers=[{"id": sofa["id"], "x": 0, "y": 1, "w": 4, "h": 2}])
    assert res.status_code == 200, res.text
    turned = client.post(f"/api/locations/{sofa['id']}/turn-on-map", json={"direction": "right"}).json()
    # turned to face the other way, but the 2 x 4 footprint would hang over the cut, so it keeps 4 x 2
    assert (turned["plan_rot"], turned["plan_w"], turned["plan_h"]) == (90, 4, 2)


def test_another_account_cannot_reshape_my_room(client, other_client):
    ground = ground_of(client)
    hall = make(client, "Hall")
    res = save(other_client, slot(hall, ground_of(other_client), cuts=[TOP_RIGHT]))
    assert res.status_code == 404
    assert client.get(f"/api/locations/{hall['id']}").json()["cuts"] == []
    assert save(client, slot(hall, ground, cuts=[TOP_RIGHT])).status_code == 200
