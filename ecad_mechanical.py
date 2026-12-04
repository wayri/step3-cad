"""Rigid PCB/enclosure assembly and native clearance evidence, in source mm."""
import hashlib
import json
import math
from pathlib import Path
import sys
from time import monotonic

import FreeCAD as App
import Part
from cad_formats import load_model, source_file
from native_engine import components

V = App.Vector
TOLERANCE_MM = 1e-7
VOLUME_TOLERANCE_MM3 = 1e-8


def placement(value):
    if not isinstance(value, dict) or set(value) != {'translation', 'rotation'}:
        raise ValueError('Placement requires translation and rotation')
    rotation = value['rotation']
    if not isinstance(rotation, dict) or set(rotation) != {'axis', 'angleDegrees'}:
        raise ValueError('Rotation requires axis and angleDegrees')
    def vector(values):
        if not isinstance(values, list) or len(values) != 3 or any(type(v) not in (int,float) or not math.isfinite(v) or abs(v)>1e6 for v in values):
            raise ValueError('Expected finite XYZ in millimetres')
        return V(*values)
    offset, axis = vector(value['translation']), vector(rotation['axis'])
    angle = rotation['angleDegrees']
    if axis.Length <= 1e-12 or type(angle) not in (int,float) or not math.isfinite(angle) or abs(angle)>360:
        raise ValueError('Invalid rotation axis or angle')
    return App.Placement(offset, App.Rotation(axis, angle))


def bounds(shape):
    b = shape.BoundBox
    return [[b.XMin,b.YMin,b.ZMin],[b.XMax,b.YMax,b.ZMax]]


def envelope_tray(board, recipe):
    wall, gap = recipe['wallMm'], recipe['clearanceMm']
    low, high = bounds(Part.makeCompound(board))
    bottom = low[2] - gap - wall
    top = high[2] + gap
    width, length = (high[i] - low[i] + 2*gap for i in (0, 1))
    outside = Part.makeBox(width+2*wall, length+2*wall, top-bottom,
                           V(low[0]-gap-wall, low[1]-gap-wall, bottom))
    cavity = Part.makeBox(width, length, top-bottom, V(low[0]-gap, low[1]-gap, bottom+wall))
    return outside.cut(cavity).Solids[0]


def box_distance(a,b):
    return math.sqrt(sum(max(0,a[0][i]-b[1][i],b[0][i]-a[1][i])**2 for i in range(3)))


def analyze(board, enclosure, owners, *, max_seconds=45, max_pairs=2000):
    if not board or len(board) != len(owners['owners']) or not enclosure:
        raise ValueError('Board ownership or enclosure geometry is missing')
    if any(not s.isValid() or s.ShapeType!='Solid' or s.Volume<=0 for s in [*board,*enclosure]):
        raise ValueError('Clearances require valid closed solids')
    deadline = monotonic()+max_seconds
    missing = [dict(uuid=c.get('uuid'),ref=c.get('ref'),status=c.get('status'))
               for c in owners.get('components',[]) if c.get('status') not in ('loaded','excluded-dnp')]
    result = dict(state='ready', complete=False, scope='Substrate and included STEP model solids versus enclosure',
        coverage=dict(complete=not missing, missingOrProxy=missing), checkedPairs=0,
        possiblePairs=len(board)*len(enclosure), minimumGap=None, interferences=[], contacts=[],
        toleranceMm=TOLERANCE_MM, volumeToleranceMm3=VOLUME_TOLERANCE_MM3,
        limitations=['No electrical or elastic analysis.', 'Unmodeled components are not clearance checked.',
                     'PCB outline curves use the extraction approximation.', 'Bounding envelope screening is not a cavity-fit proof.'])
    bs, es = list(map(bounds,board)),list(map(bounds,enclosure))
    pairs=sorted((box_distance(a,b),i,j) for i,a in enumerate(bs) for j,b in enumerate(es))
    for lower,i,j in pairs:
        if monotonic()>deadline or result['checkedPairs']>=max_pairs:
            result['state']='partial'
            break
        if result['minimumGap'] and lower>result['minimumGap']['distance']+TOLERANCE_MM:
            continue
        a,b = board[i],enclosure[j]
        distance,witnesses,_ = a.distToShape(b)
        common = a.common(b) if lower<=TOLERANCE_MM else None
        volume = common.Volume if common is not None else 0
        if not math.isfinite(distance) or not math.isfinite(volume) or (common is not None and not common.isValid()):
            raise ValueError('Native clearance operation was indeterminate')
        result['checkedPairs']+=1
        record=dict(boardPart=i,enclosurePart=j,uuid=owners['owners'][i].get('uuid'),
                    ref=owners['owners'][i].get('ref'),distance=distance,commonVolumeMm3=volume)
        if witnesses:
            record.update(pointBoard=list(witnesses[0][0]),pointEnclosure=list(witnesses[0][1]))
        if result['minimumGap'] is None or distance<result['minimumGap']['distance']:
            result['minimumGap']=record
        if volume>VOLUME_TOLERANCE_MM3:
            result['interferences'].append(record)
        elif distance<=TOLERANCE_MM:
            result['contacts'].append(record)
    else:
        result['complete']=True
    bb=bounds(Part.makeCompound(board));eb=bounds(Part.makeCompound(enclosure))
    result['envelopeScreen']=dict(insideBounds=all(eb[0][i]-TOLERANCE_MM<=bb[0][i] and bb[1][i]<=eb[1][i]+TOLERANCE_MM for i in range(3)),boardBounds=bb,enclosureBounds=eb)
    result['coveredGeometryClear']=bool(result['complete'] and not result['interferences'])
    result['fullAssemblyClear']=bool(result['coveredGeometryClear'] and result['coverage']['complete'] and result['envelopeScreen']['insideBounds'])
    return result


def build(folder):
    root=Path(folder).resolve()
    read=lambda name:json.loads((root/name).read_text(encoding='utf8'))
    owners=read('owners.json')
    board=Part.read(str(root/'geometry.brep')).Solids
    delta=placement(read('placement.json'))
    for shape in board:
        shape.Placement=delta.multiply(shape.Placement)
    recipe = read('tray.json') if (root/'tray.json').is_file() else None
    if recipe:
        envelope_tray(board, recipe).exportBrep(str(root/'enclosure'/'input.brep'))
    model=load_model(root/'enclosure',components)
    if model.format.kind=='mesh':
        raise ValueError('Enclosure checks require native solid CAD, not a mesh')
    if any(shape.ShapeType != 'Solid' or len(shape.Solids) != 1 for shape in model.parts):
        raise ValueError('Enclosure checks require individual closed solids')
    enclosure=[shape.Solids[0] for shape in model.parts]
    report=analyze(board,enclosure,owners)
    if recipe:
        report['tray'] = recipe
        report['limitations'].append('Generated rectangular envelope tray follows included geometry. It has no mounting bosses, openings, or lid.')
    report['placement']=read('placement.json')
    report['boardGeometrySha256']=hashlib.sha256((root/'geometry.brep').read_bytes()).hexdigest()
    report['enclosureSha256']=hashlib.sha256(source_file(root/'enclosure').read_bytes()).hexdigest()
    combined=Part.makeCompound([*board,*enclosure])
    combined.exportBrep(str(root/'combined.brep'))
    combined.exportStep(str(root/'combined.step'))
    records=[*owners['owners'],*[dict(kind='enclosure',ref=None,uuid=None,source='attached enclosure',name='Enclosure part '+str(i+1)) for i in range(len(enclosure))]]
    restored=Part.read(str(root/'combined.brep')).Solids
    if len(restored)!=len(records) or any((a.CenterOfMass-b.CenterOfMass).Length>1e-6 or not math.isclose(a.Volume,b.Volume,rel_tol=1e-7) for a,b in zip(restored,[*board,*enclosure])):
        raise ValueError('Combined solid ownership did not survive BREP round trip')
    result=dict(owners,owners=[dict(record,solidIndex=i) for i,record in enumerate(records)],placement=read('placement.json'))
    for name,value in [('combined-owners.json',result),('clearance-report.json',report)]:
        (root/name).write_text(json.dumps(value,allow_nan=False),encoding='utf8')
    return report


if __name__=='__main__':
    build(sys.argv[1])
