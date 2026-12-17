"""Fill a running API with demo rooms, cabinets and items.

    SEED_EMAIL=demo@example.com SEED_PASSWORD='...' .venv/bin/python backend/scripts/seed_demo.py [http://localhost:8000]

The account must already exist (create it with backend/scripts/manage_users.py create ...).
"""

import os
import sys

import httpx

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
client = httpx.Client(base_url=BASE, timeout=10)
EMAIL = os.environ.get("SEED_EMAIL", "")
PASSWORD = os.environ.get("SEED_PASSWORD", "")
if not EMAIL or not PASSWORD:
    sys.exit("Set SEED_EMAIL and SEED_PASSWORD to an existing account.")
login = client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD, "remember": False})
login.raise_for_status()


def loc(name, parent=None, **extra):
    res = client.post("/api/locations", json={"name": name, "parent_id": parent, **extra})
    res.raise_for_status()
    data = res.json()
    print(f"  {data['code']:<9} {name}")
    return data["id"]


def item(name, where, **extra):
    client.post("/api/items", json={"name": name, "location_id": where, **extra}).raise_for_status()


print("Creating demo data...")
kitchen = loc("Kitchen")
pantry = loc("Pantry cabinet", kitchen, type="Cabinet", position="Floor", hint="Left of the fridge")
overhead = loc("Overhead cupboard", kitchen, type="Cupboard", position="Wall", hint="Above the stove")
item("Basmati rice 5kg", pantry, quantity=2, tags=["food", "grain"])
item("Pressure cooker", overhead)

bedroom = loc("Bedroom")
wardrobe = loc("Wardrobe", bedroom, type="Wardrobe", position="Floor")
top_shelf = loc("Top shelf", wardrobe, type="Shelf")
loft1 = loc("Loft cabinet 1", bedroom, type="Cabinet", position="Loft", hint="Above the bed, use the step-stool")
loft2 = loc("Loft cabinet 2", bedroom, type="Cabinet", position="Loft", hint="Above the door")
item("Suitcase (blue)", top_shelf, tags=["travel"])
item("Winter blanket", loft1, quantity=3, tags=["winter", "bedding"])
item("Diwali decorations", loft2, description="Lights and torans in the red box")

# A second floor, so the home map has something above the ground floor. Created last so earlier ids stay put.
floors = client.get("/api/floors").json()
ground = floors[0]["id"]
upper = client.post("/api/floors", json={"name": "First floor", "level": 1}).json()["id"]
study = loc("Study")
res = client.put(
    "/api/locations/map-layout",
    json={"positions": [{"id": study, "floor_id": upper, "x": 4, "y": 3, "w": 10, "h": 8, "door_side": "E"}]},
)
res.raise_for_status()
print("Done.")
