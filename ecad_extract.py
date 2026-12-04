"""Read-only KiCad 10 PCB extraction. All exported positions use MCAD millimetres."""
import hashlib
import json
from pathlib import Path
import sys
import pcbnew as pcb


def xy(v):
    return [pcb.ToMM(v.x), -pcb.ToMM(v.y)]


def xyz(v):
    return [v.x, v.y, v.z]


def uid(item):
    return item.m_Uuid.AsString()


def ring(chain):
    if not chain.IsClosed() or chain.PointCount() < 3:
        raise ValueError("Open or degenerate Edge.Cuts")
    return [xy(chain.CPoint(i)) for i in range(chain.PointCount())]


def extract(root, path):
    root = Path(root).resolve()
    path = (root / path).resolve(strict=True)
    relative = path.relative_to(root)
    if path.suffix.lower() != ".kicad_pcb":
        raise ValueError("Expected native PCB")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    board = pcb.LoadBoard(str(path))
    settings = board.GetDesignSettings()
    poly = pcb.SHAPE_POLY_SET()
    if not board.GetBoardPolygonOutlines(poly, False) or not poly.OutlineCount():
        raise ValueError("Closed Edge.Cuts required")
    outlines = [dict(outer=ring(poly.COutline(i)),
                     holes=[ring(poly.CHole(i, j)) for j in range(poly.HoleCount(i))])
                for i in range(poly.OutlineCount())]
    drills, components, warnings = [], [], []
    for fp in board.GetFootprints():
        boxes = []
        for pad in fp.Pads():
            box = pad.GetBoundingBox()
            boxes.extend([xy(box.GetOrigin()), xy(box.GetEnd())])
            size = pad.GetDrillSize()
            if size.x or size.y:
                drills.append(dict(uuid=uid(pad), xy=xy(pad.GetPosition()),
                                   size=[pcb.ToMM(size.x), pcb.ToMM(size.y)],
                                   angle=pad.GetOrientationDegrees()))
        bounds = None
        if boxes:
            xs, ys = zip(*boxes)
            bounds = [min(xs), min(ys), max(xs), max(ys)]
        components.append(dict(uuid=uid(fp), ref=fp.GetReference(), value=fp.GetValue(),
                               footprint=fp.GetFPID().GetUniStringLibId(), dnp=bool(fp.IsDNP()),
                               side="bottom" if fp.IsFlipped() else "top",
                               xy=xy(fp.GetPosition()), angle=fp.GetOrientationDegrees(),
                               padBounds=bounds, models=[
                                   dict(source=m.m_Filename, show=bool(m.m_Show),
                                        offset=xyz(m.m_Offset), rotation=xyz(m.m_Rotation),
                                        scale=xyz(m.m_Scale)) for m in fp.Models()]))
    for track in board.GetTracks():
        if isinstance(track, pcb.PCB_VIA):
            if track.GetViaType() != pcb.VIATYPE_THROUGH:
                warnings.append("Skipped non-through via " + uid(track))
                continue
            d = pcb.ToMM(track.GetDrillValue())
            drills.append(dict(uuid=uid(track), xy=xy(track.GetPosition()), size=[d,d], angle=0))
    return dict(source=relative.as_posix(), sha256=digest, kicad=pcb.GetBuildVersion(),
                frame="mm, KiCad file origin, X right, Y up (negated file Y), Z=0 top",
                thickness=pcb.ToMM(settings.GetBoardThickness()),
                boardMaxErrorMm=pcb.ToMM(settings.m_MaxError),
                outlines=outlines, drills=drills, components=components, warnings=warnings)


if __name__ == "__main__":
    Path(sys.argv[3]).write_text(json.dumps(extract(*sys.argv[1:3]), allow_nan=False), encoding="utf8")
