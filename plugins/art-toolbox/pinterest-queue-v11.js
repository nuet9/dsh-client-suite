import {assertBrowserSuccess} from './browser-dispatch-v1.js';
import {buildContactSheet,fetchImageBuffer,upgradePinterestOriginalUrl,upgradePinterestThumbUrl} from './reference-contact-sheet-v1.js';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import path from 'node:path';
// All website writes use ordinary Playwright UI clicks; no Pinterest API endpoints.
export const queueParameters={type:'object',additionalProperties:false,required:['action'],properties:{action:{type:'string',enum:['begin','resume','create','bind','search','similar','enqueue','drain','export_local','status','finish','close']},queueId:{type:'string',description:'Shared queue identifier returned by begin. Give this to the three research agents.'},jobId:{type:'string',description:'begin/resume: toolbox task ID and recovery directory. resume explicitly starts another authorized ten-minute round from persisted pending candidates; requires queueId and original owner.'},profileUrl:{type:'string',description:'create: authorized Pinterest profile URL; creates one public board, binds it and skips empty-board baseline.'},auto:{type:'boolean',description:'drain: true enables owner-authorized continuous saving until cutoff; false pauses it.'},boardUrl:{type:'string',description:'begin/bind: authorized destination board. Omit in begin to start research immediately; owner binds before saving.'},boardName:{type:'string',description:'begin: exact displayed destination board name.'},section:{type:'string',description:'begin: existing section name; omit to save to the board root.'},startedAt:{type:'string',description:'begin/resume (optional): omit by default so the queue automatically starts timing at call time (now + 600s). Never run shell commands just to fetch a timestamp; if an omitted, malformed, or stale startedAt is passed on begin/resume, the queue clamps/falls back to now.'},query:{type:'string',description:'search: ONLY browser entry for researchers. Returns sourceId, visible candidates, numbered contactSheet (prefer viewing this with read_image) and screenshot fallback. Never call Playwright or tabs directly.'},pinId:{type:'string',pattern:'^[0-9]+$',description:'similar: seed Pinterest pinId to open its "More like this" visual-similar feed (visual expansion from a strong seed pin).'},sourceId:{type:'string',description:'search/similar: existing queue source to scroll, without reloading it.'},scroll:{type:'boolean',description:'search/similar: scroll an existing source down one viewport.'},minWidth:{type:'integer',minimum:0,maximum:2000,description:'search/similar: filter out tiny low-res cards whose naturalWidth < minWidth (default 200).'},category:{type:'string',description:'export_local: optional subfolder label when exporting reviewed candidates locally as a fallback.'},items:{type:'array',maxItems:25,items:{type:'object',additionalProperties:false,required:['pinId','reviewed','reason'],properties:{pinId:{type:'string',pattern:'^[0-9]+$'},reviewed:{type:'boolean',description:'Must be true after actually viewing the numbered contactSheet or source screenshot.'},reason:{type:'string',description:'One concrete useful visible feature.'},category:{type:'string',maxLength:60,description:'Optional grouping/section tag for local fallback export.'}}}},limit:{type:'integer',minimum:1,maximum:5,description:'drain: max queued cards per short batch; default 3.'}}};
export function parseBrowserResult(value){
 assertBrowserSuccess(value);let found;
 function walk(v){if(found!==undefined)return;if(typeof v==='string'){if(v.includes('### Result\n')){const t=v.split('### Result\n')[1].split('\n###')[0];try{found=JSON.parse(t);return;}catch{}}let o;try{o=JSON.parse(v);}catch{}if(o&&typeof o==='object')walk(o);return;}if(v&&typeof v==='object'){assertBrowserSuccess(v);for(const x of Object.values(v))walk(x);}}
 walk(value);if(found===undefined)throw Error('Browser returned no parsed result');return found;
}
export async function browserOperation(page,a){
 const context=page.context();
 // Keep Playwright Page objects outside the document: window.name is reset by cross-site navigation.
 const registryKey=Symbol.for('dsh.art-toolbox.pages.v1');
 // MCP creates a fresh VM per call. Store refs on the host BrowserContext, never VM globalThis.
 let pages=context[registryKey];if(!pages){pages=new Map();context[registryKey]=pages;}
 for(const [name,p] of pages)if(p.isClosed())pages.delete(name);
 async function owned(name,create=false){
  let p=pages.get(name);if(p&&!p.isClosed())return p;
  if(!create)return null;
  const group=a.pageGroup?'atb-'+a.pageGroup+'-':null;
   const groupSize=group?[...pages.keys()].filter(k=>k.startsWith(group)).length:pages.size;
   if(groupSize>=5)throw Error('ATB_PAGE_BUDGET: Toolbox page limit reached (5 per task); close this round before opening another page');
   if((a.action==='search'||a.action==='similar')&&pages.size>=29)throw Error('ATB_PAGE_BUDGET: Toolbox search page budget reached (29); one slot is reserved for saving and finalization');
   if(pages.size>=30)throw Error('ATB_PAGE_BUDGET: Toolbox shared page budget reached (30); finish an active task first');
  p=await context.newPage();pages.set(name,p);return p;
 }
 const now=()=>Date.now();const remaining=()=>a.deadline-now();
 if(a.action==='create'){
  const p=await owned(a.pageName,true);p.setDefaultTimeout(5000);let created=false;
  try{await p.goto(a.profileUrl,{waitUntil:'domcontentloaded',timeout:10000});
   const createBtn=p.locator('[data-test-id="add-pin-or-board-button"], [data-test-id="create-board-button"], button[aria-label="创建 Pin 图或图板"], button[aria-label="Create Pin or board"], button[aria-label="创建"], button[aria-label="Create"]').first();
   if(await createBtn.count())await createBtn.click({timeout:5000});
   else await p.getByRole('button',{name:/创建\s*Pin\s*图或图板|Create\s*Pin\s*or\s*board|创建图板|Create\s*board/i}).first().click({timeout:5000});
   const boardMenu=p.locator('[data-test-id="create-board-menu-item"], [role="menuitem"]').filter({hasText:/^图板$|^Board$|创建图板|Create board/i}).first();
   if(await boardMenu.count())await boardMenu.click({timeout:4000});
   else await p.getByRole('menuitem',{name:/^图板$|^Board$/i}).first().click({timeout:4000});
   const nameInput=p.locator('#board-name, input[name="boardName"], [role="dialog"] input[type="text"]').first();
   await nameInput.waitFor({state:'visible',timeout:5000});
   await nameInput.fill(a.boardName);
   const secret=p.getByRole('checkbox');if(await secret.count()===1&&await secret.isChecked())await secret.uncheck();
   await p.getByRole('dialog').getByRole('button',{name:/^创建$|^Create$/i}).first().click({timeout:5000});created=true;
   const done=p.getByRole('dialog').getByRole('button',{name:/^完成$|^Done$/i});if(await done.count())await done.first().click({timeout:3000}).catch(()=>{});
   await p.waitForURL(u=>u.pathname.split('/').filter(Boolean).length===2,{timeout:8000});
   return {boardUrl:p.url(),boardName:a.boardName,created:true};
  }catch(e){throw Error((created?'Board may already exist; inspect before retry. ':'')+String(e));}finally{await p.close();}
 }
 if(a.action==='baseline'){
  const p=await owned(a.pageName,true);p.setDefaultTimeout(4000);const signatures=new Set(),pinIds=new Set();let visited=0;const baselineStart=Date.now();
  try{
   await p.goto(a.boardUrl,{waitUntil:'domcontentloaded',timeout:8000});await p.getByText(a.boardName,{exact:true}).first().waitFor({timeout:5000});
   await p.locator('h2').first().waitFor({timeout:4000}).catch(()=>{});
   const urls=await p.locator('a[href]').evaluateAll((es,base)=>[...new Set(es.map(e=>e.href).filter(h=>h.startsWith(base)&&h!==base&&new URL(h).pathname.slice(new URL(base).pathname.length).split('/').filter(Boolean).length===1))],a.boardUrl);
   for(const url of [...new Set([...(a.section?[a.boardUrl+encodeURIComponent(a.section)+'/']:[]),a.boardUrl,...urls.slice(0,6)])]){
    if(remaining()<30000||Date.now()-baselineStart>30000)break;if(p.url()!==url)await p.goto(url,{waitUntil:'commit',timeout:6000});
    await p.locator('[data-test-id=pin] img').first().waitFor({timeout:6000}).catch(()=>{});
    for(let i=0;i<4;i++){const cards=await p.locator('[data-test-id=pin]').evaluateAll(es=>es.map(e=>({id:e.getAttribute('data-test-pin-id'),sig:e.querySelector('[data-test-image-signature]')?.getAttribute('data-test-image-signature')})));for(const c of cards){if(c.sig)signatures.add(c.sig);if(c.id)pinIds.add(c.id);}if(i<3){await p.mouse.wheel(0,650);await p.waitForTimeout(400);}}
    visited++;
   }
   return {signatures:[...signatures],pinIds:[...pinIds],visitedPages:visited,scope:'Target section first, then board root and up to six sections; four viewports per page, 30-second read budget'};
  }finally{await p.close();}
 }
 if(a.action==='search'||a.action==='similar'){
  if(remaining()<120000)return {stopped:true,reason:'Search cutoff reached'};
  const p=await owned(a.pageName,true);p.setDefaultTimeout(8000);
  if(a.url)await p.goto(a.url,{waitUntil:'commit',timeout:Math.min(10000,remaining()-30000)});
  if(a.action==='similar'&&!a.scroll){
   // Scroll below the primary pin card so the "More like this" masonry feed enters the viewport.
   const viewportHeight=await p.evaluate(()=>innerHeight).catch(()=>720);
   await p.mouse.wheel(0,Math.max(520,Math.round(viewportHeight*0.85)));
  }
  if(a.scroll){const viewportHeight=await p.evaluate(()=>innerHeight);await p.mouse.wheel(0,Math.max(400,Math.round(viewportHeight*0.75)));}
  const readyTimeout=Math.max(1000,Math.min(20000,remaining()-20000));
   let pageReady=true;
   try{await p.waitForFunction(()=>{const visible=[...document.querySelectorAll('[data-test-id=pin]')].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>120&&r.top<innerHeight&&r.width>0}).map(e=>e.querySelector('img')).filter(Boolean);return visible.length>0&&visible.every(img=>img.complete);},{},{timeout:readyTimeout});}
   catch(error){if(error?.name!=='TimeoutError')throw error;pageReady=false;}
  await p.screenshot({path:a.screenshot,timeout:Math.min(8000,remaining()-10000)});
  const seedPinId=a.seedPinId||null;
  const cards=await p.locator('[data-test-id=pin]').evaluateAll((es,seed)=>es.filter(e=>{const r=e.getBoundingClientRect();return r.bottom>120&&r.top<innerHeight&&r.width>0}).map(e=>{const img=e.querySelector('img');return {pinId:e.getAttribute('data-test-pin-id'),pinUrl:e.querySelector('a[href*="/pin/"]')?.href,imageUrl:img?.src,alt:(img?.alt||'').slice(0,120),naturalWidth:img?.naturalWidth||0,naturalHeight:img?.naturalHeight||0,imageLoaded:!!img?.complete&&img.naturalWidth>0,signature:e.querySelector('[data-test-image-signature]')?.getAttribute('data-test-image-signature')}}).filter(x=>x.pinId&&x.pinId!==seed&&x.imageUrl&&x.imageLoaded),seedPinId);
  return {cards,screenshot:a.screenshot,pageReady:pageReady&&cards.length>0,loadedVisiblePinCount:cards.length,readiness:!pageReady?'timed out waiting for visible pin images':cards.length?'visible pin images settled':'visible pins have no loaded images'};
 }
 if(a.action==='drain'){
  const results=[];const batchStart=now();const budget=ms=>Math.max(1,Math.min(ms,remaining()-25000,45000-(now()-batchStart)));const p=await owned(a.pageName,true);p.setDefaultTimeout(3500);
  // Block heavy unrelated media/fonts on pin detail pages to cut navigation latency 2-3x while keeping DOM & save UI intact.
  let routed=false;
  if(typeof p.route==='function'){
   try{await p.route('**/*',route=>{const type=route.request().resourceType();if(['image','media','font'].includes(type))return route.abort();return route.continue();});routed=true;}catch{}
  }
  try{for(const item of a.items){
   if(remaining()<30000||now()-batchStart>35000)break;
   const t=now();let clicked=false,stage='navigate',saved=false,lastErr=null;
   for(let retry=0;retry<2&&!saved;retry++){
    clicked=false;stage='navigate';
    try{
     // A dedicated detail page makes saving independent of virtualized search cards and scrolling.
     await p.goto('https://www.pinterest.com/pin/'+item.pinId+'/',{waitUntil:'domcontentloaded',timeout:budget(10000)});
     stage='destination';const picker=p.locator('[data-test-id=PinBetterSaveDropdown]').first();
     await picker.waitFor({state:'visible',timeout:budget(5000)});
     // Pinterest renders a clickable placeholder before board data is ready. Wait on data, not a fixed sleep.
     await p.waitForFunction(()=>{const e=document.querySelector('[data-test-id=PinBetterSaveDropdown]');return e&&e.textContent.trim()&&!/^[.…]+$/.test(e.textContent.trim());},{},{timeout:budget(8000)});
     const dialog=p.getByRole('dialog').last();
     const input=dialog.locator('input[aria-label="通过你的图板搜索"],input[aria-label="Search through your boards"]');
     for(let attempt=0;attempt<2;attempt++){
      await picker.click({timeout:budget(3000)});
      try{await input.waitFor({state:'visible',timeout:budget(5000)});break;}
      catch(e){if(attempt===1)throw e;await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden',timeout:budget(2000)});}
     }
     await input.fill(a.boardName,{timeout:budget(3000)});
     const choice=dialog.getByText(a.boardName,{exact:true});await choice.waitFor({state:'visible',timeout:budget(5000)});
     if(await choice.count()!==1)throw Error('Ambiguous destination; no save attempted');
     // Conservatively mark the write attempt BEFORE the click. Never replay an uncertain save.
     stage='select-board';if(!a.section)clicked=true;await choice.click({timeout:budget(3000)});
     if(a.section){const section=dialog.getByText(a.section,{exact:true});await section.waitFor({state:'visible',timeout:budget(3000)});if(await section.count()!==1)throw Error('Ambiguous section');stage='select-section';clicked=true;await section.click({timeout:budget(3000)});}
     stage='verify';await dialog.waitFor({state:'hidden',timeout:budget(3500)});
     await p.getByRole('button',{name:/已收藏的 Pin 图|Saved Pin/}).first().waitFor({state:'visible',timeout:budget(3500)});
     results.push({pinId:item.pinId,status:'verified',destinationSelected:a.section||a.boardName,elapsedMs:now()-t,sourceUrl:p.url()});
     saved=true;
    }catch(e){
     lastErr=e;
     await p.keyboard.press('Escape').catch(()=>{});
     // Only retry when writeAttempted===false (navigation/dropdown timeout) and enough budget remains.
     if(clicked||retry===1||remaining()<35000||now()-batchStart>28000){
      const diagnostic=await p.evaluate(()=>({url:location.href,visibility:document.visibilityState,dialogs:[...document.querySelectorAll('[role=dialog]')].map(e=>e.textContent?.slice(0,200))})).catch(()=>null);
      results.push({pinId:item.pinId,status:clicked?'unverified':'skipped',writeAttempted:clicked,stage,diagnostic,elapsedMs:now()-t,reason:String(lastErr).slice(0,1800)});
      break;
     }
    }
   }
  }
  return {results,elapsedMs:now()-batchStart};}finally{if(routed&&typeof p.unroute==='function')await p.unroute('**/*').catch(()=>{});await p.close();pages.delete(a.pageName);}
 }
 if(a.action==='finish'){
  const p=await owned(a.pageName,true);try{p.setDefaultTimeout(4000);await p.goto(a.boardUrl,{waitUntil:'domcontentloaded',timeout:8000});
  await p.locator('a[href*="/pin/"] img').first().waitFor({timeout:4000}).catch(()=>{});
  await p.screenshot({path:a.screenshot,timeout:4000});return {url:p.url(),text:(await p.locator('body').innerText()).slice(0,1600),screenshot:a.screenshot};}finally{await p.close();pages.delete(a.pageName);}
 }
 if(a.action==='close'){
  let closed=0;for(const name of a.pageNames){const p=pages.get(name);if(p){await p.close().catch(()=>{});pages.delete(name);closed++;}}return {closed};
 }
 throw Error('Unknown browser operation');
}

function safeFolderSegment(text,fallback='00_未分组'){
 const cleaned=String(text||'').trim().replace(/[<>:"/\\|?*\x00-\x1f]+/g,'_').replace(/\.+$/,'').slice(0,48);
 return cleaned||fallback;
}

function resolveRoundStart(raw,now){
 if(raw===undefined||raw===null||String(raw).trim()==='')return now;
 const parsed=Date.parse(String(raw));
 if(!Number.isFinite(parsed)||parsed>now+1000||parsed+600000<=now)return now;
 return parsed;
}

export function queueService({callBrowser,browserStatus,mkdir:mkdirFn=mkdir,outputDir,authorizeReader=async()=>false,clock=Date.now,uuid=()=>crypto.randomUUID(),setTimer=setTimeout,clearTimer=clearTimeout,storage={readFile,writeFile,rename},contactSheetBuilder=buildContactSheet,imageFetcher=fetchImageBuffer}){
 const queues=new Map();let disposed=false,lifecycle=Promise.resolve();let writer=Promise.resolve(),browserTail=Promise.resolve();
 const exclusiveBrowser=fn=>{const p=browserTail.then(()=>{if(disposed)throw Error('Toolbox service stopped');return fn();});browserTail=p.catch(()=>{});return p;};
 const recoveryFile=q=>q.root+'/pinterest-queue-'+q.id+'.json';
 function persist(q){
  const data=JSON.stringify({version:1,id:q.id,roundId:q.roundId||q.id,owner:q.owner,jobId:q.jobId,deadline:q.deadline,boardUrl:q.boardUrl,boardName:q.boardName,section:q.section,baseline:q.baseline,items:q.items,observed:[...q.observed],sources:[...q.sources],existingPinIds:[...q.existingPinIds],existingSignatures:[...q.existingSignatures],saveMs:q.saveMs,timings:q.timings,lastError:q.lastError,browserFailed:!!q.browserFailed,closed:!!q.closing},null,2);
  q.persistence=(q.persistence||Promise.resolve()).catch(()=>{}).then(async()=>{const file=recoveryFile(q);await storage.writeFile(file+'.tmp',data,'utf8');await storage.rename(file+'.tmp',file);});return q.persistence;
 }
 const snapshot=q=>({queueId:q.id,roundId:q.roundId||q.id,recoveryFile:recoveryFile(q),closed:!!q.closing,expired:clock()>=q.deadline,deadline:new Date(q.deadline).toISOString(),remainingSeconds:Math.max(0,Math.ceil((q.deadline-clock())/1000)),destinationReady:!!q.boardUrl,auto:!!q.auto,observed:q.observed.size,...Object.fromEntries(['pending','saving','verified','already-saved','unverified','skipped','blocked'].map(s=>[s==='already-saved'?'alreadySaved':s,q.items.filter(i=>i.status===s).length])),totalSaveMs:q.saveMs,boardUrl:q.boardUrl,boardName:q.boardName,baseline:q.baseline,timings:q.timings,lastError:q.lastError});
 async function call(q,a){const t=clock(),roundId=q.roundId||q.id;
   const p=exclusiveBrowser(()=>{if((q.roundId||q.id)!==roundId)throw Error('Round changed before browser execution');if(a.action!=='close'&&(q.closing||clock()>=q.deadline))throw Error('Round stopped before browser execution');if(q.browserFailed&&a.action!=='close')throw Error('Browser failed; no automatic relaunch');q.browserTouched=true;return callBrowser({...a,pageGroup:q.id}).catch(e=>{if(!String(e.message||e).includes('ATB_PAGE_BUDGET:'))q.browserFailed=true;q.auto=false;q.lastError=String(e.message||e);throw e;});});
   const pending=q.browserCalls??=new Set();pending.add(p);
   try{return await p;}finally{pending.delete(p);const m=q.timings[a.action]??={calls:0,ms:0};m.calls++;m.ms+=clock()-t;}
  }
 function destination(a){const u=new URL(a.boardUrl);if(u.origin!=='https://www.pinterest.com'||!/^\/[^/]+\/[^/]+\/$/.test(u.pathname)||/^\/(pin|search)\//.test(u.pathname))throw Error('Expected a real Pinterest board URL');if(!a.boardName?.trim())throw Error('Exact boardName required');return {boardUrl:u.href,boardName:a.boardName,section:a.section||''};}
 async function bind(q,a){const dest=destination(a);const baseline=await call(q,{action:'baseline',deadline:q.deadline,pageName:'atb-'+q.id+'-baseline',...dest});Object.assign(q,dest);q.existingSignatures=new Set(baseline.signatures||[]);q.existingPinIds=new Set(baseline.pinIds||[]);q.baseline={knownImages:q.existingSignatures.size,visitedPages:baseline.visitedPages,scope:baseline.scope};for(const i of q.items)if(i.status==='pending'&&(q.existingPinIds.has(i.pinId)||(i.signature&&q.existingSignatures.has(i.signature))))i.status='already-saved';}
 async function batch(q,limit=5){const run=async()=>{if(q.closing||q.deadline-clock()<=30000){q.auto=false;return snapshot(q);}if(!q.boardUrl)throw Error('Owner must bind a destination before saving');let items=q.items.filter(i=>i.status==='pending');const first=items[0];if(!first)return snapshot(q);items=items.slice(0,limit);for(const i of items)i.status='saving';await persist(q);let result;try{result=await call(q,{action:'drain',pageName:'atb-'+q.id+'-writer',deadline:q.deadline,items,boardName:q.boardName,section:q.section});}catch(e){const capacity=String(e.message||e).includes('ATB_PAGE_BUDGET:');for(const i of items){i.status=capacity?'pending':'unverified';i.writeAttempted=!capacity;i.reason=capacity?'Page capacity reached before any save attempt; owner may retry after releasing pages':'Browser operation interrupted; inspect destination before retry';}await persist(q);throw e;}for(const i of items)if(i.status==='saving')i.status='pending';for(const r of result.results||[]){const item=q.items.find(i=>i.pinId===r.pinId);if(item){Object.assign(item,r);q.saveMs+=r.elapsedMs||0;if(r.status==='verified'){q.existingPinIds.add(item.pinId);if(item.signature)q.existingSignatures.add(item.signature);}}}const failures=(result.results||[]).filter(r=>['skipped','unverified','blocked'].includes(r.status)).length;if(failures>=2){q.auto=false;q.lastError='Repeated save failures; paused with reviewed candidates preserved';}await persist(q);return {...snapshot(q),results:result.results};};const p=writer.then(run);writer=p.catch(()=>{});return p;}
 function pump(q){if(!q.auto||q.worker||q.closing)return;q.worker=(async()=>{while(q.auto&&!q.closing&&q.deadline-clock()>30000&&q.items.some(i=>i.status==='pending')){const before=new Set(q.items.filter(i=>i.status==='pending').map(i=>i.pinId));await batch(q);if(!q.items.some(i=>before.has(i.pinId)&&i.status!=='pending')){q.auto=false;q.lastError='No save progress; automatic saving paused';break;}}})().catch(e=>{q.auto=false;q.lastError=String(e);}).finally(()=>{q.worker=null;});}
 async function cleanup(q){
  q.auto=false;q.closing=true;clearTimer(q.timer);
  await q.worker;await writer;await Promise.allSettled([...(q.browserCalls||[])]);
  if(q.browserTouched&&(await browserStatus()).mode!=='closed'){try{await call(q,{action:'close',pageNames:[...q.sources.values()].map(s=>s.pageName).concat('atb-'+q.id+'-finish','atb-'+q.id+'-writer','atb-'+q.id+'-create','atb-'+q.id+'-baseline')});}catch(e){q.lastError=String(e);}}
  await persist(q);
 }
 function expire(q){clearTimer(q.timer);q.timer=setTimer(()=>{q.cleanup=cleanup(q).catch(e=>{q.lastError=String(e);});},Math.max(1,q.deadline-clock()));q.timer?.unref?.();}
 async function attachContactSheet(q,source,cards,label){
  const minW=Number.isInteger(source.minWidth)?source.minWidth:200;
  const filtered=(cards||[]).filter(c=>!(c.naturalWidth>0&&c.naturalWidth<minW)&&!(c.naturalHeight>0&&c.naturalHeight<150));
  const candidates=filtered.length?filtered:(cards||[]);
  const numbered=candidates.slice(0,12).map((c,idx)=>({...c,index:idx+1}));
  let contactSheet=null,contactSheetError=null;
  if(numbered.length&&typeof contactSheetBuilder==='function'){
   const sheetPath=q.root+'/sheet-'+source.id+'-'+uuid()+'.jpg';
   try{
    const built=await contactSheetBuilder(
     numbered.map(c=>({id:c.pinId,pinId:c.pinId,imageUrl:upgradePinterestThumbUrl(c.imageUrl),fallbackUrl:c.imageUrl,caption:c.naturalWidth&&c.naturalHeight?`${c.naturalWidth}x${c.naturalHeight}`:''})),
     sheetPath,
     {columns:4,tileWidth:360,tileHeight:360,maxItems:12,title:label,subtitle:'Use #index -> pinId mapping below; view this sheet with read_image'}
    );
    if(built?.contactSheet){
     contactSheet=built.contactSheet;
     const indexById=new Map(built.entries.map(e=>[e.id,e.index]));
     for(const c of numbered)c.index=indexById.get(c.pinId)||c.index;
    }
   }catch(e){contactSheetError=String(e?.message||e);}
  }
  return {cards:numbered,filteredLowResCount:Math.max(0,(cards||[]).length-candidates.length),contactSheet,contactSheetError};
 }
 async function invoke(a,session){
  if(disposed)throw Error('Toolbox service stopped');
  if(a.action==='begin'){
   if(typeof a.jobId!=='string'||!/^[-a-zA-Z0-9_]{8,100}$/.test(a.jobId))throw Error('Invalid jobId');
   const same=[...queues.values()].find(q=>q.jobId===a.jobId&&q.owner===session&&!q.closing&&clock()<q.deadline);if(same)return snapshot(same);
   const status=await browserStatus();if(!['background','login','closed'].includes(status.mode))throw Error('Dedicated browser required');
   const now=clock(),start=resolveRoundStart(a.startedAt,now);
   const id=uuid(),q={id,owner:session,jobId:a.jobId,deadline:start+600000,observed:new Map(),items:[],sources:new Map(),existingSignatures:new Set(),existingPinIds:new Set(),saveMs:0,root:outputDir(a.jobId),timings:{},boardUrl:null};await mkdirFn(q.root,{recursive:true});queues.set(id,q);expire(q);try{if(a.boardUrl)await bind(q,a);}catch(e){await cleanup(q);queues.delete(id);throw e;}return snapshot(q);
  }
  if(a.action==='resume'){
   if(!/^[-a-zA-Z0-9_]{8,100}$/.test(a.jobId||'')||!/^[-a-zA-Z0-9_]{1,100}$/.test(a.queueId||''))throw Error('Valid jobId and queueId required');
   let q=queues.get(a.queueId);
   if(!q){const raw=JSON.parse(await storage.readFile(outputDir(a.jobId)+'/pinterest-queue-'+a.queueId+'.json','utf8'));if(raw.version!==1||raw.id!==a.queueId||raw.jobId!==a.jobId)throw Error('Invalid recovery file');q={...raw,closing:!!raw.closed,root:outputDir(a.jobId),observed:new Map(raw.observed),sources:new Map(raw.sources),existingPinIds:new Set(raw.existingPinIds),existingSignatures:new Set(raw.existingSignatures)};}
   if(q.owner!==session)throw Error('Only original queue owner may resume');if(q.jobId!==a.jobId)throw Error('Queue jobId mismatch');await q.cleanup;
   if(q.worker||(!q.closing&&clock()<q.deadline))throw Error('Finish or close the active round before resuming');
   const same=[...queues.values()].find(q=>q.jobId===a.jobId&&q.owner===session&&!q.closing&&clock()<q.deadline);if(same)return snapshot(same);
   const status=await browserStatus();if(!['background','login','closed'].includes(status.mode))throw Error('Dedicated browser required');
   const now=clock(),start=resolveRoundStart(a.startedAt,now);
   q.roundId=uuid();q.deadline=start+600000;q.closing=false;q.auto=false;q.lastError=null;q.browserFailed=false;q.browserTouched=false;q.cleanup=null;q.sources=new Map();q.observed=new Map();
   for(const i of q.items){if(i.status==='saving'){i.status='unverified';i.writeAttempted=true;i.reason='Interrupted save; not automatically replayed';}else if(['skipped','blocked'].includes(i.status)&&i.writeAttempted===false)i.status='pending';}
   queues.set(q.id,q);expire(q);await persist(q);return snapshot(q);
  }
  const q=queues.get(a.queueId);if(!q)throw Error('Queue not found; use resume with jobId to recover an explicitly authorized new round');
  if(a.jobId!==undefined&&a.jobId!==q.jobId)throw Error('Queue jobId mismatch');
   if(q.owner!==session){if(!['search','similar','enqueue','status'].includes(a.action)||!await authorizeReader(q,session))throw Error('Only queue owner or its admitted read-only researcher may access this queue');}
  if(a.action==='status')return {...snapshot(q),items:q.items.slice(-30).map(({pinId,status,reason,stage,elapsedMs,diagnostic})=>({pinId,status,reason,stage,elapsedMs,diagnostic}))};
  if(a.action==='close'){await (q.cleanup??=cleanup(q));return snapshot(q);}
  if(a.action==='export_local'){
   // Local fallback delivery: download reviewed candidates to PureRef-friendly folders + numbered overview sheet so reviewed work is never lost if Pinterest save/board creation fails.
   const candidates=q.items.filter(i=>i.imageUrl&&['pending','verified','already-saved','skipped','unverified'].includes(i.status));
   if(!candidates.length)throw Error('No reviewed candidates available to export locally');
   const exportRoot=path.join(q.root,'local-pack');
   await mkdirFn(exportRoot,{recursive:true});
   const savedFiles=[];const failed=[];const sheetInputs=[];
   for(let idx=0;idx<candidates.length;idx++){
    const item=candidates[idx];
    const groupDir=path.join(exportRoot,safeFolderSegment(item.category||a.category,'01_参考精选'));
    await mkdirFn(groupDir,{recursive:true});
    const urls=[upgradePinterestOriginalUrl(item.imageUrl),item.imageUrl];
    let ok=false,lastErr='';
    for(const u of urls){
     try{
      const {buffer,contentType}=await imageFetcher(u,{referer:'https://www.pinterest.com/',timeoutMs:9000});
      const ext=contentType.includes('png')?'png':contentType.includes('webp')?'webp':'jpg';
      const file=path.join(groupDir,`pin_${String(idx+1).padStart(2,'0')}_${item.pinId}.${ext}`);
      await writeFile(file,buffer);
      savedFiles.push({pinId:item.pinId,file,pinUrl:item.pinUrl||`https://www.pinterest.com/pin/${item.pinId}/`,reason:item.reason,category:item.category||a.category||'01_参考精选'});
      sheetInputs.push({id:item.pinId,buffer,caption:`pin_${idx+1}`});
      ok=true;break;
     }catch(e){lastErr=String(e?.message||e);}
    }
    if(!ok)failed.push({pinId:item.pinId,error:lastErr});
   }
   let overviewSheet=null;
   if(sheetInputs.length&&typeof contactSheetBuilder==='function'){
    const built=await contactSheetBuilder(sheetInputs,path.join(exportRoot,'总览联系表.jpg'),{columns:5,tileWidth:320,tileHeight:320,maxItems:30,title:`Pinterest 本地兜底参考包 (${savedFiles.length}张)`,subtitle:q.boardName||q.jobId}).catch(()=>null);
    overviewSheet=built?.contactSheet||null;
   }
   const manifestPath=path.join(exportRoot,'sources.json');
   await writeFile(manifestPath,JSON.stringify({jobId:q.jobId,queueId:q.id,exportedAt:new Date(clock()).toISOString(),savedCount:savedFiles.length,failedCount:failed.length,items:savedFiles},null,2),'utf8');
   return {...snapshot(q),exportDir:exportRoot,overviewSheet,manifestPath,savedCount:savedFiles.length,failedCount:failed.length,files:savedFiles.map(f=>f.file)};
  }
  if(a.action==='finish'){q.auto=false;await q.worker;if(!q.boardUrl)throw Error('No destination bound');if(clock()>=q.deadline)return {...snapshot(q),stopped:true};try{return {...snapshot(q),...await call(q,{action:'finish',pageName:'atb-'+q.id+'-finish',boardUrl:q.section?q.boardUrl+encodeURIComponent(q.section)+'/':q.boardUrl,screenshot:q.root+'/图版快速预览.png'})};}finally{await(q.cleanup??=cleanup(q));}}
  if(q.closing||clock()>=q.deadline)throw Error('Round closed or expired; candidates retained in '+recoveryFile(q)+'. Owner may explicitly resume a new round.');
  if(a.action==='create'){
   if(q.deadline-clock()<60000)throw Error('Insufficient time to create board');if(q.boardUrl)throw Error('Destination already bound');const u=new URL(a.profileUrl);if(u.origin!=='https://www.pinterest.com'||u.pathname.split('/').filter(Boolean).length!==1||!a.boardName?.trim())throw Error('Exact profile URL and board name required');
   const r=await call(q,{action:'create',pageName:'atb-'+q.id+'-create',profileUrl:u.href,boardName:a.boardName,deadline:q.deadline});Object.assign(q,destination(r));q.baseline={knownImages:0,scope:'Newly created empty board'};return snapshot(q);
  }
  if(a.action==='bind'){if(q.boardUrl)throw Error('Destination already bound');await bind(q,a);return snapshot(q);}
  if(a.action==='search'||a.action==='similar'){
   if(q.deadline-clock()<=120000)return {...snapshot(q),stopped:true};let source;
   const isSimilar=a.action==='similar';
   if(a.sourceId){source=q.sources.get(a.sourceId);if(!source)throw Error('Unknown source');if(source.owner!==session)throw Error('Source belongs to another researcher');if(Number.isInteger(a.minWidth))source.minWidth=a.minWidth;}
   else{
    if(isSimilar){if(!/^[0-9]+$/.test(a.pinId||''))throw Error('Valid seed pinId required for similar expansion');}
    else{if(!a.query?.trim()||a.query.length>300)throw Error('Search query required');}
    source=[...q.sources.values()].find(s=>s.owner===session);
    if(source){source.query=isSimilar?'similar:'+a.pinId:a.query;source.seedPinId=isSimilar?a.pinId:null;if(Number.isInteger(a.minWidth))source.minWidth=a.minWidth;}
    else{if(q.sources.size>=3)throw Error('Research page limit reached (3); reuse existing researchers');const id=uuid();source={id,owner:session,pageName:'atb-'+q.id+'-'+id,query:isSimilar?'similar:'+a.pinId:a.query,seedPinId:isSimilar?a.pinId:null,minWidth:Number.isInteger(a.minWidth)?a.minWidth:200};q.sources.set(id,source);}
   }
   const navUrl=a.sourceId?null:(isSimilar?'https://www.pinterest.com/pin/'+a.pinId+'/':'https://www.pinterest.com/search/pins/?q='+encodeURIComponent(a.query));
   const r=await call(q,{action:a.action,deadline:q.deadline,pageName:source.pageName,url:navUrl,seedPinId:source.seedPinId||null,scroll:!!a.scroll,screenshot:q.root+'/'+(isSimilar?'similar':'search')+'-'+source.id+'-'+uuid()+'.png'});
   const label=isSimilar?`Pinterest More-Like-This (seed ${source.seedPinId})`:`Pinterest: ${source.query}`;
   const sheet=await attachContactSheet(q,source,r.cards,label);
   for(const c of sheet.cards)q.observed.set(session+'\0'+c.pinId,{...c,sourceId:source.id,pageName:source.pageName});
   return {...snapshot(q),sourceId:source.id,...r,cards:sheet.cards,contactSheet:sheet.contactSheet,contactSheetError:sheet.contactSheetError,filteredLowResCount:sheet.filteredLowResCount};
  }
  if(a.action==='enqueue'){
   if(!Array.isArray(a.items)||a.items.length>25)throw Error('Enqueue up to 25 reviewed items');for(const i of a.items)if(i.reviewed!==true||!i.reason?.trim()||!q.observed.has(session+'\0'+i.pinId))throw Error('Actual visual review of observed candidates required');let added=0,duplicates=0,existing=0;
   for(const i of a.items){const seen=q.observed.get(session+'\0'+i.pinId);if(q.existingPinIds.has(seen.pinId)||(seen.signature&&q.existingSignatures.has(seen.signature))){existing++;continue;}if(q.items.some(x=>x.pinId===i.pinId||(seen.signature&&x.signature===seen.signature))){duplicates++;continue;}q.items.push({...seen,reason:i.reason,category:i.category||'',status:'pending'});added++;}pump(q);return {...snapshot(q),added,duplicates,existing};
  }
  if(a.action==='drain'){if(!q.boardUrl)throw Error('Bind destination first');if(a.auto!==undefined){q.auto=a.auto;if(q.auto)pump(q);else await q.worker;return snapshot(q);}await q.worker;return batch(q,Math.min(5,Math.max(1,a.limit||3)));}
  throw Error('Unknown queue action');
 }
 return {hasActive(){return [...queues.values()].some(q=>!q.closing&&clock()<q.deadline);},info(id){const q=queues.get(id);return q?{id:q.id,roundId:q.roundId||q.id,owner:q.owner,jobId:q.jobId,deadline:q.deadline,closed:!!q.closing}:null;},async execute(a,session){try{let result;if(['begin','resume'].includes(a.action)){const run=lifecycle.then(()=>invoke(a,session));lifecycle=run.catch(()=>{});result=await run;}else result=await invoke(a,session);return JSON.parse(JSON.stringify(result));}finally{const q=queues.get(a.queueId)||[...queues.values()].find(q=>q.jobId===a.jobId&&q.owner===session);if(q)await persist(q);}},async dispose(){for(const q of queues.values()){q.auto=false;q.closing=true;clearTimer(q.timer);}await Promise.all([...queues.values()].map(q=>q.worker));await writer;for(const q of queues.values())await(q.cleanup??=cleanup(q));await browserTail;disposed=true;}};
}
