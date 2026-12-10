export const finishes={
 'satin-metal':{label:'Satin metal',roughness:.34,metalness:.88,tint:null},
 'polished-metal':{label:'Polished metal',roughness:.13,metalness:.98,tint:null},
 'matte-polymer':{label:'Matte polymer',roughness:.83,metalness:0,tint:null},
 'gloss-painted':{label:'Gloss paint',roughness:.24,metalness:.05,tint:null},
};
export const defaultAppearance={roughness:.6,metalness:.08,tint:null};

export function withAppearance(part, fields){
 const appearance={...defaultAppearance,...part.appearance,...fields};
 return appearance.tint===null&&appearance.roughness===defaultAppearance.roughness&&
  appearance.metalness===defaultAppearance.metalness?null:appearance;
}

const fraction=value=>Number.isFinite(value)&&value>=0&&value<=1;
export function validAppearance(value){
 return !!value&&fraction(value.roughness)&&fraction(value.metalness)&&
  (value.tint===null||typeof value.tint==='string'&&/^#[\da-f]{6}$/i.test(value.tint));
}

export function studioReflection(THREE,renderer){
 const studio=new THREE.Scene();
 studio.background=new THREE.Color(0x9aabb7);
 const cards=[
  [[0,-8,4],12,6,0xfff2dd,1.5],
  [[0,1,8],10,10,0xffffff,1.55],
  [[7,5,1],3,8,0xbaceff,2],
  [[-7,1,0],3,6,0x3b4959,.35],
 ];
 for(const [position,width,height,color,strength] of cards){
  const material=new THREE.MeshBasicMaterial({color,toneMapped:false});
  material.color.multiplyScalar(strength);
  const card=new THREE.Mesh(new THREE.PlaneGeometry(width,height),material);
  card.position.set(...position);
  card.lookAt(0,0,0);
  studio.add(card);
 }
 const generator=new THREE.PMREMGenerator(renderer);
 try{return generator.fromScene(studio,.04);}
 finally{
  generator.dispose();
  for(const card of studio.children){card.geometry.dispose();card.material.dispose();}
 }
}
