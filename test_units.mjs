import assert from 'node:assert/strict';
import {normalizeUnitSettings,getUnitSettings,setUnitSettings,fromCanonical,toCanonical,formatValue,unitLabel} from './units.mjs';
const defaults={length:'mm',angle:'deg',decimals:4,style:'trim',separator:'locale'};
assert.deepEqual(normalizeUnitSettings(null),defaults);
assert.deepEqual(normalizeUnitSettings({length:'bad',angle:'bad',decimals:99,style:'bad',separator:'bad'}),defaults);
for (const [length,scale] of [['mm',1],['cm',10],['m',1000],['in',25.4]]) {
 setUnitSettings({length,decimals:4});
 for (const [kind,factor] of [['length',scale],['area',scale**2],['volume',scale**3],['curvature',1/scale]]) {
  assert.ok(Math.abs(fromCanonical(factor,kind)-1)<1e-12);
  assert.ok(Math.abs(toCanonical(1,kind)-factor)<1e-12);
 }
}
setUnitSettings({angle:'rad'});assert.ok(Math.abs(fromCanonical(180,'angle')-Math.PI)<1e-12);assert.ok(Math.abs(toCanonical(Math.PI,'angle')-180)<1e-12);
assert.equal(unitLabel('area'),'in²');assert.match(formatValue(25.4,'length'),/1 in$/);
assert.equal(getUnitSettings().length,'in');
setUnitSettings({style:'fixed',separator:'comma',decimals:2});
assert.equal(formatValue(38.1,'length'),'1,50 in');
setUnitSettings({style:'trim',separator:'dot'});
assert.equal(formatValue(38.1,'length'),'1.5 in');
console.log('Unit conversions and invalid-settings fallback passed');
