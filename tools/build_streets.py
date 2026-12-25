"""Rebuild docs/streets.json from OpenStreetMap (data (c) OpenStreetMap contributors, ODbL).

Usage:  python tools/build_streets.py
"""
import json
import pathlib
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "streets.json"

QUERY = """
[out:json][timeout:90];
area["boundary"="administrative"]["admin_level"="8"]["name"="Benalm\u00e1dena"]->.town;
way(area.town)["highway"];
out tags geom;
"""

ALWAYS = {"primary", "primary_link", "secondary", "secondary_link", "tertiary",
          "tertiary_link", "unclassified", "residential", "living_street",
          "pedestrian", "road", "trunk", "trunk_link"}
# Footways and the like count only when they are real, named streets
# (old-town lanes and stairways), not pavements or garden paths.
IF_NAMED = {"footway", "path", "steps", "service", "track", "cycleway"}


def is_street(tags):
    kind = tags.get("highway")
    if tags.get("area") == "yes":
        return False
    if kind in ALWAYS:
        return True
    return kind in IF_NAMED and bool(tags.get("name"))


def main():
    request = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        data=urllib.parse.urlencode({"data": QUERY}).encode(),
        headers={"User-Agent": "street-map-builder/1.0"},
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        elements = json.load(response)["elements"]

    streets = []
    for way in elements:
        tags = way.get("tags", {})
        if way["type"] != "way" or not is_street(tags):
            continue
        coords = [[round(p["lat"], 6), round(p["lon"], 6)] for p in way["geometry"]]
        streets.append({"n": tags.get("name", ""), "c": coords})

    if len(streets) < 100:
        raise SystemExit(f"Only {len(streets)} streets returned; keeping the old file.")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"streets": streets}, ensure_ascii=False, separators=(",", ":")),
                   encoding="utf-8")
    names = {s["n"] for s in streets if s["n"]}
    print(f"{len(streets)} street pieces, {len(names)} distinct names, "
          f"{OUT.stat().st_size / 1024:.0f} KB -> {OUT}")


if __name__ == "__main__":
    main()
