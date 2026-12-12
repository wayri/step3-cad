// Version 1 uses two uncompressed ZIP members so it needs no archive runtime.
export const MAX_STEP_PROJECT_SOURCE=1024*1024*1024;
const manifestLimit=4*1024*1024, encoder=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true});
const names=['manifest.json','assembly.step'];
const changeError=()=>Error('Invalid or unsupported inspection project archive.');
const crcTable=Uint32Array.from({length:256},(_,value)=>{
 for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);
 return value;
});
function crc(bytes){
 let value=0xffffffff;
 for(const byte of bytes)value=(value>>>8)^crcTable[(value^byte)&255];
 return (value^0xffffffff)>>>0;
}
async function hash(bytes){
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
}
function assemblyName(name){
 return typeof name==='string'&&name.length<=220&&!/[\/\\\p{Cc}]/u.test(name)&&/\.st(e)?p$/i.test(name);
}
function zipHeaders(name,size,checksum,offset){
 const local=new Uint8Array(30+name.length),header=new DataView(local.buffer);
 header.setUint32(0,0x04034b50,true);
 header.setUint16(4,20,true);
 header.setUint16(12,0x21,true); // ZIP's first valid date, 1980-01-01.
 header.setUint32(14,checksum,true);
 header.setUint32(18,size,true);
 header.setUint32(22,size,true);
 header.setUint16(26,name.length,true);
 local.set(name,30);
 const central=new Uint8Array(46+name.length),directory=new DataView(central.buffer);
 directory.setUint32(0,0x02014b50,true);
 directory.setUint16(4,20,true);
 central.set(local.subarray(4,30),6);
 directory.setUint32(42,offset,true);
 central.set(name,46);
 return {local,central};
}
function zipEnd(offset,length){
 const bytes=new Uint8Array(22),end=new DataView(bytes.buffer);
 end.setUint32(0,0x06054b50,true);
 end.setUint16(8,names.length,true);
 end.setUint16(10,names.length,true);
 end.setUint32(12,length,true);
 end.setUint32(16,offset,true);
 return bytes;
}
function equals(a,b){return a.length===b.length&&a.every((byte,i)=>byte===b[i]);}

export async function writeStepProject(file,view){
 if(!assemblyName(file.name)||!file.size||file.size>MAX_STEP_PROJECT_SOURCE){
  throw Error('Save a STEP assembly up to 1 GiB to create a portable project.');
 }
 const source=new Uint8Array(await file.arrayBuffer());
 const manifest=encoder.encode(JSON.stringify({
  format:'STEP3',version:1,units:'mm',source:{name:file.name,member:names[1],sha256:await hash(source)},view,
 }));
 if(manifest.length>manifestLimit)throw Error(view.studio?'Design and review data exceed 4 MiB. Simplify the geometry or remove a review view.':'Review metadata exceeds 4 MiB. Remove a saved view or simplify its markup.');
 const entries=[],central=[];
 let offset=0;
 [manifest,source].forEach((data,index)=>{
  const headers=zipHeaders(encoder.encode(names[index]),data.length,crc(data),offset);
  entries.push(headers.local,data);
  central.push(headers.central);
  offset+=headers.local.length+data.length;
 });
 const length=central.reduce((sum,bytes)=>sum+bytes.length,0);
 return new Blob([...entries,...central,zipEnd(offset,length)],{type:'application/zip'});
}

export async function readStepProject(file){
 if(file.size>MAX_STEP_PROJECT_SOURCE+manifestLimit+1024)throw Error('Inspection project exceeds the archive size limit.');
 const bytes=new Uint8Array(await file.arrayBuffer()),data=new DataView(bytes.buffer);
 let offset=0;
 const central=[];
 const members=names.map((entry,index)=>{
  const name=encoder.encode(entry),start=offset;
  if(start+30+name.length>bytes.length)throw changeError();
  const size=data.getUint32(start+22,true);
  if(!size||size>(index===0?manifestLimit:MAX_STEP_PROJECT_SOURCE))throw changeError();
  const checksum=data.getUint32(start+14,true),headers=zipHeaders(name,size,checksum,start);
  offset+=headers.local.length+size;
  if(offset>bytes.length||!equals(headers.local,bytes.subarray(start,start+headers.local.length)))throw changeError();
  const member=bytes.subarray(start+headers.local.length,offset);
  if(crc(member)!==checksum)throw Error('Inspection project has a damaged archive member.');
  central.push(headers.central);
  return member;
 });
 const directoryOffset=offset;
 for(const header of central){
  if(!equals(header,bytes.subarray(offset,offset+header.length)))throw changeError();
  offset+=header.length;
 }
 if(!equals(zipEnd(directoryOffset,offset-directoryOffset),bytes.subarray(offset)))throw changeError();
 let manifest;
 try{manifest=JSON.parse(decoder.decode(members[0]));}catch{throw changeError();}
 if(!['STEP3','STEP1'].includes(manifest?.format)||manifest.version!==1||manifest.units!=='mm'||
    manifest.source?.member!==names[1]||!assemblyName(manifest.source.name))throw changeError();
 if(manifest.source.sha256!==await hash(members[1]))throw Error('Inspection project source does not match its saved digest.');
 return {file:new File([members[1]],manifest.source.name,{type:'application/step'}),view:manifest.view};
}
