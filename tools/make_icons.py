"""Draw the app icons (standard library only)."""
import pathlib
import struct
import zlib

DOCS = pathlib.Path(__file__).resolve().parent.parent / "docs"
BACK, ROAD, SEEN = (15, 110, 106), (255, 255, 255), (232, 89, 12)


def distance(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return ((px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2) ** 0.5


def colour(x, y):
    if distance(x, y, .2, .75, .45, .5) < .07 or distance(x, y, .45, .5, .8, .42) < .07:
        return SEEN
    if distance(x, y, .45, .5, .35, .15) < .055 or distance(x, y, .65, .455, .72, .85) < .055:
        return ROAD
    return BACK


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


for size in (192, 512):
    rows = b"".join(
        b"\0" + bytes(v for x in range(size) for v in colour((x + .5) / size, (y + .5) / size))
        for y in range(size)
    )
    (DOCS / f"icon-{size}.png").write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )
