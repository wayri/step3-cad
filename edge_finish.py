"""Native geometric references for fillets and chamfers."""
import FreeCAD as App


def edge_signature(edge):
    start, end = edge.FirstParameter, edge.LastParameter
    return [edge.valueAt(parameter) for parameter in (start, (start + end) / 2, end)]


def select_edge(shape, reference):
    if (type(reference) is not dict or reference.keys() != {'type', 'length', 'points'}
            or type(reference['type']) is not str or type(reference['points']) is not list
            or len(reference['points']) != 3 or type(reference['length']) not in (int, float)
            or not 0 < reference['length'] < 1e7):
        raise ValueError('Invalid edge reference.')
    points = []
    for p in reference['points']:
        if type(p) is not list or len(p) != 3 or any(type(v) not in (int, float) or not -1e6 <= v <= 1e6 for v in p):
            raise ValueError('Invalid edge reference.')
        points.append(App.Vector(*p))

    def near(points_a, points_b):
        return all((a - b).Length <= 1e-5 for a, b in zip(points_a, points_b))

    matches = []
    for edge in shape.Edges:
        if edge.Degenerated or abs(edge.Length - reference['length']) > 1e-5 or type(edge.Curve).__name__ != reference['type']:
            continue
        signature = edge_signature(edge)
        if near(signature, points) or near(signature, points[::-1]):
            matches.append(edge)
    if len(matches) != 1:
        raise ValueError('The edge is missing or ambiguous. Pick it again on the current geometry.')
    return matches[0]
