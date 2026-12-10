const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({
 '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
})[char]);

export function reviewImage(canvas){
 const factor=Math.min(1,1800/Math.max(canvas.width,canvas.height));
 if(factor===1)return canvas.toDataURL('image/jpeg',.91);
 const output=document.createElement('canvas');
 output.width=Math.max(1,Math.round(canvas.width*factor));
 output.height=Math.max(1,Math.round(canvas.height*factor));
 output.getContext('2d').drawImage(canvas,0,0,output.width,output.height);
 return output.toDataURL('image/jpeg',.91);
}

export function reviewReport(model,pages){
 if(!pages.length)throw Error('Save a review view first.');
 const title=escapeHtml(model||'CAD review');
 const list=pages.map(({name},i)=>`<li><a href="#view-${i+1}">${escapeHtml(name)}</a></li>`).join('');
 const views=pages.map(({name,image,annotations=[]},i)=>{
  if(!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image))throw Error('Could not render the review view.');
  const labels=annotations.filter(mark=>mark.kind==='text').map(mark=>`<li>${escapeHtml(mark.text)}</li>`).join('');
  return `<article id="view-${i+1}"><h2>${escapeHtml(name)}</h2>
 <img src="${image}" alt="CAD model with review markup">${labels?`<ul>${labels}</ul>`:''}</article>`;
 }).join('');
 return new Blob([`<!doctype html><html lang="en"><meta charset="utf-8">
 <meta name="viewport" content="width=device-width, initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
 <title>${title} · CAD review</title>
 <style>
 body{margin:0;background:#f1f4f8;color:#182638;font:16px/1.5 system-ui,sans-serif}
 main{max-width:1100px;margin:auto;padding:clamp(16px,4vw,48px)}
 h1,h2{margin:0 0 .55em}h2{font-size:1.25rem}
 nav{margin-bottom:28px}nav ol{display:flex;flex-wrap:wrap;gap:.5em 2em}
 a{color:#164f9d}article{margin:0 0 24px;background:white;border:1px solid #ced7e4;border-radius:8px;padding:16px}
 img{display:block;width:100%;height:auto;border-radius:4px}
 @media print{body{background:white}main{padding:0}nav{display:none}article{border:0;padding:0;break-inside:avoid}article+article{break-before:page}img{max-height:70vh;object-fit:contain}}
 </style>
 <main><h1>${title}</h1><nav aria-label="Review views"><ol>${list}</ol></nav>${views}</main></html>`],{type:'text/html;charset=utf-8'});
}
