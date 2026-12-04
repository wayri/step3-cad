"""Write and natively verify a detached KiCad mechanical ECO board."""

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

import pcbnew as pcb


MAX_PROPOSAL_BYTES = 128 * 1024
MAX_EDITS = 512
MAX_VERTICES = 512
MAX_COORDINATE_MM = 1000


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def uid(item):
    return item.m_Uuid.AsString()


def coordinates(vector):
    return vector.x, vector.y


def board_point(point):
    if not isinstance(point, list) or len(point) != 2 or any(
        type(value) not in (int, float) or not -MAX_COORDINATE_MM <= value <= MAX_COORDINATE_MM
        for value in point
    ):
        raise ValueError("Board coordinates must be finite XY pairs within ±1000 mm")
    return tuple(round(value * pcb.PCB_IU_PER_MM) for value in point)


def turn(a, b, c):
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def on_segment(point, start, end):
    return all(min(a, b) <= value <= max(a, b) for value, a, b in zip(point, start, end))


def intersects(a, b, c, d):
    ab_c, ab_d = turn(a, b, c), turn(a, b, d)
    cd_a, cd_b = turn(c, d, a), turn(c, d, b)
    return (
        (ab_c * ab_d < 0 and cd_a * cd_b < 0)
        or (ab_c == 0 and on_segment(c, a, b))
        or (ab_d == 0 and on_segment(d, a, b))
        or (cd_a == 0 and on_segment(a, c, d))
        or (cd_b == 0 and on_segment(b, c, d))
    )


def polygon_segments(points):
    return list(zip(points, points[1:] + points[:1]))


def outline_points(value):
    if not isinstance(value, list) or not 3 <= len(value) <= MAX_VERTICES:
        raise ValueError(f"Replacement outline requires 3 to {MAX_VERTICES} vertices with implicit closure")
    points = [board_point(point) for point in value]
    if len(set(points)) != len(points):
        raise ValueError("Replacement outline contains duplicate KiCad vertices")
    segments = polygon_segments(points)
    for index, (start, end) in enumerate(segments):
        following = points[(index + 2) % len(points)]
        if turn(start, end, following) == 0 and (
            on_segment(following, start, end) or on_segment(start, end, following)
        ):
            raise ValueError("Replacement outline folds back over an adjacent edge")
        for other_index in range(index - 1):
            if other_index == 0 and index == len(segments) - 1:
                continue
            other_start, other_end = segments[other_index]
            if intersects(start, end, other_start, other_end):
                raise ValueError("Replacement outline self-intersects")
    if not sum(a[0] * b[1] - b[0] * a[1] for a, b in segments):
        raise ValueError("Replacement outline has zero area")
    return points


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate proposal key: {key}")
        result[key] = value
    return result


def read_proposal(path):
    with path.open("rb") as stream:
        data = stream.read(MAX_PROPOSAL_BYTES + 1)
    if len(data) > MAX_PROPOSAL_BYTES:
        raise ValueError("Proposal exceeds 128 KiB")
    proposal = json.loads(data, object_pairs_hook=unique_keys)
    if not isinstance(proposal, dict) or set(proposal) != {"footprints", "outline"}:
        raise ValueError("Proposal requires footprints and outline")
    edits = proposal["footprints"]
    if not isinstance(edits, list) or len(edits) > MAX_EDITS:
        raise ValueError(f"Proposal can place at most {MAX_EDITS} footprints")
    placements = {}
    for edit in edits:
        if not isinstance(edit, dict) or set(edit) != {"uuid", "xMm", "yMm", "angleDegrees"}:
            raise ValueError("Footprint placement requires uuid, xMm, yMm and angleDegrees")
        key = edit["uuid"]
        if not isinstance(key, str) or str(UUID(key)) != key:
            raise ValueError("Footprint UUID must use KiCad's canonical UUID format")
        if key in placements:
            raise ValueError(f"Duplicate footprint UUID: {key}")
        angle = edit["angleDegrees"]
        if type(angle) not in (int, float) or not -360 <= angle <= 360:
            raise ValueError("Footprint angle must be finite and within ±360 degrees")
        placements[key] = board_point([edit["xMm"], edit["yMm"]]), angle
    vertices = None if proposal["outline"] is None else outline_points(proposal["outline"])
    if not placements and vertices is None:
        raise ValueError("Proposal has no edits")
    return placements, vertices


def edge_cut(item):
    return item.GetLayer() == pcb.Edge_Cuts


def board_outline(board):
    result = pcb.SHAPE_POLY_SET()
    if not board.GetBoardPolygonOutlines(result, False) or not result.OutlineCount():
        raise ValueError("KiCad could not reconstruct a closed board outline")
    return result


def indexed(items):
    result = {}
    for item in items:
        key = uid(item)
        if key in result:
            raise ValueError(f"Board contains duplicate native item UUID: {key}")
        result[key] = item
    return result


def native_items(items, formatter):
    result = []
    for item in items:
        formatter.Format(item)
        result.append(formatter.GetStringOutput(True))
    return sorted(result)


def capture(board, edited, replace_outline):
    formatter = pcb.PCB_IO_KICAD_SEXPR()
    tracks = board.GetTracks()
    footprints = indexed(board.GetFootprints())
    return {
        "footprints": {
            key: (str(fp.GetReference()), str(fp.GetValue()), str(fp.GetFPIDAsString()), fp.GetLayer(),
                  str(fp.GetPath().AsString()),
                  tuple(sorted((uid(field), str(field.GetName()), str(field.GetText())) for field in fp.GetFields())),
                  tuple(sorted(uid(pad) for pad in fp.Pads())),
                  tuple(sorted(uid(item) for item in fp.GraphicalItems())),
                  tuple(sorted(uid(item) for item in fp.Zones())))
            for key, fp in footprints.items()
        },
        "untouchedFootprints": native_items(
            (fp for key, fp in footprints.items() if key not in edited), formatter
        ),
        "pads": sorted(
            (key, uid(pad), str(pad.GetNumber()), str(pad.GetNetname()), pad.GetAttribute(),
             pad.GetShape(), str(pad.GetLayerSet().FmtBin()), coordinates(pad.GetSize()),
             coordinates(pad.GetDrillSize()))
            for key, fp in footprints.items() for pad in fp.Pads()
        ),
        "nets": sorted(str(name) for name in board.GetNetsByName()),
        "tracks": native_items((item for item in tracks if not isinstance(item, pcb.PCB_VIA)), formatter),
        "vias": native_items((item for item in tracks if isinstance(item, pcb.PCB_VIA)), formatter),
        "zones": native_items(board.Zones(), formatter),
        "drawings": native_items(
            (item for item in board.GetDrawings() if not (replace_outline and edge_cut(item))), formatter
        ),
        "groups": native_items(board.Groups(), formatter),
    }


def pose_record(footprint):
    x, y = coordinates(footprint.GetPosition())
    return {"xMm": pcb.ToMM(x), "yMm": pcb.ToMM(y),
            "angleDegrees": footprint.GetOrientationDegrees()}


def normalized_segments(segments):
    return sorted(tuple(sorted(pair)) for pair in segments)


def replace_board_outline(board, points):
    old = [item for item in board.GetDrawings() if edge_cut(item)]
    if any(not isinstance(item, pcb.PCB_SHAPE) or item.GetParentGroup() for item in old):
        raise ValueError("Replacement requires ungrouped board-level Edge.Cuts geometry")
    for item in old:
        board.Remove(item)
    for start, end in polygon_segments(points):
        segment = pcb.PCB_SHAPE(board)
        segment.SetShape(pcb.SHAPE_T_SEGMENT)
        segment.SetLayer(pcb.Edge_Cuts)
        segment.SetStartEnd(pcb.VECTOR2I(*start), pcb.VECTOR2I(*end))
        segment.SetWidth(pcb.FromMM(0.05))
        board.Add(segment)
    return len(old)


def verify_outline(board, points):
    result = board_outline(board)
    if points is None:
        return
    if result.OutlineCount() != 1 or result.HoleCount(0):
        raise ValueError("KiCad did not reopen a single replacement contour")
    contour = result.COutline(0)
    if not contour.IsClosed() or contour.PointCount() < 3:
        raise ValueError("KiCad reopened an invalid replacement contour")
    lines = [item for item in board.GetDrawings() if edge_cut(item)]
    if any(not isinstance(item, pcb.PCB_SHAPE) or item.GetShape() != pcb.SHAPE_T_SEGMENT for item in lines):
        raise ValueError("KiCad did not retain the replacement line segments")
    expected = normalized_segments(polygon_segments(points))
    actual = normalized_segments((coordinates(item.GetStart()), coordinates(item.GetEnd())) for item in lines)
    if actual != expected:
        raise ValueError("KiCad reopened a different replacement outline")


def build(source, staged, placements, points):
    source_hash = digest(source)
    board = pcb.LoadBoard(str(source))
    footprints = indexed(board.GetFootprints())
    if points is None:
        board_outline(board)
    before = capture(board, placements, points is not None)
    changes = []
    for key, (position, angle) in placements.items():
        footprint = footprints.get(key)
        if footprint is None:
            raise ValueError(f"Unknown footprint UUID: {key}")
        reference = str(footprint.GetReference())
        if footprint.IsLocked():
            raise ValueError(f"Footprint {reference} is locked")
        if any(edge_cut(item) for item in footprint.GraphicalItems()):
            raise ValueError(f"Footprint {reference} owns Edge.Cuts geometry")
        changes.append({"uuid": key, "reference": reference, "before": pose_record(footprint)})
        if coordinates(footprint.GetPosition()) != position:
            footprint.SetPosition(pcb.VECTOR2I(*position))
        if not math.isclose(math.remainder(footprint.GetOrientationDegrees() - angle, 360), 0, abs_tol=1e-9):
            footprint.SetOrientationDegrees(angle)
    removed = 0
    if points is not None:
        if any(edge_cut(item) for fp in footprints.values() for item in fp.GraphicalItems()):
            raise ValueError("Full outline replacement requires board-owned Edge.Cuts geometry")
        removed = replace_board_outline(board, points)
    if not pcb.SaveBoard(str(staged), board):
        raise ValueError("KiCad could not save the candidate board")
    reopened = pcb.LoadBoard(str(staged))
    verify_outline(reopened, points)
    after = capture(reopened, placements, points is not None)
    differences = [name for name in before if before[name] != after[name]]
    if differences:
        raise ValueError("Native round trip changed preserved items: " + ", ".join(differences))
    reopened_footprints = indexed(reopened.GetFootprints())
    for change in changes:
        key = change["uuid"]
        footprint = reopened_footprints[key]
        position, angle = placements[key]
        if (
            coordinates(footprint.GetPosition()) != position
            or not math.isclose(math.remainder(footprint.GetOrientationDegrees() - angle, 360), 0, abs_tol=1e-6)
        ):
            raise ValueError(f"KiCad reopened an unexpected placement for {change['reference']}")
        change["after"] = pose_record(footprint)
    if digest(source) != source_hash:
        raise ValueError("Source board changed while building the candidate")
    return {
        "status": "succeeded",
        "sourceSha256": source_hash,
        "candidateSha256": digest(staged),
        "kicadVersion": pcb.Version(),
        "footprints": changes,
        "outline": {
            "changed": points is not None,
            "removedEdgeCount": removed,
            "addedEdgeCount": len(points or ()),
            "verticesMm": [[pcb.ToMM(x), pcb.ToMM(y)] for x, y in points] if points is not None else None,
        },
        "preservation": {name: len(after[name]) for name in
                         ("footprints", "pads", "nets", "tracks", "vias", "zones")},
    }


def publish(staged, destination):
    if os.name == "nt":
        staged.rename(destination)  # Windows raises if the destination exists.
    else:
        os.link(staged, destination)


def write_json(path, value):
    with TemporaryDirectory(prefix="candidate-result-", dir=path.parent) as directory:
        staged = Path(directory) / path.name
        staged.write_text(json.dumps(value, allow_nan=False), encoding="utf-8")
        publish(staged, path)


def run(source, candidate, proposal, result):
    paths = [source, candidate, proposal, result]
    if len(set(path.resolve() for path in paths)) != len(paths):
        raise ValueError("Source, candidate, proposal and result must use distinct paths")
    if result.exists() or result.is_symlink():
        raise FileExistsError("Result already exists")
    published = False
    try:
        if candidate.exists() or candidate.is_symlink():
            raise FileExistsError("Candidate already exists")
        if any(path.suffix.lower() != ".kicad_pcb" for path in (source, candidate)):
            raise ValueError("Source and candidate must have the .kicad_pcb extension")
        placements, points = read_proposal(proposal)
        with TemporaryDirectory(prefix="candidate-", dir=candidate.parent) as directory:
            staged = Path(directory) / candidate.name
            report = build(source, staged, placements, points)
            publish(staged, candidate)
            published = True
            write_json(result, report)
    except Exception as error:
        if published:
            candidate.unlink()
        write_json(result, {"status": "failed", "error": str(error)})
        return 1
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "candidate", "proposal", "result"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    try:
        raise SystemExit(run(args.source, args.candidate, args.proposal, args.result))
    except Exception as error:
        parser.exit(1, f"{error}\n")
