import math
import unittest
import FreeCAD as App
import Part
from ecad_mechanical import analyze, placement
V=App.Vector

class Mechanical(unittest.TestCase):
    def fixture(self,status='loaded'):
        board=Part.makeBox(10,10,1,V(5,5,0))
        enclosure=Part.makeBox(20,20,6,V(0,0,-3)).cut(Part.makeBox(16,16,6,V(2,2,-1))).Solids[0]
        owners={'owners':[{'kind':'board','ref':'PCB','uuid':None}], 'components':[{'ref':'U1','uuid':'u1','status':status}]}
        return board,enclosure,owners

    def test_native_cavity_gap_and_common_volume(self):
        a,b,owners=self.fixture()
        result=analyze([a],[b],owners)
        self.assertTrue(result['complete'])
        self.assertTrue(result['fullAssemblyClear'])
        self.assertAlmostEqual(result['minimumGap']['distance'],1)
        a.translate(V(0,0,-1.5))
        result=analyze([a],[b],owners)
        self.assertFalse(result['coveredGeometryClear'])
        self.assertAlmostEqual(result['interferences'][0]['commonVolumeMm3'],50)

    def test_missing_models_and_outside_enclosure_never_grant_whole_assembly_pass(self):
        a,b,owners=self.fixture('partial')
        result=analyze([a],[b],owners)
        self.assertTrue(result['coveredGeometryClear'])
        self.assertFalse(result['fullAssemblyClear'])
        self.assertEqual(result['coverage']['missingOrProxy'][0]['ref'],'U1')
        owners['components'][0]['status']='loaded';a.translate(V(100,0,0))
        result=analyze([a],[b],owners)
        self.assertFalse(result['envelopeScreen']['insideBounds'])
        self.assertFalse(result['fullAssemblyClear'])

    def test_partial_budget_and_invalid_geometry(self):
        a,b,owners=self.fixture()
        result=analyze([a],[b],owners,max_pairs=0)
        self.assertEqual(result['state'],'partial')
        self.assertFalse(result['coveredGeometryClear'])
        with self.assertRaises(ValueError):analyze([], [b], {'owners':[]})
        with self.assertRaises(ValueError):analyze([Part.makePlane(1,1)],[b],owners)

    def test_placement_signed_yaw_and_rejects_invalid_values(self):
        value={'translation':[1,2,3],'rotation':{'axis':[0,0,1],'angleDegrees':90}}
        point=placement(value).multVec(V(1,0,0))
        self.assertAlmostEqual(point.x,1);self.assertAlmostEqual(point.y,3);self.assertAlmostEqual(point.z,3)
        for angle in [math.nan,math.inf,361]:
            value['rotation']['angleDegrees']=angle
            with self.assertRaises(ValueError):placement(value)

if __name__=='__main__':unittest.main()
