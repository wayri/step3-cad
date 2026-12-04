export const materials=[['Custom density',null],['Aluminum · typical',2700],['Steel · typical',7850],['Stainless steel · typical',8000],['Copper · typical',8960],['Titanium · typical',4430],['ABS · typical',1040]];
export function partMass(part){
 const override=part.materialOverride,imported=Object.hasOwn(part,'cadMaterial')?(part.cadMaterial||{}):(part.material||{});
 const density=override?override.densityKgM3:imported.densityKgM3;
 const volume=part.stats?.volume;
 const validDensity=typeof density==='number'&&Number.isFinite(density)&&density>0;
 const validVolume=typeof volume==='number'&&Number.isFinite(volume)&&volume>=0;
 return {material:override?.name||imported.name||null,densityKgM3:validDensity?density:null,volumeMm3:validVolume?volume:null,massKg:validDensity&&validVolume?volume*density/1e9:null,source:override?'Assigned in step1':imported.provenance||'Imported metadata',estimated:!part.stats?.exact};
}
export function assemblyMass(parts){const values=parts.map(partMass),known=values.filter(v=>v.massKg!==null);return {massKg:known.reduce((sum,v)=>sum+v.massKg,0),complete:known.length===parts.length&&parts.length>0,known:known.length,missing:parts.length-known.length,estimated:known.some(v=>v.estimated)};}
export function assignDensity(parts,{name,densityKgM3}){if(!Number.isFinite(densityKgM3)||densityKgM3<=0||densityKgM3>1e6)throw Error('Enter a density greater than zero and no more than 1,000,000 kg/m³.');for(const part of parts)part.materialOverride={name:String(name||'Custom material').slice(0,160),densityKgM3};}
