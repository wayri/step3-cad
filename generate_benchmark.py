"""Owned structured fixture: one plate and a 40 by 25 array of cylindrical pins."""
from pathlib import Path
import json
import shutil
import time
import FreeCAD
import Part

root=Path(__file__).resolve().parent
target=root/'fixtures/benchmark-pin-array.step'
if target.exists():
    raise SystemExit('Fixture already exists; reuse it.')
if shutil.disk_usage(root).free-256*1024**2<100*1024**3:
    raise SystemExit('D: reserve would be crossed.')
start=time.monotonic()
shapes=[Part.makeBox(205,130,2,FreeCAD.Vector(-5,-5,0))]
for x in range(40):
    for y in range(25):
        shapes.append(Part.makeCylinder(1,10,FreeCAD.Vector(x*5,y*5,2)))
Part.makeCompound(shapes).exportStep(str(target))
receipt={'components':1001,'pins':1000,'expectedPositiveGapMm':3,'expectedContactPairs':1000,'dimensionsMm':[205,130,12],'bytes':target.stat().st_size,'generationSeconds':round(time.monotonic()-start,3),'purpose':'Structured repeated-cylinder assembly, not representative of all CAD complexity'}
(root/'fixtures/benchmark-pin-array.json').write_text(json.dumps(receipt,indent=2),encoding='utf-8')
print(json.dumps(receipt))
