import test from 'node:test';
import assert from 'node:assert/strict';
import {newer, latestRelease, installUpdates} from './updates.mjs';

test('Only newer numeric versions and stable official releases qualify',async()=>{
  assert.ok(newer('0.10.0','0.9.99'));
  assert.equal(newer('1.2.3','1.2.3.0'),false);
  assert.equal(newer('1.2.4-beta','1.2.3'),false);
  const fetcher = release => async (url,options) => {
    assert.equal(url,'https://api.github.com/repos/wayri/step3-cad/releases/latest');
    assert.equal(options.credentials,'omit');
    assert.equal(options.referrerPolicy,'no-referrer');
    return {ok:true,json:async()=>release};
  };
  assert.equal(await latestRelease(fetcher({tag_name:'v1.2.3'})),'1.2.3');
  await assert.rejects(latestRelease(fetcher({tag_name:'v1.2.3',prerelease:true})));
  await assert.rejects(latestRelease(fetcher({tag_name:'v1.2.3/../bad'})));
});

test('Store checks show pending update without reloading the design',async()=>{
  const fields = {};
  const $ = key => fields[key] ??= {classList:{add(){}}};
  let onUpdate;
  installUpdates($,{getManifest:()=>({version:'0.2.14'}),id:'cpbagpgkkonncpljllbpcboimhcjechj',
    requestUpdateCheck:async()=>({status:'no_update'}),
    onUpdateAvailable:{addListener:fn=>onUpdate=fn}},'chrome-extension:');
  await $('update-check').onclick();
  assert.match($('update-status').textContent,/no update/);
  onUpdate({version:'0.2.15'});
  assert.match($('update-status').textContent,/0.2.15 ready/);
  assert.ok($('update-choice').hidden);
});

test('Daily release checks are opt-in, cached and never follow arbitrary links',async t=>{
  const fields = {};
  const $ = key => fields[key] ??= {classList:{add(){}}};
  let tick, saved, count = 0;
  const previous = new Map();
  function stub(key,value) {
    previous.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
    Object.defineProperty(globalThis,key,{configurable:true,value});
  }
  t.after(()=>{
    for(const [key,desc] of previous) {
      if (desc) Object.defineProperty(globalThis,key,desc);
      else delete globalThis[key];
    }
  });
  stub('document',{hidden:false,addEventListener(){}});
  stub('localStorage',{getItem:()=>saved,setItem:(key,value)=>{saved=value;}});
  stub('setInterval',fn=>{tick=fn;});
  stub('fetch',async()=>{
    count++;
    return {ok:true,json:async()=>({tag_name:'v9.9.9',html_url:'https://example.invalid'})};
  });
  installUpdates($,null,'http:');
  await tick();
  assert.equal(count,0);
  $('update-auto').checked=true;
  $('update-auto').onchange();
  await new Promise(resolve=>setImmediate(resolve));
  await tick();
  assert.equal(count,1);
  assert.equal($('update-link').href,'https://github.com/wayri/step3-cad/releases/tag/v9.9.9');
  saved=JSON.stringify({enabled:true,time:Date.now()-86400001});
  await tick();
  assert.equal(count,2);
  $('update-auto').checked=false;
  $('update-auto').onchange();
  await tick();
  assert.equal(count,2);
});
