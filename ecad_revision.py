"""Compare two read-only KiCad PCB extractions in the same board frame."""

PLACEMENT_FIELDS = ("xy", "angle", "side")
COMPONENT_FIELDS = ("ref", "value", "footprint", "dnp", "padBounds", "models")
DRILL_FIELDS = ("xy", "size", "angle")
SOURCE_FIELDS = ("source", "sha256", "kicad", "boardMaxErrorMm", "warnings")
MISSING = object()


def _ring_edges(ring):
    # Keep the edges and their multiplicity when the start vertex or winding changes.
    points = tuple(map(tuple, ring))
    return tuple(sorted(tuple(sorted((start, end)))
                        for start, end in zip(points, points[1:] + points[:1])))


def _outline_key(outlines):
    return sorted((_ring_edges(outline["outer"]),
                   tuple(sorted(_ring_edges(hole) for hole in outline["holes"])))
                  for outline in outlines)


def _outline_bounds(outlines):
    xs, ys = zip(*(point for outline in outlines for point in outline["outer"]))
    return [min(xs), min(ys), max(xs), max(ys)]


def _by_uuid(rows, kind):
    indexed = {}
    for row in rows:
        uuid = row.get("uuid")
        if not isinstance(uuid, str) or not uuid or uuid in indexed:
            raise ValueError(f"Missing or duplicate {kind} UUID: {uuid!r}")
        indexed[uuid] = row
    return indexed


def _row_changes(before, after, fields):
    return [field for field in fields
            if before.get(field, MISSING) != after.get(field, MISSING)]


def _change(uuid, before, after, fields):
    return {"uuid": uuid, "before": before, "after": after, "fields": fields}


def _compare_rows(before_rows, after_rows, kind, fields, placement_fields=()):
    before = _by_uuid(before_rows, kind)
    after = _by_uuid(after_rows, kind)
    diff = {
        "added": [after[uuid] for uuid in sorted(after.keys() - before.keys())],
        "removed": [before[uuid] for uuid in sorted(before.keys() - after.keys())],
        "changed": [],
    }
    if placement_fields:
        diff["moved"] = []
    for uuid in sorted(before.keys() & after.keys()):
        old, new = before[uuid], after[uuid]
        changed = _row_changes(old, new, fields)
        if changed:
            diff["changed"].append(_change(uuid, old, new, changed))
        moved = _row_changes(old, new, placement_fields)
        if moved:
            diff["moved"].append(_change(uuid, old, new, moved))
    return diff


def compare_boards(before, after):
    """Return a JSON-ready change report for two native ``ecad_extract`` outputs.

    Fields are compared as extracted. The outline comparison uses tessellated edges
    and ignores contour order, start vertex and winding. Footprint and drill identity
    comes from KiCad UUIDs. Pad bounds use board coordinates, so moving a footprint
    can also change its pad bounds. Models describe stored references and transforms.
    """
    frame = before["frame"]
    if not frame or frame != after["frame"]:
        raise ValueError("Board revisions must use the same coordinate frame")

    old_outlines, new_outlines = before["outlines"], after["outlines"]
    old_thickness, new_thickness = before["thickness"], after["thickness"]
    return {
        "schemaVersion": 1,
        "frame": frame,
        "units": {"boardCoordinates": "mm", "thickness": "mm", "drillSize": "mm",
                  "angle": "degrees"},
        "before": {field: before[field] for field in SOURCE_FIELDS if field in before},
        "after": {field: after[field] for field in SOURCE_FIELDS if field in after},
        "outline": {
            "changed": _outline_key(old_outlines) != _outline_key(new_outlines),
            "beforeBounds": _outline_bounds(old_outlines),
            "afterBounds": _outline_bounds(new_outlines),
            "boundsOrder": ["xmin", "ymin", "xmax", "ymax"],
        },
        "thickness": {"changed": old_thickness != new_thickness,
                      "before": old_thickness, "after": new_thickness},
        "components": _compare_rows(before["components"], after["components"],
                                    "footprint", COMPONENT_FIELDS, PLACEMENT_FIELDS),
        "drills": _compare_rows(before["drills"], after["drills"], "drill", DRILL_FIELDS),
    }
