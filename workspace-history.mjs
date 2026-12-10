export function createWorkspaceHistory(onChange, limit=80){
 const past=[],future=[];
 return {
  get canUndo(){return !!past.length;},
  get canRedo(){return !!future.length;},
  record({undo,redo,key}){
   const last=past.at(-1);
   if(key&&last?.key===key&&last.open)last.redo=redo;
   else {
    past.push({undo,redo,key,open:!!key});
    if(past.length>limit)past.shift();
   }
   future.length=0;
   onChange();
  },
  finish(){
   const last=past.at(-1);
   if(last)last.open=false;
  },
  undo(){
   if(!past.length)return;
   this.finish();
   const edit=past.at(-1);
   edit.undo();
   future.push(past.pop());
   onChange();
  },
  redo(){
   if(!future.length)return;
   const edit=future.at(-1);
   edit.redo();
   past.push(future.pop());
   onChange();
  },
  clear(){past.length=future.length=0;onChange();},
 };
}
