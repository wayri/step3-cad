"""STEP1 chrome and source-bound selection adapter for trusted portable WebView."""
import json
import re


def adapt(document, project_id, components=()):
    if not re.fullmatch(r'[0-9a-f]{32}', project_id):
        raise ValueError('Invalid KiCad project identity')
    script=r'''
<style>
html,body{font:12px/1.45 "Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--text)}
body>header,body>footer,body>main>aside{background:var(--panel);border-color:var(--line)}
body>header{min-height:44px;padding:6px 12px;gap:10px}body>header strong{font-size:12px}
button,input,select{font:inherit;color:var(--text);border-color:var(--line);border-radius:6px}
button{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:transparent}
button:hover,button[aria-selected=true]{background:var(--raised);color:var(--accent)}
input,select,th,.badge{background:var(--panel);color:var(--text)}
.step1-review-icon{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.65;stroke-linejoin:round;stroke-linecap:round;flex-shrink:0}
</style><script>
(()=>{'use strict';const projectId=PROJECT_ID,nativeComponents=NATIVE_COMPONENTS;let forwarded='';
for(const c of MANIFEST.components){const matches=nativeComponents.filter(n=>n.ref===c.reference);if(!c.boardUuid&&matches.length===1)c.boardUuid=matches[0].uuid;}
const originalFocus=focusComponent;
focusComponent=function(c){originalFocus(c);if(c.boardUuid){viewer.selectObject(c.boardUuid,{locate:true});forwarded=c.boardUuid;parent.postMessage({type:'step1:ecad-selection',projectId,uuid:c.boardUuid},'*');}};
const originalTab=openTab;
openTab=function(name){const path=name==='schematic'?MANIFEST.sheets[0]:name==='pcb'?BUNDLED.find(f=>/\.kicad_pcb$/i.test(f.path))?.path:null;if(path&&viewer.path!==path){return viewer.openFile(path).then(()=>originalTab(name)).catch(error=>{document.getElementById('status').textContent=error.message;});}return originalTab(name);};
const ids=item=>[item.uuid,item.id,item.parentUuid,item.parentId].filter(x=>typeof x==='string');
function componentFor(item){const keys=ids(item);let found=MANIFEST.components.find(c=>keys.includes(c.boardUuid)||(c.schematicUuids||[]).some(id=>keys.includes(id)));if(!found&&!keys.length){const matches=MANIFEST.components.filter(c=>c.reference===(item.reference||item.ref));if(matches.length===1)found=matches[0];}return found;}
function glyph(button,path){if(!button||typeof path!=='string'||path.length>4096)return;button.querySelector('.step1-review-icon')?.remove();const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),p=document.createElementNS(svg.namespaceURI,'path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.classList.add('step1-review-icon');p.setAttribute('d',path);svg.append(p);button.prepend(svg);}
window.addEventListener('message',event=>{if(event.source!==parent||event.data?.projectId!==projectId)return;const data=event.data;if(data.type==='step1:theme'&&['light','dark'].includes(data.theme)){viewer.setTheme(data.theme);document.documentElement.style.colorScheme=data.theme;for(const name of ['--bg','--panel','--chrome','--raised','--line','--ink','--muted','--accent'])if(typeof data.tokens?.[name]==='string'&&/^#[0-9a-fA-F]{3,8}$/.test(data.tokens[name]))document.documentElement.style.setProperty(name,data.tokens[name]);document.documentElement.style.setProperty('--text','var(--ink)');for(const [id,label,key] of [['toggle-props','Properties','info'],['toggle-sidebar','Sidebar','tree'],['about','About','info']]){const button=document.getElementById(id);if(button){button.textContent=label;glyph(button,data.icons?.[key]);}}}else if(data.type==='step1:select'&&typeof data.uuid==='string'){const c=MANIFEST.components.find(item=>item.boardUuid===data.uuid);if(c){forwarded=c.boardUuid;focusComponent(c);}}});
viewer.addEventListener('select',event=>{const c=componentFor(event.detail?.item||{});if(c?.boardUuid&&c.boardUuid!==forwarded){forwarded=c.boardUuid;parent.postMessage({type:'step1:ecad-selection',projectId,uuid:c.boardUuid},'*');}});
parent.postMessage({type:'step1:ecad-ready',projectId},'*');
})();</script>
'''.replace('PROJECT_ID',json.dumps(project_id)).replace('NATIVE_COMPONENTS',json.dumps(
        [{'ref':c.get('ref'), 'uuid':c.get('uuid')} for c in components], ensure_ascii=True).replace('<','\\u003c'))
    if '</body>' not in document:
        raise ValueError('KiCad review document is incomplete')
    # The viewer bundle includes HTML templates containing </body> literals.
    # Inject only at the actual document closing tag, after the bundle.
    head, tail = document.rsplit('</body>', 1)
    return (head + script + '</body>' + tail).encode('utf8')
