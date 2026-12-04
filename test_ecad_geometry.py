"""Run with FreeCAD Python. Uses an isolated temp folder."""
import json
import math
from pathlib import Path
import tempfile
import unittest

try:
    import ecad_geometry as g
except ModuleNotFoundError as exc:
    if exc.name not in ("FreeCAD","Part"):
        raise
    raise unittest.SkipTest("Requires FreeCAD Python")


class Geometry(unittest.TestCase):
    def test_oblique_top_bottom(self):
        shape = g.Part.makeBox(1,2,3)
        model = dict(scale=[2,1,1],rotation=[90,0,0],offset=[1,2,3])
        for side,sign in [("top",1),("bottom",-1)]:
            c = dict(side=side,xy=[10,-20],angle=30)
            part = g.place(shape,c,model,1.6)
            x,y,z = part.Solids[0].CenterOfMass
            self.assertAlmostEqual(x,10+math.sqrt(3)-sign*1.75)
            self.assertAlmostEqual(y,-19+sign*3.5*math.sqrt(3)/2)
            self.assertAlmostEqual(z,2 if sign==1 else -3.6)
            self.assertAlmostEqual(part.Volume,12)

    def test_path_and_number(self):
        for name in ["../bad.step","C:/bad.step","file.wrl"]:
            with self.assertRaises(ValueError):
                g.mapped(Path.cwd(),name)
        for x in [math.inf,math.nan,0,-1]:
            with self.assertRaises(ValueError):
                g.positive(x)

    def test_board_and_ownership(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent,prefix='ecad-geometry-test-') as tmp:
            root = Path(tmp)
            def put(name,obj):
                (root/name).write_text(json.dumps(obj),encoding="utf8")
            model = dict(source="raw",show=True,scale=[1,1,1],rotation=[0]*3,offset=[0]*3)
            c = dict(uuid="one",ref="U1",side="top",xy=[1,1],angle=0,dnp=False,
                     models=[model],padBounds=[1,1,3,3])
            put("extract.json",dict(source="board",sha256="fixture",thickness=2,warnings=[],
                outlines=[dict(outer=[[0,0],[20,0],[20,20],[0,20]],
                               holes=[[[14,14],[16,14],[16,16],[14,16]]])],
                drills=[dict(xy=[5,5],size=[1,1],angle=0),
                        dict(xy=[10,10],size=[2,4],angle=37)],
                components=[c,dict(c,uuid="two",models=[],side="bottom"),dict(c,dnp=True)]))
            g.Part.makeBox(1,1,1).exportStep(str(root/"real.step"))
            put("models.json",dict(raw="real.step"))
            put("options.json",dict(proxyHeightMm=2))
            result = g.build(root)
            self.assertEqual([o["kind"] for o in result["owners"]],["board","model","proxy"])
            self.assertEqual(result["components"][2]["status"],"excluded-dnp")
            for ext in ["brep","step"]:
                solids = g.Part.read(str(root/("geometry."+ext))).Solids
                self.assertEqual(len(solids),3)
                self.assertAlmostEqual(solids[0].Volume,2*(400-4-4-1.25*math.pi),places=6)
                self.assertAlmostEqual(solids[2].CenterOfMass.z,-3)


if __name__ == "__main__":
    unittest.main()
