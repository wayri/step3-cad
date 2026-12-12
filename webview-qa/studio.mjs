export async function exerciseStudio() {
 const $=id=>document.getElementById(id);
 const field=name=>document.querySelector('[data-asm="'+name+'"]');
 const wait=async(test,label)=>{
  for(let i=0;i<100;i++){
   if(test())return;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error(label+' '+$('notice')?.textContent+' '+$('filename')?.textContent);
 };
 await wait(()=>$('landing-new')?.onclick,'Initialization');
 $('landing-new').click();
 $('new-project-name').value='Fixture';
 $('new-project-assembly').click();
 await wait(()=>$('filename').textContent==='Fixture','Create');
 document.querySelector('[data-asm-tab="transform"]').click();
 field('selected-part').value='0';
 field('selected-part').dispatchEvent(new Event('change'));
 field('part-name').value='Mount';
 field('rename-part').click();
 $('workspace-undo').click();
 if(field('part-name').value==='Mount')throw Error('Rename undo failed');
 $('workspace-redo').click();
 field('tx').value='12';
 field('rz').value='35';
 field('apply-xform').click();
 field('duplicate-part').click();
 if(field('tx').value!=='27'||field('rz').value!=='35')throw Error('Duplicate lost placement');
 const count=field('selected-part').options.length;
 let archive;
 const original=URL.createObjectURL;
 URL.createObjectURL=blob=>{archive=blob;return original.call(URL,blob);};
 HTMLAnchorElement.prototype.click=function(){};
 $('export-step1').click();
 await wait(()=>archive,'Download');
 window.confirm=()=>true;
 $('new-workspace').click();
 $('new-project-name').value='Blank design';
 $('new-project-empty').click();
 await wait(()=>$('quick-save').disabled,'Clear');
 field('add-prim').click();
 await wait(()=>$('filename').textContent==='Blank design'&&!$('quick-save').disabled,'First part');
 if($('edit-open-file').getAttribute('aria-pressed')!=='true')throw Error('Edit mode not active');
 const transfer=new DataTransfer();
 transfer.items.add(new File([archive],'Fixture.step3'));
 $('file').files=transfer.files;
 $('file').dispatchEvent(new Event('change'));
 await wait(()=>$('filename').textContent==='Fixture'&&!$('quick-save').disabled,'Reopen');
 if(field('selected-part').options.length!==count)throw Error('Component count changed');
 if(!field('selected-part').getClientRects().length)throw Error('Arrange is hidden');
 field('selected-part').value='0';
 field('selected-part').dispatchEvent(new Event('change'));
 const values=[field('part-name').value,field('tx').value,field('rz').value];
 if(values.join()!=='Mount,12,35')throw Error('Unexpected placement '+values);
 return {values,bytes:archive.size};
}
