const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maraton-theme-'));
  const server = spawn('C:\\xampp\\php\\php.exe', ['-S', '127.0.0.1:4297', '-t', path.join(__dirname, '..')], {
    env: { ...process.env, MARATON_ADMIN_USER_ID:'1', MARATON_DATA_DIR: directory, MARATON_HTTPS: '0', MARATON_ALLOW_REGISTRATION: '1' }, stdio: 'ignore'
  });
  let browser;
  try {
    for (let i=0;i<50;i++) {
      try { if ((await fetch('http://127.0.0.1:4297/api.php?action=health')).ok) break; } catch {}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    browser = await chromium.launch({headless:true, executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
    const first=await browser.newContext({serviceWorkers:'block'}),second=await browser.newContext({serviceWorkers:'block'});
    async function register(context,name) {
      const status=await (await context.request.get('http://127.0.0.1:4297/api.php?action=status')).json();
      const response=await context.request.post('http://127.0.0.1:4297/api.php?action=register',{headers:{'X-CSRF-Token':status.csrfToken},data:{name,username:name,email:name+'@example.com',password:'TestPassword123!'}});
      assert.equal(response.ok(),true,await response.text());
      return (await response.json()).csrfToken;
    }
    const token=await register(first,'mooncat');await register(second,'ThemeTwo');
    const registration=await browser.newContext();
    const endpoint='http://127.0.0.1:4297/api.php?action=';
    const profileUpdate=(email,currentPassword)=>first.request.post(endpoint+'profile',{headers:{'X-CSRF-Token':token},data:{name:'mooncat',email,avatarColor:'#ff2d74',bio:'',currentPassword}});
    assert.equal((await profileUpdate('changed@example.com')).status(),422);
    assert.equal((await profileUpdate('changed@example.com','wrong')).status(),422);
    assert.equal((await profileUpdate('changed@example.com','TestPassword123!')).status(),200);
    assert.equal((await profileUpdate('changed@example.com')).status(),200);
    assert.equal((await profileUpdate('')).status(),422);
    const csrf=(await(await registration.request.get(endpoint+'status')).json()).csrfToken;
    const attempt=name=>registration.request.post(endpoint+'register',{headers:{'X-CSRF-Token':csrf},data:{name,username:'mooncat',email:'duplicate@example.com',password:'TestPassword123!'}});
    for(let i=0;i<12;i++)assert.equal((await attempt('X')).status(),422);
    // The two previous registrations share our IP, not our session.
    for(let i=0;i<3;i++)assert.equal((await attempt('Duplicate')).status(),409);
    const blocked=await attempt('Duplicate');
    assert.equal(blocked.status(),429);
    const retry=Number(blocked.headers()['retry-after']);
    assert.ok(retry>0&&retry<=10);
    assert.equal((await blocked.json()).retryAfter,retry);
    const neighbor=await browser.newContext({serviceWorkers:'block'});
    const neighborToken=await register(neighbor,'SameProxy');
    const userHeaders={'X-CSRF-Token':neighborToken};
    assert.equal((await neighbor.request.get(endpoint+'admin_bugs',{headers:userHeaders})).status(),403);
    assert.equal((await neighbor.request.post(endpoint+'resolve_bug',{headers:userHeaders,data:{id:1}})).status(),403);
    assert.equal((await neighbor.request.post(endpoint+'report_bug',{headers:userHeaders,data:{message:'x'}})).status(),422);
    assert.equal((await attempt('Duplicate')).status(),429);
    const unlock=(ctx,key)=>ctx.request.post(endpoint+'unlock_registration',{headers:{'X-CSRF-Token':key}});
    assert.equal((await unlock(neighbor,neighborToken)).status(),403);
    const report=await first.request.get(endpoint+'admin_accounts',{headers:{'X-CSRF-Token':token}});
    assert.equal((await report.json()).summary.blockedSessions,1);
    assert.equal((await unlock(first,token)).status(),200);
    assert.equal((await attempt('Duplicate')).status(),409);
    const remove=async(password,confirmation)=>neighbor.request.post(endpoint+'delete_account',{headers:{'X-CSRF-Token':neighborToken},data:{password,confirmation,userId:1}});
    assert.equal((await remove('wrong','ELIMINAR')).status(),422);
    assert.equal((await remove('TestPassword123!','')).status(),422);
    const oldId=(await(await neighbor.request.get(endpoint+'status')).json()).user.id;
    assert.equal((await remove('TestPassword123!','ELIMINAR')).status(),200);
    assert.equal((await neighbor.request.get(endpoint+'data')).status(),401);
    await register(neighbor,'SameProxy');
    assert.ok((await(await neighbor.request.get(endpoint+'status')).json()).user.id>oldId);
    assert.equal((await first.request.get(endpoint+'data')).status(),200);
    const target=(await(await neighbor.request.get(endpoint+'status')).json()).user.id;
    const manage=(ctx,key,id,operation,confirmation='SameProxy',password='TestPassword123!')=>ctx.request.post(endpoint+'admin_manage',{headers:{'X-CSRF-Token':key},data:{id,operation,confirmation,password}});
    const current=(await(await neighbor.request.get(endpoint+'status')).json()).csrfToken;
    assert.equal((await manage(neighbor,current,1,'remove','mooncat')).status(),403);
    assert.equal((await manage(first,token,1,'remove','mooncat')).status(),422);
    assert.equal((await manage(first,token,target,'remove','Wrong')).status(),409);
    assert.equal((await manage(first,token,target,'remove','SameProxy','wrong')).status(),422);
    assert.equal((await manage(first,token,target,'suspend')).status(),200);
    assert.equal((await neighbor.request.get(endpoint+'data')).status(),401);
    const suspended=await(await first.request.get(endpoint+'admin_accounts&access=suspended',{headers:{'X-CSRF-Token':token}})).json();
    assert.equal(suspended.total,1);
    assert.equal(suspended.summary.events[0].operation,'suspend');
    async function signBackIn(){
      const status=await(await neighbor.request.get(endpoint+'status')).json();
      return neighbor.request.post(endpoint+'login',{headers:{'X-CSRF-Token':status.csrfToken},data:{username:'SameProxy',password:'TestPassword123!'}});
    }
    assert.equal((await signBackIn()).status(),401);
    assert.equal((await manage(first,token,target,'restore')).status(),200);
    assert.equal((await signBackIn()).status(),200);
    assert.equal((await manage(first,token,target,'revoke')).status(),200);
    assert.equal((await neighbor.request.get(endpoint+'data')).status(),401);
    assert.equal((await manage(first,token,target,'remove')).status(),200);
    const accounts=await(await first.request.get(endpoint+'admin_accounts',{headers:{'X-CSRF-Token':token}})).json();
    assert.equal(accounts.total,2);
    assert.ok(!accounts.users.some(user=>user.id===target));
    await neighbor.close();
    await registration.close();
    const page=await first.newPage();
    await page.goto('http://127.0.0.1:4297/');
    await page.locator('#authScreen').waitFor({state:'hidden'});
    await page.evaluate(async()=>{
      SHOWS.push({id:777,title:'Temporadas',contentType:'tv',manual:true,seasons:2,episodes:6,seasonMeta:[{number:1,count:3},{number:2,count:3}]});
      await openShow(777,2);
    });
    const episodeButton=page.locator('#showDialog [data-action="episode-real"][data-ep="2"]');
    await episodeButton.click({timeout:5000});
    const confirmPrevious=page.locator('#showDialog .episode-prompt [data-action="confirm-previous"]');
    assert.deepEqual(await page.locator('#showDialog .episode-prompt button').allTextContents(),['Aceptar']);
    await page.route('**/api.php?action=episodes_bulk',route=>route.fulfill({status:500,json:{error:'Prueba de reintento'}}),{times:1});
    await confirmPrevious.click({timeout:5000});
    await confirmPrevious.filter({hasText:'Reintentar'}).waitFor({timeout:5000});
    const bulkResponse=page.waitForResponse(r=>r.url().endsWith('action=episodes_bulk'),{timeout:8000});
    await confirmPrevious.click({timeout:5000});
    const savedBatch=await bulkResponse;
    assert.equal(savedBatch.ok(),true,await savedBatch.text());
    const checkEpisodes=async()=> (await (await first.request.get(endpoint+'data')).json()).state.watchedEpisodes[777].sort();
    assert.deepEqual(await checkEpisodes(),['1-1','1-2','1-3','2-1','2-2']);
    await confirmPrevious.waitFor({state:'detached',timeout:5000});
    await page.evaluate(()=>openShow(777,1));
    assert.equal(await page.locator('#showDialog .episode.watched').count(),3);
    await page.evaluate(()=>dialog.close());
    await first.request.post(endpoint+'show_delete',{headers:{'X-CSRF-Token':token},data:{showId:777}});
    await page.reload();
    await page.locator('#authScreen').waitFor({state:'hidden'});
    await page.click('#installLink');
    await page.click('#installBox .secondary');
    await page.click('#reportLink');
    await page.fill('#reportForm textarea','Error en <b>Próximos</b>');
    await page.click('#reportForm [type=submit]');
    await page.locator('#reportBox').waitFor({state:'hidden',timeout:5000});
    const headersAdmin={'X-CSRF-Token':token};
    const bugs=async()=> (await (await first.request.get(endpoint+'admin_bugs',{headers:headersAdmin})).json()).reports;
    const [bug]=await bugs();
    assert.equal(bug.message,'Error en <b>Próximos</b>');
    await first.request.post(endpoint+'resolve_bug',{headers:headersAdmin,data:{id:bug.id}});
    assert.equal((await bugs()).length,0);
    await page.locator('.bottom-nav [data-view="profile"]').click();
    await page.click('[data-action="admin-accounts"]');
    await page.locator('.account-directory button[aria-label^="Gestionar"]').first().click({timeout:5000});
    await page.selectOption('.account-modal select[name=operation]','remove');
    assert.equal(await page.locator('.account-modal [name=confirmation][required]').count(),1);
    assert.equal(await page.locator('.account-modal [name=password][required]').count(),1);
    await page.locator('.account-modal button[type=button]').first().click();
    await page.locator('.bottom-nav [data-view="profile"]').click();
    assert.equal(await page.locator('#profileTheme').count(),0);
    assert.equal(await page.locator('.profile-head .stats').count(),0);
    assert.equal(await page.evaluate(()=>profileDuration(6285*60)),'8 meses, 21 días y 21 horas');
    assert.equal(await page.evaluate(()=>profileDuration(45)),'45 minutos');
    await page.route('**/api.php?action=tmdb&path=*',async route=>{
      const path=new URL(route.request().url()).searchParams.get('path');
      if(path.startsWith('/movie/98765?'))return route.fulfill({json:{runtime:null}});
      if(path==='/movie/98765/durations')return route.fulfill({json:{runtime:119}});
      if(path==='/tv/98766/durations')return route.fulfill({json:{episodes:{'2-4':[24,'2026-01-01'],'2-5':[50,'2025-01-01']}}});
      if(path.startsWith('/tv/98766/season/2?'))return route.fulfill({json:{episodes:[
        {episode_number:1,runtime:21},{episode_number:2,runtime:56},
        {episode_number:3,runtime:90},{episode_number:4,runtime:null,air_date:'2026-01-01'},
        {episode_number:5,runtime:null,air_date:'2026-01-02'}
      ]}});
      return route.continue();
    });
    const mark=async(showId,season,episode,watched,show)=>assert.equal((await first.request.post(endpoint+'episode',{headers:headersAdmin,data:{showId,season,episode,watched,show}})).status(),200);
    const total=async(ctx=first)=>(await(await ctx.request.get(endpoint+'watch_time')).json()).minutes;
    const film={id:1,title:'Prueba',contentType:'movie',tmdbId:98765,runtime:90};
    await mark(1,1,1,true,film);
    await first.request.post(endpoint+'watch_time',{headers:headersAdmin,data:{rows:[[1,1,1,90]]}});
    const oldTime=(await(await first.request.get(endpoint+'data')).json()).watchTime;
    assert.equal(oldTime.minutes,90);
    assert.equal(oldTime.pending,1);
    await page.evaluate(summary=>{
      storedTime={owner:currentUser.id,...summary};
      displayWatchTime();
    },oldTime);
    assert.equal(await page.locator('[data-watch-time]').innerText(),'1 hora y 30 minutos');
    for(const n of [1,2,4,5,1])await mark(2,2,n,true);
    await page.evaluate(async()=>{
      const shows=SHOWS;
      SHOWS=[{id:1,contentType:'movie',tmdbId:98765,runtime:90},{id:2,tmdbId:98766}];
      try{await updateWatchTime()}finally{SHOWS=shows}
    });
    assert.equal(await page.locator('[data-watch-time]').textContent(),'3 horas y 40 minutos');
    assert.equal(await total(),220);
    const savedTime=(await(await first.request.get(endpoint+'data')).json()).watchTime;
    assert.deepEqual(savedTime,{minutes:220,pending:1,missing:[[2,2,5]]});
    assert.equal(await page.locator('[data-watch-time]').evaluate(el=>el.previousElementSibling.textContent),'Tiempo visto');
    assert.equal(await total(second),0);
    await mark(2,2,1,false);
    assert.equal(await total(),199);
    await mark(2,2,1,true);
    await mark(2,2,1,true);
    assert.equal(await total(),220);
    await mark(1,1,1,false);
    assert.equal(await total(),101);
    for(const showId of [1,2])await first.request.post(endpoint+'show_delete',{headers:headersAdmin,data:{showId}});
    assert.equal(await total(),0);
    await page.unroute('**/api.php?action=tmdb&path=*');
    // A slow season must not hide the first confirmed runtime on a fresh account.
    await mark(81,1,1,true);
    await mark(82,1,1,true);
    let release;
    const waitForSeason=new Promise(resolve=>{release=resolve});
    await page.route('**/api.php?action=tmdb&path=*',async route=>{
      await waitForSeason;
      await route.fulfill({json:{episodes:[{episode_number:1,runtime:22}]}});
    });
    await page.evaluate(()=>{
      window.previousCatalog=SHOWS;
      SHOWS=[{id:81,tmdbId:8181},{id:82,tmdbId:8282}];
      localStorage.setItem('maraton-runtime-v2:'+currentUser.id+':/tv/8282/season/1',JSON.stringify({values:{1:23}}));
      window.durationTest=updateWatchTime();
    });
    try{
      await page.locator('[data-watch-time]').filter({hasText:'23 minutos'}).waitFor({state:'visible',timeout:5000});
    }finally{release()}
    await page.evaluate(async()=>{await window.durationTest;SHOWS=window.previousCatalog});
    assert.equal(await page.locator('[data-watch-time]').innerText(),'45 minutos');
    for(const showId of [81,82])await first.request.post(endpoint+'show_delete',{headers:headersAdmin,data:{showId}});
    await page.unroute('**/api.php?action=tmdb&path=*');
    // Large library: three failing seasons must not block a fourth or be saved as zero.
    for(const start of [0,4190]){
      const episodes=Array.from({length:4190},(_,i)=>Math.floor((i+start)/2095)+1+'-'+(i%2095+1));
      const result=await first.request.post(endpoint+'episodes_bulk',{headers:headersAdmin,data:{showId:99,episodes}});
      assert.equal(result.status(),200,await result.text());
    }
    let attempts=0;
    await page.route('**/api.php?action=tmdb&path=*',route=>{
      if(++attempts<=3)return route.fulfill({status:503,json:{}});
      return route.fulfill({json:{episodes:Array.from({length:2095},(_,i)=>({episode_number:i+1,runtime:21}))}});
    });
    const calculate=()=>page.evaluate(async()=>{
      const previous=SHOWS;
      SHOWS=[{id:99,tmdbId:99991}];
      try{await updateWatchTime()}finally{SHOWS=previous}
    });
    await calculate();
    assert.equal(await total(),2095*21);
    await calculate();
    assert.equal(await total(),8380*21);
    await calculate();
    assert.equal(attempts,7);
    assert.equal(await total(second),0);
    await first.request.post(endpoint+'show_delete',{headers:headersAdmin,data:{showId:99}});
    assert.equal(await total(),0);
    await page.unroute('**/api.php?action=tmdb&path=*');
    assert.deepEqual(await page.locator('.profile-overview h2,.profile-group-title h2').allTextContents(),['Tu actividad','Estado de tus títulos','Mis series','Mis películas']);
    for(const width of [375,1280]){
      await page.setViewportSize({width,height:800});
      const [a,b,c]=await page.evaluate(()=>['.profile-copy h1','.profile-activity h2','.overview-genres h3'].map(s=>parseFloat(getComputedStyle(document.querySelector(s)).fontSize)));
      assert.ok(a>b&&b>c);
    }
    await page.locator('.profile-head [data-action="toggle-profile-edit"]').click();
    await page.locator('#profileTheme').selectOption('dark');
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
    await page.reload();
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
    await page.locator('.bottom-nav [data-view="profile"]').click();
    assert.equal(await page.locator('#profileTheme').count(),0);
    assert.equal(await page.locator('.profile-head .stats').count(),0);
    await page.locator('.profile-head [data-action="toggle-profile-edit"]').click();
    assert.equal(await page.locator('#profileTheme').inputValue(),'dark');
    await page.locator('[data-view="profile"]').filter({hasText:'Volver al perfil'}).click();
    assert.equal(await page.locator('text=Días con actividad').count(),0);
    assert.equal(await page.locator('text=Valoración media').count(),0);
    assert.equal(await page.locator('text=Equivalencia aproximada:').count(),0);
    assert.equal(await page.locator('#changePasswordForm').count(),0);
    await page.locator('.profile-head [data-action="toggle-profile-edit"]').click();
    await page.locator('#profileForm').waitFor({state:'visible'});
    assert.equal(await page.locator('.profile-content-group').count(),0);
    assert.equal(await page.locator('#changePasswordForm').count(),1);
    await page.locator('[data-view="profile"]').filter({hasText:'Volver al perfil'}).click();
    assert.equal(await page.locator('.search kbd').count(),0);
    assert.equal(await page.locator('.search svg').count(),1);
    await page.route('**/api.php?action=image*',route=>route.fulfill({status:502,json:{error:'Image unavailable'}}));
    await page.route('https://image.tmdb.org/t/p/w500/test.jpg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>'}));
    await page.evaluate(()=>{
      app.insertAdjacentHTML('beforeend',`<img id="poster-test" src="${safeImage('https://image.tmdb.org/t/p/w500/test.jpg')}">`);
    });
    try{await page.waitForFunction(()=>{const image=document.querySelector('#poster-test');return image?.src==='https://image.tmdb.org/t/p/w500/test.jpg'&&image.naturalWidth>0},{},{timeout:5000})}catch(error){console.error(await page.locator('#poster-test').evaluate(image=>({html:image.outerHTML,direct:directPosterUrl(image.src)})));throw error}
    assert.equal(await page.evaluate(()=>directPosterUrl('https://evil.example/t/p/w500/test.jpg')),'');
    await page.evaluate(async()=>{
      SHOWS.push({id:20000088,contentType:'movie',title:'Película de prueba',episodes:1,poster:'icon.svg',backdrop:'',desc:'Prueba',rating:7});
      state.watching[20000088]=1;state.watchedEpisodes[20000088]=['1-1'];
      await openShow(20000088);
    });
    await page.locator('#personalRating').selectOption('8');
    await page.locator('[data-rating-status]').filter({hasText:'Tu valoración está guardada'}).waitFor();
    const rated=await (await first.request.get('http://127.0.0.1:4297/api.php?action=data')).json();
    assert.equal(rated.state.ratings[20000088],8);
    await page.evaluate(()=>dialog.close());
    const other=await (await second.request.get('http://127.0.0.1:4297/api.php?action=data')).json();
    assert.equal(other.state.profile.theme,'light');
    assert.equal((await first.request.post('http://127.0.0.1:4297/api.php?action=theme',{headers:{'X-CSRF-Token':token},data:{theme:'invalid'}})).status(),422);
    assert.equal((await first.request.post('http://127.0.0.1:4297/api.php?action=theme',{data:{theme:'light'}})).status(),403);
    await page.setViewportSize({width:390,height:844});
    const gradients=await page.evaluate(()=>[...document.querySelectorAll('*')].filter(el=>el.getClientRects().length&&getComputedStyle(el).backgroundImage.includes('gradient')).length);
    assert.equal(gradients,0);
    await page.screenshot({path:path.join(os.tmpdir(),'maraton-dark-profile.png'),fullPage:true});
    await page.evaluate(()=>render('profile-edit'));
    await page.locator('#profileTheme').selectOption('light');
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
    await page.route('**/api.php?action=theme',route=>route.fulfill({status:500,json:{error:'Error de prueba'}}));
    await page.locator('#profileTheme').selectOption('dark');
    await page.locator('#themeSaveStatus').filter({hasText:'Error de prueba'}).waitFor();
    assert.equal(await page.locator('#profileTheme').inputValue(),'light');
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'light');
    await page.evaluate(()=>{SHOWS=[{id:100,title:'Serie',episodes:10,seasons:1,poster:'icon.svg',backdrop:'icon.svg'}];state.watching={100:1};state.watchlist=[100];render('home')});
    assert.equal(await page.locator('h2').filter({hasText:'Tu lista'}).count(),0);
    assert.deepEqual(await page.evaluate(()=>state.watchlist),[100]);
    assert.equal(await page.locator('.bottom-nav button').count(),4);
    assert.equal(await page.locator('.bottom-nav [data-view="library"]').count(),0);
    await page.evaluate(()=>{
      SHOWS=Array.from({length:8},(_,i)=>({id:100+i,contentType:'tv',title:'Serie '+i,episodes:2,seasonMeta:[{number:1,count:2}],poster:'icon.svg'}));
      state.watchlist=[];state.watching={};state.watchedEpisodes={};state.showStatus={};
      for(const show of SHOWS){state.watching[show.id]=1;state.watchedEpisodes[show.id]=['1-1']}
      render('profile');
    });
    const expand=page.locator('[data-library-open="watching"][data-library-media="tv"]');
    assert.equal(await page.locator('[data-profile-media="tv"] .poster-card').count(),6);
    await expand.click();
    assert.equal(await page.locator('[data-profile-media="tv"] .poster-card').count(),8);
    assert.equal(await page.evaluate(()=>currentView),'profile');
    await page.locator('[data-profile-media="tv"] .poster-card').last().click();
    await page.locator('#showDialog .dialog-close').click();
    await page.waitForFunction(()=>!dialog.open);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('[data-profile-media="tv"] .poster-card').count(),8);
    assert.equal(await expand.getAttribute('aria-expanded'),'true');
    await expand.click();
    assert.equal(await page.locator('[data-profile-media="tv"] .poster-card').count(),6);
    assert.equal(await page.getByText('Las estadísticas se calculan con tu actividad guardada.').count(),0);
    await page.evaluate(()=>render('profile-edit'));
    assert.equal(await page.getByLabel('Correo',{exact:true}).count(),1);
    assert.equal(await page.getByText('Se guardará un recorte cuadrado.',{exact:false}).count(),0);
    assert.equal(await page.locator('#profileTheme option[value="dark"]').textContent(),'Activado');
    assert.equal(await page.locator('#profileTheme option[value="light"]').textContent(),'Desactivado');
    const deviceB=await browser.newContext(),deviceC=await browser.newContext();
    async function loginDevice(context,password){const s=await(await context.request.get('http://127.0.0.1:4297/api.php?action=status')).json();return context.request.post('http://127.0.0.1:4297/api.php?action=login',{headers:{'X-CSRF-Token':s.csrfToken},data:{username:'mooncat',password}})}
    const bLogin=await loginDevice(deviceB,'TestPassword123!');assert.equal(bLogin.status(),200);const bToken=(await bLogin.json()).csrfToken;
    assert.equal((await loginDevice(deviceC,'TestPassword123!')).status(),200);
    const before=await(await first.request.get('http://127.0.0.1:4297/api.php?action=data')).json();
    const security=await(await first.request.get('http://127.0.0.1:4297/api.php?action=status')).json();
    const change=await first.request.post('http://127.0.0.1:4297/api.php?action=change_password',{headers:{'X-CSRF-Token':security.csrfToken},data:{currentPassword:'TestPassword123!',newPassword:'ChangedPassword456!'}});
    assert.equal(change.status(),200,await change.text());
    assert.equal((await deviceB.request.post('http://127.0.0.1:4297/api.php?action=profile',{headers:{'X-CSRF-Token':bToken},data:{name:'Unauthorized'}})).status(),401);
    assert.equal((await deviceC.request.get('http://127.0.0.1:4297/api.php?action=data')).status(),401);
    assert.equal((await first.request.get('http://127.0.0.1:4297/api.php?action=data')).status(),200);
    assert.equal((await second.request.get('http://127.0.0.1:4297/api.php?action=data')).status(),200);
    assert.equal((await loginDevice(deviceB,'TestPassword123!')).status(),401);
    assert.equal((await loginDevice(deviceB,'ChangedPassword456!')).status(),200);
    const after=await(await first.request.get('http://127.0.0.1:4297/api.php?action=data')).json();assert.deepEqual(after.state,before.state);
    await deviceB.close();await deviceC.close();
    console.log('theme_profile_tests=ok; password change invalidates other sessions, preserves current and unrelated accounts, rejects old password and preserves data');
  } finally {
    if(browser)await browser.close();
    server.kill();
    await new Promise(resolve=>server.once('exit',resolve));
    fs.rmSync(directory,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1});
