"""Generate bounded orthographic linework from native BRep geometry."""
from math import isfinite


def project_sheet(shape):
    from FreeCAD import Vector
    import TechDraw

    shape = shape.copy()
    shape.translate(-shape.optimalBoundingBox(False, False).Center)
    views = []
    point_count = 0
    for label, direction, angle in (
        ('Front', (1, 0, 0), -90),
        ('Top', (1, 0, 0), 0),
        ('Right', (1, 1, 1), -120),
    ):
        view = shape.copy()
        if angle:
            view.rotate(Vector(), Vector(*direction), angle)
        box = view.optimalBoundingBox(False, False)
        width, height = box.XLength, box.YLength
        if not all(isfinite(value) and 1e-7 < value < 1e9 for value in (width, height)):
            raise ValueError('The drawing requires a nondegenerate solid with finite dimensions.')
        if len(view.Edges) > 1500:
            raise ValueError('The selected body exceeds the 1,500-edge drawing budget.')
        visible = TechDraw.projectEx(view, Vector(0, 0, 1))
        lines = {}
        # Keep visible sharp edges and silhouettes. Omit hidden and smooth tangent edges.
        for group in (visible[0], visible[3]):
            if group.isNull():
                continue
            for edge in group.Edges:
                if edge.Degenerated or edge.Length < 1e-8:
                    continue
                count = 2 if type(edge.Curve).__name__ == 'Line' else 65
                points = tuple((round(p.x - box.XMin, 7), round(p.y - box.YMin, 7))
                               for p in edge.discretize(Number=count))
                key = min(points, points[::-1])
                if key not in lines:
                    point_count += len(points)
                    if point_count > 25000:
                        raise ValueError('The drawing exceeds the 25,000-point projection budget.')
                    lines[key] = points
        if not lines:
            raise ValueError(f'No visible edges were generated for the {label.lower()} view.')
        views.append({'name': label, 'width': width, 'height': height, 'lines': list(lines.values())})
    return views
