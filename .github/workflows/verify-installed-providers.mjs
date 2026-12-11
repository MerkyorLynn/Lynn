import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const evidence = process.argv[2];
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lynn-issue80-gui-'));
const profile = path.join(tmp,'data');
const prefs = path.join(profile, 'user', 'preferences.json');
await fs.mkdir(path.dirname(prefs), {recursive:true});
await fs.writeFile(prefs, JSON.stringify({setupComplete:true, locale:'en', homeFolder:path.join(tmp,'workspace')}));
const net = createServer();
net.listen(0,'127.0.0.1');
await once(net,'listening');
const port = net.address().port;
await new Promise(resolve=>net.close(resolve));
const electron = process.env.LYNN_PACKAGED_APP_BIN;
assert(electron, 'Missing the installed Lynn executable');
const log = await fs.open(path.join(evidence,'issue80-electron.log'),'w');
const child = spawn(electron,['--remote-debugging-port='+port],{
  cwd: path.dirname(electron),
  env:{...process.env,LYNN_HOME:profile,LYNN_UI_HEADLESS:'1',LYNN_UI_NO_FRONT:'1',LYNN_LOCAL_MODEL_AUTO_START:'0'},
  stdio:['ignore',log.fd,log.fd]
});
console.log('electron_pid='+child.pid);
const sockets = [];
function poll(fn,timeout=45000) {
  return (async()=>{const deadline=Date.now()+timeout; let error;
    do {try{const v=await fn(); if(v)return v;}catch(e){error=e;}
      if(child.exitCode!==null)throw new Error('Electron exited '+child.exitCode);
      await delay(200);
    }while(Date.now()<deadline);
    throw new Error('Condition timed out'+(error?' '+error.message:''));
  })();
}
async function session(screen) {
  const item=await poll(async()=>{
    const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1000)});
    const pages=await response.json();
    return pages.find(p=>p.type==='page' && p.url.includes('/'+screen+'.html'));
  });
  const ws = new WebSocket(item.webSocketDebuggerUrl);
  sockets.push(ws);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  const pending=new Map(); let counter=0;
  ws.addEventListener('message',(e)=>{const v=JSON.parse(e.data);const callbacks=pending.get(v.id);if(!callbacks)return;pending.delete(v.id);if(v.error)callbacks.reject(new Error(v.error.message));else callbacks.resolve(v.result);});
  function call(method,params={}) {
    const id=++counter;
    return new Promise((resolve,reject)=>{
      const fail=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout '+method));},10000);
      pending.set(id,{resolve:(v)=>{clearTimeout(fail);resolve(v);},reject:(e)=>{clearTimeout(fail);reject(e);}});
      ws.send(JSON.stringify({id,method,params}));
    });
  }
  const evaluate=async expression=>{
    const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
    return result.result.value;
  };
  return {call,evaluate};
}
try {
  const main = await session('index');
  await poll(()=>main.evaluate("document.documentElement.lang === 'en' && window.t('settings.title') === 'Settings'"));
  await main.evaluate("window.platform.openSettings({tab:'providers',providerId:'brain'})");
  const settings=await session('settings');
  await settings.call('Emulation.setDeviceMetricsOverride',{width:1480,height:980,deviceScaleFactor:1,mobile:false});
  const text=await poll(()=>settings.evaluate("document.body.innerText.includes('Model request timeouts') && document.body.innerText.includes('Default model') && document.body.innerText.includes('DashScope Coding Plan') ? document.body.innerText : null"));
  for(const s of ['Model request timeouts','Default model','DashScope Coding Plan']) assert(text.includes(s),s);
  assert(!/settings\.providers\.[a-zA-Z]|[\u4e00-\u9fff]/u.test(text),text.split('\n').filter(x=>/settings\.providers\.|[\u4e00-\u9fff]/u.test(x)).slice(0,12).join(' | '));
  const frame=await settings.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await fs.writeFile(path.join(evidence,'issue80-providers-en.png'),Buffer.from(frame.data,'base64'));
  console.log('PASS cold-start Providers matches reported surface and contains no Chinese or raw provider keys');
  await main.evaluate("window.platform.openSettings({tab:'interface'})");
  await poll(()=>settings.evaluate("!!document.querySelector('[data-tab=interface]')"));
  async function choose(current,next,expectedLang) {
    await poll(()=>settings.evaluate(`(() => { const b = [...document.querySelectorAll('[data-tab=interface] button[aria-haspopup=listbox]')].find(x => x.firstElementChild.textContent.trim()===${JSON.stringify(current)}); if (!b || b.disabled) return false; b.click(); return true; })()`));
    await poll(()=>settings.evaluate(`(() => { const option=[...document.querySelectorAll('[role=option]')].find(x=>x.textContent.trim()===${JSON.stringify(next)});if(!option)return false;option.click();return true;})()`));
    await poll(()=>settings.evaluate(`document.documentElement.lang===${JSON.stringify(expectedLang)}`));
    await poll(()=>main.evaluate(`document.documentElement.lang===${JSON.stringify(expectedLang)}`));
  }
  await choose('English','简体中文','zh-CN');
  assert.equal(JSON.parse(await fs.readFile(prefs,'utf8')).locale,'zh-CN');
  await choose('简体中文','English','en');
  assert.equal(JSON.parse(await fs.readFile(prefs,'utf8')).locale,'en');
  const agent = await fs.readFile(path.join(profile,'agents','lynn','identity.md'),'utf8');
  assert(!/[\u4e00-\u9fff]/u.test(agent),'the saved English locale seeds English identity');
  console.log('PASS settings switch English → Chinese → English, both windows and persisted preference');
} finally {
  for (const ws of sockets) ws.close();
  if (child.exitCode===null) {
    child.kill('SIGTERM');
    await Promise.race([once(child,'exit'),delay(2500)]);
    if(child.exitCode===null)child.kill('SIGKILL');
  }
  await log.close();
}

