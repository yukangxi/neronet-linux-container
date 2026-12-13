import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.UI_PLAYWRIGHT||'/opt/agent-browser/node_modules/playwright-core');
const executablePath=process.env.UI_CHROMIUM||'/opt/agent-browser/browsers/chromium-1255/chrome-linux64/chrome';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'artifacts/ui-validation');
const html=fs.readFileSync(path.join(root,'webui/index.html'),'utf8');
const assets=new Map(['index.html','app.js','login.js','styles.css','logo.svg'].map(name=>[name,fs.readFileSync(path.join(root,'webui',name))]));
fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox']});
const results=[],failures=[];let contexts=[];
const now=Math.floor(Date.now()/60000)*60;
const defaultMessages=[
 {message_id:1,time:now-180,sender:{user_id:11111,nickname:'林间'},message:'早上好，今天的阳光很适合散步。'},
 {message_id:2,time:now-160,sender:{user_id:22222,nickname:'南风'},message:'在路边发现了一家很安静的小店，想找个下午一起去坐坐。'},
 {message_id:3,time:now-120,sender:{user_id:12345,nickname:'流萤'},message:'好呀，把地址发来看看。'},
 {message_id:4,time:now-100,sender:{user_id:11111,card:'林间'},message:'在自己的节奏里，留一点时间给朋友。\n这个周末见？'},
 {message_id:5,time:now-20,sender:{user_id:12345,nickname:'流萤'},message:'说定了。周末见！'},
];
const actions=['get_login_info','get_group_list','get_friend_list','get_group_msg_history','get_friend_msg_history','send_group_msg','send_private_msg','delete_msg','mark_msg_as_read','get_image','get_file','get_record','get_forward_msg','get_group_info','get_stranger_info','get_group_member_list'];
const qrRows=Array.from({length:29},(_,r)=>Array.from({length:29},(_,c)=>{for(const[y,x]of [[0,0],[0,22],[22,0]])if(r>=y&&r<y+7&&c>=x&&c<x+7)return r===y||r===y+6||c===x||c===x+6||(r>=y+2&&r<=y+4&&c>=x+2&&c<=x+4)?'1':'0';return(r*7+c*3+r*c)%5<2?'1':'0';}).join(''));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQImWP4////fwYGBgYGMAAANPoD+VtiLNAAAAAASUVORK5CYII=','base64');
const picture='<svg xmlns="http://www.w3.org/2000/svg" width="420" height="250" viewBox="0 0 420 250"><rect width="420" height="250" fill="#dce6d0"/><circle cx="325" cy="65" r="35" fill="#f5e6b0"/><path d="M0 210 100 80 213 215 290 120 420 238V250H0" fill="#6d8a69"/><path d="M0 230 150 140 300 250H0" fill="#3c654c"/><text x="25" y="40" font-family="sans-serif" font-size="16" fill="#2b4834">A quiet afternoon</text></svg>';
function mediaMessages(){return[
 {message_id:101,time:now-300,sender:{user_id:11111,nickname:'林间'},message:[{type:'text',data:{text:'分享今天的小小风景。'}},{type:'image',data:{url:'https://media.test/photo.svg'}}]},
 {message_id:102,time:now-290,sender:{user_id:22222,nickname:'南风'},message:[{type:'face',data:{id:14}},{type:'face',data:{id:999999,name:'未知表情'}},{type:'text',data:{text:' 自然的 emoji 🌿'}},{type:'mface',data:{url:'https://media.test/sticker.gif'}}]},
 {message_id:103,time:now-280,sender:{user_id:11111,nickname:'林间'},message:[{type:'file',data:{file_id:'test-file',name:'周末出行计划.pdf',size:245760}}]},
 {message_id:104,time:now-270,sender:{user_id:22222,nickname:'南风'},message:[{type:'record',data:{file:'test-record'}},{type:'video',data:{url:'https://media.test/clip.mp4'}}]},
 {message_id:105,time:now-260,sender:{user_id:12345,nickname:'流萤'},message:[{type:'reply',data:{id:'101'}},{type:'text',data:{text:'收到了，好看的风景。'}},{type:'dice',data:{result:6}},{type:'rps',data:{result:2}}]},
 {message_id:106,time:now-250,sender:{user_id:11111,nickname:'林间'},message:[{type:'forward',data:{id:'forward-1'}}]},
 {message_id:107,time:now-240,sender:{user_id:22222,nickname:'南风'},message:[{type:'image',data:{file_id:'content-image'}}]},
];}
async function setup({width=1280,theme='light',login=false,delay=0,capabilities=true,messages=defaultMessages}={}){
 const onebot={protocol:'onebot11',mode:'forward',transport:'http',forwardUrl:'http://127.0.0.1:3000',reverseHost:'127.0.0.1',reversePort:3002,reversePath:'/',listening:true,connected:false,forwardTokenSet:true};
 const state={ready:!login,proof:false,captcha:false,historyError:false,convoError:false,delay,available:capabilities,messages:structuredClone(messages),calls:[],removed:new Set()};
 const context=await browser.newContext({viewport:{width,height:width<=375?812:900},colorScheme:theme,locale:'zh-CN',timezoneId:'Asia/Shanghai'});contexts.push(context);const page=await context.newPage();
 if(theme==='dark')await page.addInitScript(()=>{if(!localStorage.getItem('qq-theme'))localStorage.setItem('qq-theme','dark');});
 page.on('pageerror',error=>failures.push(error.message));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());let body=null;try{body=req.postDataJSON();}catch{}const entry={path:url.pathname,host:url.hostname,method:req.method(),body};state.calls.push(entry);
  const json=obj=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(obj)});
  if(url.hostname==='t.captcha.qq.com'){state.captcha=true;return route.fulfill({contentType:'application/javascript',body:'window.TencentCaptcha=function(a,cb,opts){window.mockCaptchaOptions=opts;this.show=function(){cb({ret:0,ticket:"mock-ticket",randstr:"mock-rand"})}};'});}
  if(url.hostname==='media.test'){
   if(url.pathname==='/photo.svg')return route.fulfill({contentType:'image/svg+xml',body:picture});
   if(url.pathname==='/sticker.gif')return route.fulfill({contentType:'image/png',body:png});
   if(url.pathname==='/file.pdf')return route.fulfill({contentType:'application/pdf',body:'mock file'});
   if(url.pathname.endsWith('.mp4')||url.pathname.endsWith('.mp3'))return route.fulfill({status:204,body:''});
  }
  if(url.hostname!=='neronet.test')throw new Error('Unexpected external request: '+req.url());
  if(url.pathname==='/favicon.ico')return route.fulfill({status:204,body:''});
  const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
  if(assets.has(name))return route.fulfill({contentType:name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':name.endsWith('.svg')?'image/svg+xml':'text/javascript',body:assets.get(name)});
  if(url.pathname.startsWith('/media/face/')){if(url.pathname.endsWith('999999'))return route.fulfill({status:404,body:''});return route.fulfill({contentType:'image/png',body:png});}
  if(url.pathname==='/qr.json')return json({state:'ok',rows:qrRows,left:120});
  const action=url.pathname.split('/').at(-1),p=body||{};
  if(url.pathname.startsWith('/qq/')){
   if(action==='capabilities')return json({ok:true,protocol:onebot.protocol,available:state.available,actions:state.available?actions:[],events:{transport:'sse',live:false,url:'events'}});
   if(action==='runtime')return json({ok:true,version:'2.3.0',build:'test-build',platform:'linux',arch:'x64',web:{port:8080,uptimeSeconds:12540,memoryBytes:64738240},qq:{version:'3.2.36',installed:true,bootstrap:{status:'ready',durationMs:16}},native:{reachable:true,ready:state.ready},onebot,at:new Date().toISOString()});
   if(action==='status')return json({ok:true,port:8080,qq:{reachable:true,ready:state.ready,uin:'12345'},onebot});
   if(action==='state')return json({ok:true,state:{loggedIn:state.ready,loginCode:state.proof?'140022008':''}});
   if(action==='quick_list')return json({ok:true,list:[{uin:'12345',nickName:'流萤'},{uin:'67890',nickName:'晴空'}]});
   if(action==='quick_login'){state.ready=true;return json({ok:true});}
   if(action==='login'){
    if(p.proofWaterSig){state.proof=false;return json({ok:true,result:{result:140022010}});}
    if(state.proof)return json({ok:true,result:{result:140022008,loginErrorInfo:{step:1,proofWaterUrl:'https://ti.qq.com/captcha?aid=1&login_appid=2&uin=12345&sid=mock-session'}}});
    return json({ok:true,result:{result:140022010}});
   }
   if(action==='verify_qr'||action==='verify_page_qr')return json({ok:true,state:'ok',rows:qrRows});
   if(action==='verify_methods')return json({ok:true,methods:[]});
   if(action==='onebot'){
      const {forwardToken,reverseToken,...settings}=p;
      Object.assign(onebot,settings);
      if(forwardToken)onebot.forwardTokenSet=true;
      if(reverseToken)onebot.reverseTokenSet=true;
      return json({ok:true,...onebot});
    }
    if(action==='port')return json({ok:true,port:p.port||8080,unchanged:!p.port});
   if(action==='info')return json({ok:true,initialPassword:{exists:true,file:'/data/mock-initial.txt'},consolePassword:{exists:true,file:'/data/mock-console.txt'}});
   if(action==='initial'||action==='console-initial')return json({ok:true,password:'mock-password',file:'/data/mock.txt'});
   if(action==='passwd')return json({ok:true});
  }
  if(url.pathname.startsWith('/api/')){
   assert.equal(req.method(),'POST','OneBot actions must use POST');if(state.delay)await new Promise(resolve=>setTimeout(resolve,state.delay));
   if(action==='get_login_info')return json({status:'ok',data:{user_id:12345,nickname:'流萤'}});
   if(action==='get_group_list')return json(state.convoError?{status:'failed',message:'qq-unreachable'}:{status:'ok',data:[{group_id:10001,group_name:'日常小事'},{group_id:10002,group_name:'周末出走计划'},{group_id:10003,group_name:'灵感交换站'},{group_id:10004,group_name:'NeroNet 开发与交流'},{group_id:10005,group_name:'一些很长很长的群聊名称用来验证省略和布局溢出'}]});
   if(action==='get_friend_list')return json(state.convoError?{status:'failed',message:'qq-unreachable'}:{status:'ok',data:[{user_id:11111,nickname:'林间'},{user_id:22222,nickname:'南风',remark:'南风 · 设计伙伴'}]});
   if(action.endsWith('_msg_history')){if(state.historyError)return json({status:'failed',message:'timeout'});if(p.message_id!=null)return json({status:'ok',data:{messages:[{message_id:0,time:now-600,sender:{user_id:11111,nickname:'林间'},message:'更早的一条消息'}]}});return json({status:'ok',data:{messages:state.messages.filter(message=>!state.removed.has(message.message_id))}});}
   if(action.startsWith('send_')){const message_id=Date.now();state.messages.push({message_id,time:Math.floor(Date.now()/1000),sender:{user_id:12345,nickname:'流萤'},message:p.message});return json({status:'ok',data:{message_id}});}
   if(action==='delete_msg'){state.removed.add(p.message_id);return json({status:'ok',data:null});}
   if(action==='mark_msg_as_read')return json({status:'ok',data:null});
   if(action==='get_group_info')return json({status:'ok',data:{group_name:'日常小事',member_count:28,max_member_count:200,group_memo:'分享平凡日子的闪光时刻。'}});
   if(action==='get_stranger_info')return json({status:'ok',data:{nickname:'林间',age:24,country:'中国',city:'杭州',long_nick:'在自己的节奏里。'}});
   if(action==='get_group_member_list')return json({status:'ok',data:[{user_id:11111,nickname:'林间',role:'owner'},{user_id:22222,nickname:'南风',role:'admin'},{user_id:12345,nickname:'流萤',role:'member'}]});
   if(action==='get_image')return json({status:'ok',data:{content:png.toString('base64')}});
   if(action==='get_file')return json({status:'ok',data:{url:'https://media.test/file.pdf'}});
   if(action==='get_record')return json({status:'ok',data:{url:'https://media.test/voice.mp3'}});
   if(action==='get_forward_msg')return json({status:'ok',data:{messages:[{sender:{nickname:'林间'},content:[{type:'text',data:{text:'分享一张风景'}},{type:'image',data:{url:'https://media.test/photo.svg'}}]},{sender:{nickname:'南风'},content:[{type:'text',data:{text:'周末见！'}},{type:'face',data:{id:14}}]}]}});
  }
  throw new Error('Unexpected mock route: '+req.url());
 });
 await page.goto('http://neronet.test/');
 if(login)await page.locator('#loginView.on').waitFor();else await page.locator('#convos .item').first().waitFor({state:'attached'});
 return{page,state,context};
}
async function noOverflow(page,label){const value=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth,overflows:[...document.querySelectorAll('#list,#chat,#chatHead,#composerPanel,#details,.settings-content,.settings-card,.vmodalCard,.login-card,#loginView')].filter(el=>el.getClientRects().length).filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>({el:el.id||el.className,client:el.clientWidth,scroll:el.scrollWidth}))}));assert.ok(value.document<=value.viewport,label+' document overflow '+JSON.stringify(value));assert.equal(value.overflows.length,0,label+' component overflow '+JSON.stringify(value));return value;}
async function openFirst(page){await page.locator('#convos .item').first().click();await page.locator('#msgs .msg').first().waitFor();}
async function screenshot(page,name){await page.screenshot({path:path.join(out,name+'.png'),fullPage:true,animations:'disabled'});}
async function test(name,fn){if(process.env.UI_ONLY&&!new RegExp(process.env.UI_ONLY).test(name))return;const start=Date.now();try{const details=await fn();results.push({name,ok:true,ms:Date.now()-start,details});console.log('PASS',name);}catch(error){results.push({name,ok:false,ms:Date.now()-start,error:error.stack});console.error('FAIL',name,error.message);}finally{for(const context of contexts)await context.close();contexts=[];}}
try{
 for(const width of [375,768,1280,1920])for(const theme of ['light','dark'])await test(`layout-${width}-${theme}`,async()=>{
  const{page,state}=await setup({width,theme});await noOverflow(page,'list');if(width===375){assert.equal(await page.locator('#chat').isVisible(),false);await screenshot(page,`conversations-${width}-${theme}`);}else{await screenshot(page,`welcome-${width}-${theme}`);}
  await openFirst(page);await noOverflow(page,'chat');assert.equal(await page.locator('#msgs .msg').count(),5);assert.equal(await page.locator('#msgs .time-group').count(),3);assert.equal(await page.locator('html').getAttribute('data-theme'),theme);await screenshot(page,`chat-${width}-${theme}`);
  await page.locator('#detailsBtn').click();await page.locator('.member-row').first().waitFor();await noOverflow(page,'details');if(width>=1280)await screenshot(page,`details-${width}-${theme}`);await page.locator('#closeDetails').click();
  await page.locator('#setBtn').click();await page.waitForFunction(()=>document.querySelector('#webPort').value==='8080');await noOverflow(page,'appearance');await screenshot(page,`settings-${width}-${theme}`);
  for(const section of ['connection','security','runtime']){await page.locator('[data-settings="'+section+'"]').click();await noOverflow(page,'settings '+section);if((width===375||width===1280)&&theme==='light')await screenshot(page,`settings-${section}-${width}-${theme}`);}
  assert.equal(await page.locator('#rail').evaluate(el=>getComputedStyle(el).backgroundColor),theme==='light'?'rgb(233, 238, 231)':'rgb(18, 27, 22)');
  const reads=state.calls.filter(call=>['/qq/port','/qq/onebot','/qq/info','/qq/runtime'].includes(call.path));assert.ok(reads.every(call=>call.method==='GET'));await page.locator('#setClose').click();assert.equal(await page.locator('#settingsView').isHidden(),true);assert.equal(state.captcha,false);return{width,theme,layout:width<=700?'full-screen list/chat':'rail/list/chat',settingsPage:true,settingsReads:'GET'};
 });
 await test('manual-theme-persistence-and-reduced-motion',async()=>{
  const {page}=await setup();
  const check=async mode=>{
    assert.equal(await page.locator('html').getAttribute('data-theme'),mode);
    assert.equal(await page.locator('#themeColor').getAttribute('content'),mode==='light'?'#e9eee7':'#121b16');
    assert.equal(await page.locator('#themeBtn').getAttribute('data-mode'),mode);
    assert.equal(await page.locator('[data-theme-choice][aria-pressed=true]').getAttribute('data-theme-choice'),mode);
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),mode==='light'?'rgb(245, 244, 240)':'rgb(23, 27, 25)');
  };
  await page.evaluate(()=>localStorage.setItem('qq-theme','system'));
  await page.emulateMedia({colorScheme:'dark'});await page.reload();await page.locator('#convos .item').first().waitFor();await check('light');
  assert.equal(await page.locator('[data-theme-choice]').count(),2);
  await page.locator('#themeBtn').click();await check('dark');
  await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});await page.reload();await page.locator('#convos .item').first().waitFor();await check('dark');
  await page.locator('#themeBtn').click();await check('light');
  await page.locator('#setBtn').click();
  for(const mode of ['dark','light']){await page.locator(`[data-theme-choice=${mode}]`).click();await check(mode);}
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});await check('light');
  await page.locator('#compactMessages').check();assert.equal(await page.evaluate(()=>localStorage.getItem('qq-compact')),'true');await page.locator('#setClose').click();await openFirst(page);const motion=await page.locator('.msg').first().evaluate(el=>({animation:getComputedStyle(el).animationName,transition:getComputedStyle(el).transitionDuration}));assert.equal(motion.animation,'none');return motion;});
 await test('mobile-navigation-recent-search-and-settings',async()=>{const{page}=await setup({width:375});await openFirst(page);assert.equal(await page.locator('#list').isVisible(),false);assert.equal(await page.locator('#chat').isVisible(),true);await page.locator('#back').click();assert.equal(await page.locator('#list').isVisible(),true);await page.locator('#tabRecent').click();assert.equal(await page.locator('#convos .item').count(),1);assert.ok((await page.locator('#listCaption').textContent()).includes('浏览器'));await page.locator('#navContacts').click();assert.equal(await page.locator('#convos .item').count(),2);await page.locator('#search').fill('设计');assert.equal(await page.locator('#convos .item').count(),1);await page.locator('#search').fill('22222');assert.equal(await page.locator('#convos .item').count(),1);await page.locator('#search').fill('missing');assert.equal(await page.locator('.empty-state').count(),1);await page.locator('#convos .empty-state button').click();await page.locator('#setBtn').click();assert.equal(await page.locator('#settingsView').isVisible(),true);assert.equal(await page.locator('#settingsView [role="dialog"]').count(),0);await page.keyboard.press('Escape');assert.equal(await page.locator('#settingsView').isVisible(),false);return{fullPageSwitch:true,browserRecent:true,friendSearch:true,settingsPage:true};});
 await test('incremental-history-scroll-and-safe-text-send',async()=>{const{page,state}=await setup();await openFirst(page);await page.locator('#msgs .msg').first().evaluate(el=>window.firstMessage=el);await page.evaluate(()=>loadHistory());assert.ok(await page.evaluate(()=>window.firstMessage===document.querySelector('#msgs .msg')));state.messages.push({message_id:6,time:now,sender:{user_id:11111,nickname:'林间'},message:'<script>bad</script> 纯文字显示'});await page.evaluate(()=>loadHistory());assert.equal(await page.locator('#msgs script').count(),0);await page.locator('#input').fill('只发送到本机 mock 的消息');await page.locator('#input').press('Enter');assert.equal(state.calls.filter(call=>call.path.startsWith('/api/send_')).length,0);await page.locator('#input').press('Control+Enter');await page.waitForFunction(()=>document.querySelector('#input').value==='');const sends=state.calls.filter(call=>call.path.startsWith('/api/send_'));assert.equal(sends.length,1);assert.deepEqual(sends[0].body.message[0].type,'text');await page.waitForFunction(()=>document.querySelectorAll('#msgs .msg').length===7);await page.evaluate(()=>loadHistory());assert.equal(await page.locator('#msgs .msg').count(),7);state.historyError=true;await page.evaluate(()=>loadHistory());assert.equal(await page.locator('#msgs .msg').count(),7);assert.equal(await page.locator('.history-notice').count(),1);state.historyError=false;state.messages.push(...Array.from({length:40},(_,index)=>({message_id:index+20,time:now+index*60,sender:{user_id:11111},message:'阅读位置保持测试 '.repeat(6)})));await page.evaluate(()=>loadHistory());await page.locator('#msgs').evaluate(el=>el.scrollTop=100);state.messages.push({message_id:80,time:now+5000,sender:{user_id:11111},message:'不会打断阅读'});await page.evaluate(()=>loadHistory());assert.equal(await page.locator('#msgs').evaluate(el=>el.scrollTop),100);return{preservedNode:true,sends:1,scrollTop:100};});
 await test('history-reply-retract-read-and-image-preview',async()=>{const{page,state}=await setup();await openFirst(page);await page.locator('#loadOlder').click();await page.waitForFunction(()=>document.querySelectorAll('#msgs .msg').length===6);const history=state.calls.find(call=>call.path.endsWith('_msg_history')&&call.body.message_id!=null);assert.equal(history.body.reverse_order,true);assert.equal(history.body.message_id,1);await page.locator('#msgs .msg').first().hover();await page.locator('#msgs .msg').first().getByRole('button',{name:'回复这条消息'}).click();assert.equal(await page.locator('#replyPreview').isVisible(),true);await page.locator('#imageInput').setInputFiles({name:'test.png',mimeType:'image/png',buffer:png});assert.equal(await page.locator('#attachmentPreview').isVisible(),true);await page.locator('#input').fill('带图回复');await page.locator('#send').click();await page.waitForFunction(()=>document.querySelector('#attachmentPreview').hidden);const send=state.calls.find(call=>call.path==='/api/send_group_msg');assert.equal(send.body.message[0].type,'reply');assert.equal(send.body.message[1].type,'image');assert.ok(send.body.message[1].data.file.startsWith('base64://'));await page.locator('#markRead').click();await page.waitForTimeout(30);assert.ok(state.calls.some(call=>call.path==='/api/mark_msg_as_read'&&call.body.target_id===10001));const mine=page.locator('#msgs .msg.me').first();await mine.hover();await mine.getByRole('button',{name:'撤回这条消息'}).click();await page.locator('#confirmAccept').click();await page.waitForFunction(()=>document.querySelector('#confirmModal').hidden);assert.ok(state.calls.some(call=>call.path==='/api/delete_msg'));assert.equal(state.calls.filter(call=>call.path.startsWith('/api/send_')).length,1);await page.locator('#imageInput').setInputFiles({name:'too-big.png',mimeType:'image/png',buffer:Buffer.alloc(4*1024*1024+1)});await page.waitForTimeout(50);assert.equal(await page.locator('#attachmentPreview').isHidden(),true);return{pagination:true,reply:true,base64Image:true,explicitRead:true,retract:true,max4MiB:true};});
 await test('media-rendering-files-faces-audio-video-forward',async()=>{const{page,state}=await setup({messages:mediaMessages()});await openFirst(page);await page.locator('#msgs .qq-face').first().locator('img').waitFor();await page.waitForFunction(()=>document.querySelector('#msgs .message-image').complete);assert.ok((await page.locator('#msgs').textContent()).includes('未知表情'));assert.ok(!(await page.locator('#msgs').textContent()).includes('[object Object]'));assert.equal(await page.locator('#msgs .message-file').count(),1);assert.ok((await page.locator('.message-file').textContent()).includes('240.0 KiB'));await page.getByRole('button',{name:'获取下载链接'}).click();await page.getByRole('link',{name:'下载文件'}).waitFor();assert.equal(await page.getByRole('link',{name:'下载文件'}).getAttribute('href'),'https://media.test/file.pdf');await page.getByRole('button',{name:'加载语音'}).click();await page.locator('#msgs audio').waitFor();assert.equal(await page.locator('#msgs audio').getAttribute('preload'),'none');assert.equal(await page.locator('#msgs video').count(),1);await page.getByRole('button',{name:'加载图片'}).click();await page.waitForFunction(()=>document.querySelectorAll('#msgs .message-image').length===3);await noOverflow(page,'media');await screenshot(page,'media-1280-light');await page.getByRole('button',{name:'查看合并转发'}).click();await page.locator('#forwardBody .forward-node').first().waitFor();assert.equal(await page.locator('.forward-node').count(),2);await screenshot(page,'forward-1280-light');await page.keyboard.press('Escape');assert.equal(await page.locator('#forwardModal').isHidden(),true);assert.equal(state.calls.filter(call=>call.path.startsWith('/api/send_')).length,0);return{images:3,fileNameSizeDownload:true,qqFace:true,unknownFaceFallback:true,audioControl:true,videoControl:true,forward:true,noRealSend:true};});
 await test('media-mobile-and-url-protocol-rejection',async()=>{const{page}=await setup({width:375,theme:'dark',messages:mediaMessages()});await openFirst(page);await noOverflow(page,'mobile media');await screenshot(page,'media-375-dark');const values=await page.evaluate(()=>({file:safeURL('file:///etc/passwd'),script:safeURL('javascript:alert(1)'),html:safeURL('data:text/html;base64,PHNjcmlwdD4='),credentials:safeURL('https://user:pass@media.test/x'),good:safeURL('https://media.test/photo.jpg')}));assert.equal(values.file,'');assert.equal(values.script,'');assert.equal(values.html,'');assert.equal(values.credentials,'');assert.ok(values.good);return values;});
 await test('protocol-settings-tls-webhooks-satori',async()=>{
   const {page,state}=await setup({width:375});
   await page.locator('#setBtn').click();await page.locator('#settingsTabConnection').click();
   const field=id=>page.locator('#ob'+id),writes=()=>state.calls.filter(c=>c.path==='/qq/onebot'&&c.method==='POST');
   const save=async()=>{await field('Save').click();await page.locator('#obMsg.ok').waitFor({timeout:3000});return writes().at(-1).body;};
   await field('Mode').selectOption('reverse');
   assert.match(await field('ReverseLabel').textContent(),/HMAC-SHA1/);
   await field('ForwardUrl').fill('https://example.test/api');await field('TlsCa').fill('/certs/ca.pem');
   await field('ReverseTls').check();await field('Save').click();assert.equal(writes().length,0);
   await field('TlsKey').fill('/certs/key.pem');await field('TlsCert').fill('/certs/cert.pem');await field('ReversePath').fill('/events');
   await noOverflow(page,'mobile reverse TLS');
   assert.deepEqual(await save(),{protocol:'onebot11',mode:'reverse',transport:'http',forwardUrl:'https://example.test/api',tlsCa:'/certs/ca.pem',reverseHost:'127.0.0.1',reversePort:3002,reversePath:'/events',reverseTls:true,tlsKey:'/certs/key.pem',tlsCert:'/certs/cert.pem'});
   await field('Protocol').selectOption('onebot12');await field('SelfId').fill('12345');
   await field('Mode').selectOption('forward');await field('Transport').selectOption('ws');
   await field('Save').click();assert.equal(writes().length,1);
   await field('ForwardUrl').fill('wss://example.test/socket');await field('ForwardToken').fill('mock-token');
   assert.deepEqual(await save(),{protocol:'onebot12',mode:'forward',transport:'ws',forwardUrl:'wss://example.test/socket',forwardToken:'mock-token',platform:'qq',selfId:'12345',tlsCa:'/certs/ca.pem'});
   assert.equal(await field('ForwardToken').inputValue(),'');
   await field('Protocol').selectOption('satori');await field('ForwardUrl').fill('wss://example.test/v1');
   const saved=await save();assert.equal(saved.protocol,'satori');assert.equal(saved.forwardToken,undefined);
   await field('Mode').selectOption('reverse');assert.equal(await field('Transport').inputValue(),'http');
   assert.equal(await field('Transport').locator('option[value=ws]').isDisabled(),true);
   await field('ForwardUrl').fill('https://example.test/v1');await save();await noOverflow(page,'mobile satori');
   await page.locator('#settingsTabRuntime').click();await page.getByText('Satori · 反向 HTTPS',{exact:true}).waitFor({timeout:3000});
   await page.locator('#setClose').click();await page.setViewportSize({width:1280,height:900});await openFirst(page);
   const mine=page.locator('#msgs .msg.me').first();await mine.hover();
   await mine.getByRole('button',{name:'撤回这条消息'}).click();await page.locator('#confirmAccept').click();
   await page.locator('#msgs .msg.me').first().waitFor();
   assert.equal(state.calls.find(call=>call.path==='/api/delete_msg').body.channel_id,10001);
   return {writes:writes().length};
 });
 await test('settings-save-methods-secrets-and-confirm-focus',async()=>{const{page,state}=await setup();await page.locator('#setBtn').click();await page.waitForFunction(()=>document.querySelector('#webPort').value==='8080');await page.locator('[data-settings="connection"]').click();await page.locator('#obMode').selectOption('reverse');await page.locator('#obTransport').selectOption('ws');await page.locator('#obReverseAddr').fill('127.0.0.1:3002');await page.locator('#obReverseToken').fill('mock-token');await page.locator('#obSave').click();await page.waitForFunction(()=>document.querySelector('#obMsg').textContent.includes('已保存'));const write=state.calls.find(call=>call.path==='/qq/onebot'&&call.method==='POST');assert.deepEqual(write.body,{protocol:'onebot11',mode:'reverse',transport:'ws',reverseTls:false,reversePath:'/',reverseHost:'127.0.0.1',reversePort:3002,reverseToken:'mock-token'});await page.locator('[data-settings="security"]').click();await page.locator('#setInitShow').click();await page.locator('#setConsoleShow').click();assert.ok((await page.locator('#setInit').textContent()).includes('mock-password'));await page.locator('#oldPass').fill('mock-current');await page.locator('#newPass').fill('mock-new-password');await page.locator('#newPass2').fill('mock-new-password');await page.locator('#setSave').click();await page.keyboard.press('Shift+Tab');assert.ok(await page.evaluate(()=>!!document.activeElement.closest('#confirmModal')));await page.keyboard.press('Escape');assert.equal(state.calls.filter(call=>call.path==='/qq/passwd').length,0);await page.locator('#setSave').click();await page.locator('#confirmAccept').click();await page.waitForFunction(()=>document.querySelector('#setMsg').textContent.includes('已保存'));assert.deepEqual(state.calls.find(call=>call.path==='/qq/passwd').body,{old:'mock-current',new:'mock-new-password'});await page.locator('[data-settings="connection"]').click();await page.locator('#webPort').fill('8081');await page.locator('#webPortSave').click();await page.locator('#confirmCancel').click();assert.equal(state.calls.filter(call=>call.path==='/qq/port'&&call.method==='POST').length,0);await page.locator('#webPortSave').click();await page.locator('#confirmAccept').click();await page.waitForFunction(()=>document.querySelector('#webPortMsg').textContent.includes('8081'));await page.locator('#setClose').click();assert.equal(await page.locator('#obReverseToken').inputValue(),'');return{readGET:true,writePOST:true,passwordConfirm:true,portConfirm:true,secretClear:true};});
 for(const width of [375,768,1280,1920])for(const theme of ['light','dark'])await test(`login-${width}-${theme}`,async()=>{const{page,state}=await setup({width,theme,login:true});await page.locator('#qrImg.on').waitFor();await noOverflow(page,'qr');
  await page.locator('#pageQr').evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
  const frame=await page.locator('#qrCard').boundingBox();assert.equal(frame.width,frame.height);if(width>=1280)assert.equal(frame.width,288);
  const before=await page.locator('#qrImg').getAttribute('src');const requests=()=>state.calls.filter(c=>c.path==='/qr.json').length;const count=requests();
  await page.locator('#themeBtn').click();await page.waitForFunction(src=>document.querySelector('#qrImg').src!==src,before);
  assert.deepEqual(await page.locator('#qrCard').boundingBox(),frame);assert.equal(requests(),count);
  await page.locator('#themeBtn').click();await page.waitForFunction(src=>document.querySelector('#qrImg').src===src,before);
  await screenshot(page,`login-${width}-${theme}`);await page.locator('[data-page="pwd"]').click();await noOverflow(page,'password');await page.locator('#pwdUin').fill('12345');await page.locator('#pwdPass').fill('mock-password');await page.locator('#pagePwd .eye-btn').click();assert.equal(await page.locator('#pwdPass').getAttribute('type'),'text');await page.locator('#pagePwd .eye-btn').click();await page.locator('#pwdBtn').click();await page.locator('#vQrImg.on').waitFor();await noOverflow(page,'phone');const request=state.calls.find(call=>call.path==='/qq/login');assert.equal(request.body.passwordMd5,crypto.createHash('md5').update('mock-password').digest('hex'));assert.equal(Object.hasOwn(request.body,'password'),false);assert.equal(await page.locator('#pwdPass').inputValue(),'');await page.keyboard.press('Escape');assert.equal(await page.locator('#vModal').isHidden(),true);await page.locator('[data-page="quick"]').click();await page.locator('#quickList .item').first().waitFor();await noOverflow(page,'quick');await page.locator('#quickList button').first().click();await page.locator('#convos .item').first().waitFor({state:'attached'});assert.equal(state.ready,true);assert.equal(state.captcha,false);return{md5Only:true,phone:true,quick:true};});
 await test('captcha-user-triggered-and-phone-dialog-focus',async()=>{const{page,state}=await setup({login:true});state.proof=true;await page.locator('[data-page="pwd"]').click();await page.locator('#pwdUin').fill('12345');await page.locator('#pwdPass').fill('mock-password');await page.locator('#pwdBtn').click();await page.locator('#proofBox:not([hidden])').waitFor();assert.equal(state.captcha,false);await page.locator('#capStart').click();await page.locator('#vQrImg.on').waitFor();const proof=state.calls.find(call=>call.path==='/qq/login'&&call.body.proofWaterSig);assert.equal(proof.body.proofWaterSig,'mock-ticket');assert.equal(proof.body.proofWaterRand,'mock-rand');assert.equal(proof.body.proofWaterSid,'mock-session');assert.equal(proof.body.step,1);await page.keyboard.press('Shift+Tab');assert.ok(await page.evaluate(()=>!!document.activeElement.closest('#vModal')));await screenshot(page,'phone-confirmation-1280-light');return{sdkOnlyOnClick:true,proofFields:Object.keys(proof.body),focusTrap:true};});
 await test('capability-fallback-empty-error-and-skeleton',async()=>{const{page,state}=await setup({capabilities:false});await openFirst(page);assert.equal(await page.locator('#loadOlder').isHidden(),true);assert.equal(await page.locator('#markRead').isHidden(),true);assert.equal(await page.locator('.message-actions').count(),0);await page.locator('#navMessages').click();state.delay=200;const pending=page.evaluate(()=>loadConvos());await page.locator('.skeleton-list').waitFor();await pending;state.delay=0;state.convoError=true;await page.evaluate(()=>loadConvos());assert.ok((await page.locator('#convos').textContent()).includes('暂时无法读取会话'));state.convoError=false;await page.locator('#convos .empty-state button').click();await page.locator('#convos .item').first().waitFor();state.messages=[];await page.locator('#convos .item').nth(1).click();await page.locator('#msgs .empty-state').waitFor();assert.ok((await page.locator('#msgs .empty-state').textContent()).includes('还没有消息'));return{unknownCapabilitiesSafe:true,basicChatAllowed:true,retry:true,skeleton:true,empty:true};});
 await test('contrast-assets-and-dom-integrity',async()=>{const ratios=[];for(const theme of ['light','dark']){const{page}=await setup({theme});const colors=await page.evaluate(()=>{const output={},probe=document.createElement('span');document.body.append(probe);for(const name of ['--text','--dim','--accent','--accent-text','--panel','--panel2','--bg','--selected','--err','--ok','--warn']){probe.style.color='var('+name+')';const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');ctx.fillStyle=getComputedStyle(probe).color;ctx.fillRect(0,0,1,1);output[name]=[...ctx.getImageData(0,0,1,1).data].slice(0,3);}probe.remove();return output;});const lum=rgb=>rgb.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);for(const[fg,bg]of [['--text','--panel'],['--dim','--panel'],['--dim','--panel2'],['--dim','--bg'],['--accent','--panel'],['--accent-text','--accent'],['--text','--selected'],['--err','--panel'],['--ok','--panel'],['--warn','--panel']]){const a=lum(colors[fg]),b=lum(colors[bg]),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);assert.ok(ratio>=4.5,theme+' '+fg+'/'+bg+' '+ratio);ratios.push({theme,fg,bg,ratio:Math.round(ratio*100)/100});}const duplicate=await page.evaluate(()=>{const ids=[...document.querySelectorAll('[id]')].map(el=>el.id);return ids.filter((id,index)=>ids.indexOf(id)!==index);});assert.deepEqual(duplicate,[]);assert.ok(await page.locator('script[src^="./app.js?v="]').count());}return{ratios,assetBytes:Object.fromEntries([...assets].map(([name,buffer])=>[name,buffer.length]))};});
 assert.equal(failures.length,0,'No JavaScript page errors: '+failures.join('; '));
}finally{await browser.close();const report={at:new Date().toISOString(),browser:'Chromium 159 / Playwright',allPassed:results.every(result=>result.ok)&&failures.length===0,passed:results.filter(result=>result.ok).length,failed:results.filter(result=>!result.ok).length,pageErrors:failures,assetBytes:Object.fromEntries([...assets].map(([name,buffer])=>[name,buffer.length])),safety:'All requests intercepted; local assets and in-memory mock API/media/CAPTCHA only. No production QQ calls or messages.',results};fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:report.passed,failed:report.failed,pageErrors:failures,report:path.join(out,'report.json')}));if(!report.allPassed)process.exitCode=1;}
