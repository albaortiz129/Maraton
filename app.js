let SHOWS=[];
const defaultState={watching:{},watchlist:[],watched:{},watchedEpisodes:{},showStatus:{},ratings:{},history:[],profile:{bio:'',avatarColor:'#ff2d74'},name:''};
let state=structuredClone(defaultState);
let tmdbToken='server'; // Availability flag only; credentials stay on the server.
let currentView='home';
const expandedProfileSections=new Set();
let libraryFilter='all',libraryMediaFilter='all',discoverLoading=false,homeRecommendationsLoading=false;
let pendingPrevious=null,previousCheck=0;
const tmdbCache=new Map();
const app=document.querySelector('#app'), dialog=document.querySelector('#showDialog'), importDialog=document.querySelector('#importDialog'), toast=document.querySelector('#toast');
const authScreen=document.querySelector('#authScreen'),authForm=document.querySelector('#authForm');let authMode='register',currentUser=null,csrfToken='',passwordResetAvailable=false,resetToken=new URLSearchParams(location.search).get('reset')||'';
let saveInFlight=Promise.resolve(),saveRevision=0,lastSavedRevision=0,serverSaveTimer=null,serverSavePending=false;
const esc=value=>String(value??'').replace(/[&<>'"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
const safeImage=value=>{try{const url=new URL(String(value),location.href);if(url.origin==='https://image.tmdb.org'&&/^\/t\/p\/(?:w500|original)\/[a-zA-Z0-9._-]+$/.test(url.pathname))return esc(`./api.php?action=image&path=${encodeURIComponent(url.pathname)}`);return url.origin===location.origin?esc(url.href):'icon.svg'}catch{return'icon.svg'}};
const ensureState=value=>{const next=value&&typeof value==='object'?value:{};next.watching=next.watching&&typeof next.watching==='object'?next.watching:{};next.watchlist=Array.isArray(next.watchlist)?next.watchlist:[];next.watchedEpisodes=next.watchedEpisodes&&typeof next.watchedEpisodes==='object'?next.watchedEpisodes:{};next.showStatus=next.showStatus&&typeof next.showStatus==='object'?next.showStatus:{};next.ratings=next.ratings&&typeof next.ratings==='object'?next.ratings:{};next.history=Array.isArray(next.history)?next.history.slice(0,200):[];next.profile=next.profile&&typeof next.profile==='object'?next.profile:{bio:'',avatarColor:'#ff2d74'};for(let id=1;id<=12;id++){delete next.watching[id];delete next.watchedEpisodes[id];delete next.showStatus[id];delete next.ratings[id]}next.watchlist=next.watchlist.filter(id=>Number(id)>12);next.history=next.history.filter(item=>Number(item.showId)>12);if(next.profile.bio==='Amante de las buenas historias')next.profile.bio='';return next};
async function refreshSecurityContext(){const response=await fetch('./api.php?action=status',{cache:'no-store',credentials:'same-origin'}),status=await response.json().catch(()=>({}));if((status.user?.id??null)!==(currentUser?.id??null)){location.reload();throw new Error('La sesión ha cambiado.')}csrfToken=status.csrfToken||'';return status}
async function apiFetch(url,options={}){const makeOptions=()=>({...options,credentials:'same-origin',headers:{...(options.headers||{}),...(options.method&&options.method!=='GET'?{'X-CSRF-Token':csrfToken}:{})}});let response=await fetch(url,makeOptions());if(response.status!==403||!options.method||options.method==='GET')return response;const status=await refreshSecurityContext();if(!status.csrfToken)return response;return fetch(url,makeOptions())}
const showPayload=id=>SHOWS.find(show=>show.id==id)||null;
async function persistTrackRow(id){const show=showPayload(id),response=await apiFetch('./api.php?action=track',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({showId:Number(id),show,status:state.showStatus[id]||'watching',isTracking:Object.prototype.hasOwnProperty.call(state.watching,String(id)),inWatchlist:state.watchlist.includes(Number(id)),rating:state.ratings[id]??null})}),result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'No se pudo guardar la serie');return result}
async function persistDeleteShow(id){const response=await apiFetch('./api.php?action=show_delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({showId:Number(id)})}),result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'No se pudo eliminar la serie');scheduleWatchTime();return result}
async function persistEpisodeRow(id,season,episode,watched){const response=await apiFetch('./api.php?action=episode',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({showId:Number(id),season:Number(season),episode:Number(episode),watched,show:showPayload(id)})}),result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'No se pudo guardar el episodio');scheduleWatchTime();return result}
async function persistEpisodeBatch(id,episodes){const response=await apiFetch('./api.php?action=episodes_bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({showId:Number(id),episodes,show:showPayload(id)})}),result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'No se pudieron guardar los episodios');scheduleWatchTime();return result}
const serverSnapshot=()=>{const used=new Set([...Object.keys(state.watching).map(Number),...state.watchlist.map(Number)]);return{state,catalog:SHOWS.filter(show=>used.has(Number(show.id))&&(show.tmdbId||show.manual===true))}};
const backupKey=()=>currentUser?`maraton-backup-user-${Number(currentUser.id)}`:'';
const writeLocalBackup=(savedAt=Date.now())=>{const key=backupKey();if(!key)return;const snapshot=serverSnapshot(),catalog=snapshot.catalog.map(show=>{const{seasonEpisodeNumbers,...compact}=show;return compact}),backup={savedAt,state:snapshot.state,catalog};try{localStorage.setItem(key,JSON.stringify(backup))}catch{try{localStorage.setItem(key,JSON.stringify({savedAt,state:snapshot.state,catalog:[]}))}catch{try{localStorage.removeItem(key)}catch{}}}};
const readLocalBackup=()=>{const key=backupKey();if(!key)return null;try{const value=JSON.parse(localStorage.getItem(key)||'null');return value&&typeof value==='object'?value:null}catch{return null}};
const activityScore=value=>{if(!value||typeof value!=='object')return 0;return Object.keys(value.watching||{}).length+(value.watchlist||[]).length+Object.values(value.watchedEpisodes||{}).reduce((sum,items)=>sum+(Array.isArray(items)?items.length:0),0)};
const persistServer=()=>{const revision=++saveRevision,snapshot=JSON.stringify(serverSnapshot());saveInFlight=saveInFlight.catch(()=>{}).then(async()=>{const response=await apiFetch('./api.php?action=data',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},body:snapshot}),result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'No se pudo guardar');lastSavedRevision=revision;if(revision===saveRevision)writeLocalBackup(Date.parse(result.savedAt)||Date.now());scheduleWatchTime();return result}).catch(error=>{showToast(`Error al guardar: ${error.message}`);throw error});return saveInFlight};
const flushSave=()=>{clearTimeout(serverSaveTimer);serverSaveTimer=null;if(!serverSavePending)return saveInFlight;serverSavePending=false;return persistServer()};
const save=()=>writeLocalBackup();
async function persistProfile(email,currentPassword,name,bio,avatarColor){const response=await apiFetch('./api.php?action=profile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,email,bio,avatarColor,currentPassword})}),result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'No se pudo guardar el perfil');return result}

const showToast=m=>{toast.textContent=m;toast.classList.add('show');setTimeout(()=>toast.classList.remove('show'),1800)};

const mediaType=show=>show?.contentType==='movie'?'movie':'tv';
const tmdbImage=(path,size='w500')=>path?`https://image.tmdb.org/t/p/${size}${path}`:'';
const posterMissing=show=>!show?.poster||show.poster==='icon.svg';
const fromTmdb=(x,type=x.media_type==='movie'?'movie':'tv')=>{const movie=type==='movie';return{id:(movie?20000000:10000000)+Number(x.id),tmdbId:Number(x.id),contentType:type,title:movie?(x.title||x.original_title):(x.name||x.original_name),year:String(movie?x.release_date:x.first_air_date||'').slice(0,4)||'—',genre:(x.genres||[]).map(g=>g.name).join(', ')||(movie?'Película':'Serie'),poster:tmdbImage(x.poster_path||x.backdrop_path)||'icon.svg',backdrop:tmdbImage(x.backdrop_path,'original'),rating:Number(x.vote_average||0).toFixed(1),seasons:movie?0:x.number_of_seasons||0,episodes:movie?1:x.number_of_episodes||0,runtime:movie?Number(x.runtime)||0:0,desc:x.overview||'Sin descripción disponible.',seasonMeta:movie?[]:(x.seasons||[]).filter(s=>s.season_number>0).map(s=>({number:s.season_number,count:s.episode_count,name:s.name})),nextEpisode:!movie&&x.next_episode_to_air?{season:x.next_episode_to_air.season_number,episode:x.next_episode_to_air.episode_number,name:x.next_episode_to_air.name,date:x.next_episode_to_air.air_date}:null,status:x.status||'',metadataCheckedAt:Array.isArray(x.seasons)||x.runtime!==undefined?Date.now():undefined}};
async function tmdb(path){if(tmdbCache.has(path))return tmdbCache.get(path);const request=apiFetch('./api.php?action=tmdb&path='+encodeURIComponent(path)).then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error||'No se pudo consultar el catálogo');return data}).catch(error=>{tmdbCache.delete(path);throw error});tmdbCache.set(path,request);return request}
async function enrichMissingPosters(items){await Promise.all(items.filter(show=>show.tmdbId&&posterMissing(show)).map(async show=>{try{const images=await tmdb(`/${mediaType(show)}/${Number(show.tmdbId)}/images?include_image_language=es,en,null`),posters=[...(images.posters||[])].sort((a,b)=>Number(b.vote_count||0)-Number(a.vote_count||0)||Number(b.vote_average||0)-Number(a.vote_average||0)),path=posters[0]?.file_path||(images.backdrops||[])[0]?.file_path;if(path)show.poster=tmdbImage(path)}catch{}finally{show.posterCheckedAt=Date.now()}}));return items}
function storeShows(items){items.forEach(show=>{const clean=Object.fromEntries(Object.entries(show).filter(([,value])=>value!==undefined)),index=SHOWS.findIndex(item=>item.id===clean.id);if(index>=0){const previous=SHOWS[index],merged={...previous,...clean};if(posterMissing(clean)&&!posterMissing(previous))merged.poster=previous.poster;SHOWS[index]=merged}else SHOWS.push(clean)})}
const cleanSearchText=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const SEARCH_ALIASES={
  'cuatro manos dos sonatas':['Four Hands, Two Sonatas'],
  'la boda de las luciernagas':['Hotaru no Yomeiri','Firefly Wedding','ホタルの嫁入り'],
  'boda de las luciernagas':['Hotaru no Yomeiri','Firefly Wedding','ホタルの嫁入り']
};
function fallbackSearchQueries(query){const clean=cleanSearchText(query),key=clean.toLocaleLowerCase('es'),aliases=SEARCH_ALIASES[key]||[],first=String(query).split(/[,;:–—-]/)[0].trim(),words=clean.split(/\s+/).filter(Boolean),short=words.length>3?words.slice(0,Math.ceil(words.length/2)).join(' '):'';return [...new Set([...aliases,clean,first,short].filter(value=>value&&value.toLocaleLowerCase('es')!==String(query).trim().toLocaleLowerCase('es')))].slice(0,4)}
async function searchTmdb(query){
 const key=cleanSearchText(query).toLocaleLowerCase('es'),aliases=SEARCH_ALIASES[key]||[];
 const queries=[...new Set([...aliases,query,...fallbackSearchQueries(query)])];
 const requests=queries.flatMap(value=>['movie','tv'].map(type=>({type,path:`/search/${type}?query=${encodeURIComponent(value)}&language=es-ES&include_adult=false`})));
 const responses=await Promise.allSettled(requests.map(request=>tmdb(request.path)));
 const batches=responses.flatMap((result,index)=>result.status==='fulfilled'?(result.value.results||[]).map(item=>({...item,media_type:requests[index].type})):[]);
 if(!responses.some(result=>result.status==='fulfilled'))throw responses[0].reason;
 const seen=new Set(),names=[query,...aliases].map(value=>cleanSearchText(value).toLowerCase());
 const score=item=>{const titles=[item.title,item.name,item.original_title,item.original_name].filter(Boolean).map(value=>cleanSearchText(value).toLowerCase());return titles.some(title=>names.includes(title))?2:titles.some(title=>names.some(name=>title.includes(name)))?1:0};
 const raw=batches.filter(item=>{const id=`${item.media_type}-${item.id}`;return !seen.has(id)&&seen.add(id)}).sort((a,b)=>score(b)-score(a));
 const items=raw.slice(0,60).map(item=>fromTmdb(item,item.media_type));
 storeShows(items);
 // Do not hold search results behind slow optional image lookups.
 return items.map(item=>SHOWS.find(show=>show.id===item.id)||item);
}
function nextManualId(){let id;do{id=30000000+crypto.getRandomValues(new Uint32Array(1))[0]%10000000}while(SHOWS.some(show=>show.id===id));return id}
function manualSearchAction(query){return `<aside class="manual-search"><div><strong>¿No aparece el título?</strong><p>Puedes añadirlo a mano.</p></div><button class="btn secondary" data-action="manual-add" data-query="${esc(query)}">Añadir manualmente</button></aside>`}
function openManualTitleForm(query='',editId=0){const existing=SHOWS.find(show=>show.id===Number(editId)&&show.manual===true),movie=existing?.contentType==='movie',counts=(existing?.seasonMeta||[]).map(season=>Number(season.count)||0).join(', ');dialog.querySelector('#dialogContent').innerHTML=`<button class="dialog-close" data-action="close" aria-label="Cerrar">X</button><div class="manual-title-head"><p class="eyebrow">Título fuera de TMDB</p><h2>${existing?'Editar título manual':'Añadir título manualmente'}</h2><p>Solo tú verás este título.</p></div><form id="manualTitleForm" class="dialog-body manual-title-form" data-id="${Number(existing?.id)||0}"><label>Título<input name="title" required maxlength="180" value="${esc(existing?.title||query)}" placeholder="Nombre de la serie o película"></label><div class="manual-form-grid"><label>Tipo<select name="contentType"><option value="tv" ${movie?'':'selected'}>Serie</option><option value="movie" ${movie?'selected':''}>Película</option></select></label><label>Año<input name="year" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" value="${esc(existing?.year==='—'?'':existing?.year||'')}" placeholder="2026"></label></div><div data-manual-series-fields ${movie?'hidden':''}><label>Episodios de cada temporada<input name="episodeCounts" inputmode="numeric" value="${esc(counts)}" placeholder="Ejemplo: 12, 10, 8"></label><small>Escribe una cantidad por temporada y sepáralas con comas. Podrás editarla después si anuncian más episodios.</small></div><label>Descripción opcional<textarea name="description" maxlength="500" rows="3">${esc(existing?.desc||'')}</textarea></label><div class="actions"><button class="btn" type="submit">${existing?'Guardar cambios':'Añadir a mi biblioteca'}</button><button class="btn secondary" type="button" data-action="close">Cancelar</button></div></form>`;if(!dialog.open)dialog.showModal()}
const posterCard=s=>`<button class="poster-card" data-show="${Number(s.id)||0}"><img src="${esc(directPosterUrl(s.poster))||safeImage(s.poster)}" data-fallback-src="${safeImage(s.backdrop||'icon.svg')}" alt="Póster de ${esc(s.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"><span class="badge">★ ${esc(s.rating)}</span><span class="poster-overlay"><b>${esc(s.title)}</b><small>${mediaType(s)==='movie'?'Película':'Serie'} · ${esc(s.year)} · ${esc(s.genre)}</small></span></button>`;
function directPosterUrl(value){try{const url=new URL(value,location.href),path=url.origin===location.origin&&url.pathname.endsWith('/api.php')?url.searchParams.get('path'):url.origin==='https://image.tmdb.org'?url.pathname:'';return /^\/t\/p\/(?:w500|original)\/[a-zA-Z0-9._-]+$/.test(path||'')?'https://image.tmdb.org'+path:''}catch{return''}}
const posterRepairs=new Map();
async function repairPoster(image){
 const id=Number(image.closest('[data-show]')?.dataset.show),show=SHOWS.find(item=>item.id===id);
 if(!show?.tmdbId||!tmdbToken)return false;
 if(!posterRepairs.has(id))posterRepairs.set(id,(async()=>{
  const images=await tmdb(`/${mediaType(show)}/${Number(show.tmdbId)}/images`);
  const candidates=[...(images.posters||[]),...(images.backdrops||[])].sort((a,b)=>Number(b.vote_count||0)-Number(a.vote_count||0));
  const failed=directPosterUrl(image.src);
  const candidate=candidates.find(item=>tmdbImage(item.file_path)!==failed);
  if(!candidate)return '';
  const poster=tmdbImage(candidate.file_path);storeShows([{...show,poster}]);return poster;
 })().catch(()=>''));
 const poster=await posterRepairs.get(id);
 if(poster&&image.isConnected){image.dataset.repaired='1';image.src=poster;return true}return false;
}
document.addEventListener('error',async event=>{
 const image=event.target;if(!(image instanceof HTMLImageElement))return;
 const direct=directPosterUrl(image.src);
 if(direct&&image.src===direct&&!image.dataset.proxyTried&&!image.dataset.directTried){image.dataset.proxyTried='1';image.dataset.directTried='1';image.src='./api.php?action=image&path='+encodeURIComponent(new URL(direct).pathname);return}
 if(direct&&!image.dataset.directTried&&image.src!==direct){image.dataset.directTried='1';image.src=direct;return}
 if(!image.dataset.repairTried){image.dataset.repairTried='1';if(await repairPoster(image))return}
 const fallback=image.dataset.fallbackSrc;
 if(fallback&&!image.dataset.backdropTried){image.dataset.backdropTried='1';image.src=directPosterUrl(fallback)||fallback;return}
 if(!image.src.endsWith('/icon.svg'))image.src=safeImage('icon.svg');
},true);
let posterRepairTimer;
new MutationObserver(()=>{
 clearTimeout(posterRepairTimer);
 posterRepairTimer=setTimeout(()=>{
  const missing=[...app.querySelectorAll('img')].filter(image=>image.src.endsWith('/icon.svg')&&!image.dataset.repairTried);
  async function worker(){for(let image;image=missing.shift();){image.dataset.repairTried='1';await repairPoster(image)}}
  for(let i=0;i<3;i++)worker();
 },100);
}).observe(app,{childList:true,subtree:true});
function applyTheme(){
 const theme=state.profile?.theme==='dark'?'dark':'light';
 document.documentElement.dataset.theme=theme;
 document.querySelector('meta[name="theme-color"]')?.setAttribute('content',theme==='dark'?'#24282d':'#f7f5f2');
}
function themeSettings(){
 return `<section class="settings-card theme-settings"><div><p class="eyebrow">Apariencia</p><h2>Modo oscuro</h2></div><label for="profileTheme">Estado</label><select id="profileTheme"><option value="light" ${state.profile?.theme!=='dark'?'selected':''}>Desactivado</option><option value="dark" ${state.profile?.theme==='dark'?'selected':''}>Activado</option></select><p id="themeSaveStatus" role="status" aria-live="polite"></p></section>`;
}
let themeSaving=false;
document.addEventListener('change',async event=>{
 if(event.target.id!=='profileTheme'||themeSaving)return;
 const select=event.target,theme=select.value,previous=state.profile?.theme==='dark'?'dark':'light';
 themeSaving=true;select.disabled=true;
 const status=document.querySelector('#themeSaveStatus');
 status.textContent='Guardando…';
 try{
  const response=await apiFetch('./api.php?action=theme',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme})});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'No se pudo guardar el modo de color');
  state.profile.theme=result.theme;applyTheme();save();status.textContent='Preferencia guardada en tu perfil';
 }catch(error){select.value=previous;status.textContent=error.message;showToast(error.message)}
 finally{themeSaving=false;select.disabled=false}
});
function home(){
 const watching=Object.entries(state.watching).map(([id,n])=>[SHOWS.find(s=>s.id==id),n]).filter(x=>x[0]&&showCategory(x[0])==='watching');
 const featured=watching[0]?.[0];
 return featured?`<section class="hero" style="background-image:url('${safeImage(featured.backdrop)}')"><div class="hero-content"><p class="eyebrow">Continúa viendo</p><h1>${esc(featured.title)}</h1><p>${Math.max(0,Number(featured.episodes)-Number(state.watching[featured.id]||0))} episodios pendientes.</p><div class="actions"><button class="btn" data-show="${Number(featured.id)}">▶ Continuar</button></div></div></section>
 <div class="section-head"><div><h2>Continúa viendo</h2></div></div>
 <section class="continue-grid">${watching.map(([s,n])=>{const next=nextUnwatched(s);return`<button class="continue-card" data-show="${Number(s.id)||0}"><img src="${safeImage(s.poster)}" alt=""><span class="continue-info"><small class="eyebrow">${next?`T${next.season} · E${next.episode}`:'Al día'}</small><h3>${esc(s.title)}</h3><p>${Math.max(0,Number(s.episodes)-Number(n))} episodios pendientes</p><span class="progress"><i style="width:${Math.max(0,Math.min(100,Number(n)/Number(s.episodes)*100||0))}%"></i></span></span></button>`}).join('')}</section>
 `:`<section class="hero empty-hero"><div class="hero-content"><p class="eyebrow">Tu biblioteca</p><h1>¿Qué estás viendo?</h1><p>${tmdbToken?'Busca una serie o película para añadirla a tu lista.':'Conecta TMDB desde tu perfil para buscar series y guardar tu progreso.'}</p><div class="actions"><button class="btn" data-view="${tmdbToken?'discover':'profile'}">${tmdbToken?'Buscar series':'Configurar TMDB'}</button></div></div></section>`;
}
function discover(query='',results=null,loading=false){const q=query.toLowerCase();results=results||SHOWS.filter(s=>`${s.title} ${s.genre}`.toLowerCase().includes(q));return `<div class="section-head"><div><h1>${q?'Resultados':'Descubrir'}</h1><p class="muted">${loading?'<span class="spinner"></span> Buscando en TMDB…':tmdbToken?`${results.length} títulos encontrados · búsqueda ampliada`:'Puedes buscar tus títulos guardados o añadir uno manualmente'}</p></div></div><section class="poster-grid">${loading?'':results.map(posterCard).join('')||`<div class="empty">${q?'No encontramos ese título en el catálogo.':'Escribe el nombre de una serie o película.'}</div>`}</section>${q?manualSearchAction(query):''}`}
async function loadDiscoverLanding(){if(!tmdbToken||discoverLoading||searchInput.value.trim())return;discoverLoading=true;app.innerHTML=discover('',[],true);try{const data=await tmdb('/trending/all/week?language=es-ES'),items=(data.results||[]).filter(item=>item.media_type==='tv'||item.media_type==='movie').slice(0,18).map(item=>fromTmdb(item,item.media_type));storeShows(items);if(currentView==='discover'&&!searchInput.value.trim())app.innerHTML=`<div class="section-head"><div><h1>Descubrir</h1><p class="muted">Series y películas en tendencia</p></div></div><section class="poster-grid">${items.map(posterCard).join('')}</section>`}catch(error){showToast(error.message)}finally{discoverLoading=false}}
function calendar(){const items=Object.keys(state.watching).map(id=>SHOWS.find(x=>x.id==id)).filter(s=>s?.nextEpisode?.date).sort((a,b)=>a.nextEpisode.date.localeCompare(b.nextEpisode.date));const fmt=d=>new Intl.DateTimeFormat('es-ES',{month:'short',timeZone:'UTC'}).format(new Date(`${d}T00:00:00Z`));return `<div class="section-head"><div><h1>Tu agenda</h1><p class="muted" id="calendarStatus">${tmdbToken?'Actualizando fechas con TMDB…':'Conecta TMDB para consultar las fechas reales'}</p></div></div><section class="calendar">${items.map(s=>`<article class="day"><div class="day-date"><span>${esc(fmt(s.nextEpisode.date))}</span><strong>${esc(s.nextEpisode.date.slice(8))}</strong></div><div class="episode-row"><img src="${safeImage(s.poster)}" alt=""><div><strong>${esc(s.title)}</strong><p>T${Number(s.nextEpisode.season)||0} · E${Number(s.nextEpisode.episode)||0}${s.nextEpisode.name?` — ${esc(s.nextEpisode.name)}`:''}</p></div></div></article>`).join('')||'<div class="empty">No hay próximos episodios anunciados para tus series.</div>'}</section>`}
function hasContinuousNumbering(show,watched=[]){const counts=new Map((show.seasonMeta||[]).map(item=>[Number(item.number),Number(item.count)||0]));if(Object.values(show.seasonEpisodeNumbers||{}).some(numbers=>Array.isArray(numbers)&&Number(numbers[0])>1))return true;return watched.some(key=>{const[season,episode]=String(key).split('-').map(Number);return episode>(counts.get(season)||Number.MAX_SAFE_INTEGER)})}
function episodeNumbersForSeason(show,season,continuous){const cached=show.seasonEpisodeNumbers?.[season.number];if(Array.isArray(cached)&&cached.length)return cached.map(Number).filter(number=>number>0);const first=continuous?(show.seasonMeta||[]).filter(item=>Number(item.number)<Number(season.number)).reduce((sum,item)=>sum+(Number(item.count)||0),0)+1:1;return Array.from({length:Number(season.count)||0},(_,index)=>first+index)}
function nextUnwatched(show){const watchedList=state.watchedEpisodes?.[show.id]||[],watched=new Set(watchedList),seasons=show.seasonMeta?.length?show.seasonMeta:[{number:1,count:Number(show.episodes)||0}],continuous=hasContinuousNumbering(show,watchedList);for(const season of seasons){for(const episode of episodeNumbersForSeason(show,season,continuous)){if(!watched.has(`${season.number}-${episode}`))return{season:Number(season.number),episode:Number(episode)}}}return null}
const knownEpisodeCount=show=>{if(mediaType(show)==='movie')return 1;const count=(show.seasonMeta||[]).reduce((sum,season)=>sum+(Number(season.count)||0),0);return count||Number(show.episodes)||0};
const isFinishedSeries=show=>['ended','canceled','cancelled'].includes(String(show.status||'').trim().toLowerCase());
const watchedCountForShow=show=>Math.max(new Set(state.watchedEpisodes?.[show.id]||[]).size,Number(state.watching?.[show.id])||0);
function onlyUndatedEpisodesRemain(show){if(!show.tmdbId||mediaType(show)==='movie')return false;const watched=new Set(state.watchedEpisodes?.[show.id]||[]),continuous=hasContinuousNumbering(show,[...watched]);let pending=0;for(const season of show.seasonMeta||[]){for(const episode of episodeNumbersForSeason(show,season,continuous)){const key=`${season.number}-${episode}`;if(watched.has(key))continue;pending++;if(show.nextEpisode?.date&&Number(show.nextEpisode.season)===Number(season.number)&&Number(show.nextEpisode.episode)===episode)return false;if(!Object.prototype.hasOwnProperty.call(show.episodeDates||{},key)||show.episodeDates[key]!==null)return false}}return pending>0}
function showCategory(show){const watched=watchedCountForShow(show),total=knownEpisodeCount(show),status=state.showStatus?.[show.id];if(watched<=0)return'watchlist';if(total>0&&watched>=total)return'completed';if(status==='dropped')return'dropped';if(onlyUndatedEpisodesRemain(show))return'completed';return'watching'}
async function refreshPendingEpisodeDates(show){
 if(!show.tmdbId||mediaType(show)==='movie'||watchedCountForShow(show)<=0)return;
 const watched=new Set(state.watchedEpisodes?.[show.id]||[]),continuous=hasContinuousNumbering(show,[...watched]);
 for(const season of show.seasonMeta||[]){
  if(show.seasonEpisodeNumbers?.[season.number]?.length!==Number(season.count))delete show.seasonEpisodeNumbers[season.number];
  const numbers=episodeNumbersForSeason(show,season,continuous);
  if(numbers.every(number=>watched.has(`${season.number}-${number}`)))continue;
  const path=`/tv/${Number(show.tmdbId)}/season/${Number(season.number)}?language=es-ES`;
  tmdbCache.delete(path);
  await loadSeasonEpisodes(show,season.number);
 }
}
function reconcileShowStatus(show){const id=String(show.id),category=showCategory(show),next=category==='completed'?'completed':category==='dropped'?'dropped':'watching',current=state.showStatus[id]||'watching',number=Number(show.id),listed=state.watchlist.includes(number),shouldList=category==='watchlist';if(shouldList&&!listed)state.watchlist.push(number);else if(!shouldList&&listed)state.watchlist.splice(state.watchlist.indexOf(number),1);state.showStatus[id]=next;return next!==current||listed!==shouldList}
async function refreshShowMetadata(old){tmdbCache.delete(`/${mediaType(old)}/${Number(old.tmdbId)}?language=es-ES`);const type=mediaType(old),previousCount=knownEpisodeCount(old),wasFinished=isFinishedSeries(old),details=fromTmdb(await tmdb(`/${type}/${Number(old.tmdbId)}?language=es-ES`),type),fresh={...old,...details,seasonEpisodeNumbers:old.seasonEpisodeNumbers||{}},catalogGrew=knownEpisodeCount(fresh)>previousCount||(wasFinished&&!isFinishedSeries(fresh)),tracked=Object.prototype.hasOwnProperty.call(state.watching,String(fresh.id))||state.watchlist.includes(Number(fresh.id));if(tracked)await refreshPendingEpisodeDates(fresh);storeShows([fresh]);const changed=tracked?reconcileShowStatus(fresh):false;if(tracked){save();await persistTrackRow(fresh.id)}return{show:fresh,changed,catalogGrew}}
async function refreshTrackedStatuses(){const tracked=Object.keys(state.watching).map(id=>SHOWS.find(show=>show.id==id)).filter(Boolean),limit=Date.now()-6*60*60*1000;let completed=0,reopened=0;for(const show of tracked){if(reconcileShowStatus(show)){if(showCategory(show)==='completed')completed++;save();persistTrackRow(show.id).catch(()=>{})}}if(!tmdbToken)return;const shows=tracked.filter(show=>{if(!show.tmdbId||Number(show.metadataCheckedAt||0)>=limit)return false;const category=showCategory(show);return category==='completed'||category==='watching'});for(const show of shows){const before=showCategory(show);try{const result=await refreshShowMetadata(show);if(result.changed){const after=showCategory(result.show);if(after==='completed')completed++;else if(before==='completed'&&after==='watching')reopened++}}catch{}}if(completed||reopened){if(!dialog.open&&currentView!=='discover')render(currentView);showToast([completed?`${completed} finalizada${completed===1?'':'s'}`:'',reopened?`${reopened} de nuevo en viendo`:``].filter(Boolean).join(' · '))}}
calendar=function(){const watching=Object.keys(state.watching).map(id=>SHOWS.find(show=>show.id==id)).filter(show=>show&&showCategory(show)==='watching'),continueItems=watching.map(show=>({show,next:nextAvailableEpisode(show)})).filter(item=>item.next),airing=Object.keys(state.watching).map(id=>SHOWS.find(show=>show.id==id)).filter(show=>show&&state.showStatus?.[show.id]!=='dropped'&&show.nextEpisode?.date>calendarToday()).sort((a,b)=>a.nextEpisode.date.localeCompare(b.nextEpisode.date)),fmt=date=>new Intl.DateTimeFormat('es-ES',{day:'numeric',month:'short',timeZone:'UTC'}).format(new Date(`${date}T00:00:00Z`));return `<div class="section-head"><div><h1>Próximos</h1><p class="muted" id="calendarStatus">${tmdbToken?'Episodios ya emitidos que tienes pendientes':'Conecta TMDB para actualizar episodios y emisiones'}</p></div></div><div class="section-head"><div><h2>Capítulos pendientes</h2><p class="muted">Puede que algún capítulo aún no esté en tu plataforma.</p></div></div><section class="next-watch-list">${continueItems.map(({show,next})=>`<article class="next-watch-card"><button class="next-watch-main" data-show="${Number(show.id)}"><img src="${safeImage(show.poster)}" alt=""><span><small>Ya emitido · Pendiente de ver</small><strong>${esc(show.title)}</strong><em>T${next.season} · E${next.episode}</em></span></button><button class="mark-next" data-action="episode-real" data-id="${Number(show.id)}" data-season="${next.season}" data-ep="${next.episode}"><span>✓</span> Marcar como visto</button></article>`).join('')||'<div class="empty"><h2>Estás al día</h2><p>No tienes capítulos pendientes.</p></div>'}</section><div class="section-head"><div><h2>Próximas emisiones</h2></div></div><section class="calendar">${airing.map(show=>`<article class="day"><div class="day-date"><strong>${esc(fmt(show.nextEpisode.date))}</strong></div><div class="episode-row"><img src="${safeImage(show.poster)}" alt=""><div><strong>${esc(show.title)}</strong><p>T${Number(show.nextEpisode.season)} · E${Number(show.nextEpisode.episode)}${show.nextEpisode.name?` — ${esc(show.nextEpisode.name)}`:''}</p></div></div></article>`).join('')||'<div class="empty">No hay nuevas fechas anunciadas.</div>'}</section>`}
function library(){const tracked=new Set([...Object.keys(state.watching).map(Number),...state.watchlist.map(Number)]),items=[...tracked].map(id=>SHOWS.find(show=>show.id===id)).filter(Boolean),mediaFilters=[['all','Todo'],['tv','Series'],['movie','Películas']],mediaItems=items.filter(show=>libraryMediaFilter==='all'||mediaType(show)===libraryMediaFilter),filters=[['all','Todas'],['watching','Viendo'],['completed','Finalizadas'],['watchlist','Ver más tarde'],['dropped','Ya no sigo']],visible=mediaItems.filter(show=>libraryFilter==='all'||showCategory(show)===libraryFilter);return `<div class="section-head"><div><h1>Biblioteca</h1><p class="muted">${items.length} ${items.length===1?'título guardado':'títulos guardados'}</p></div></div><div class="filter-chips media-filter-chips" role="tablist" aria-label="Filtrar por tipo">${mediaFilters.map(([key,label])=>`<button class="${libraryMediaFilter===key?'active':''}" data-library-media-filter="${key}" role="tab" aria-selected="${libraryMediaFilter===key}">${label}<span>${key==='all'?items.length:items.filter(show=>mediaType(show)===key).length}</span></button>`).join('')}</div><div class="filter-chips" role="tablist" aria-label="Filtrar por estado">${filters.map(([key,label])=>`<button class="${libraryFilter===key?'active':''}" data-library-filter="${key}" role="tab" aria-selected="${libraryFilter===key}">${label}<span>${key==='all'?mediaItems.length:mediaItems.filter(show=>showCategory(show)===key).length}</span></button>`).join('')}</div><section class="poster-grid library-grid">${visible.map(posterCard).join('')||'<div class="empty"><h2>No hay títulos aquí</h2><p>Cambia los filtros o añade contenido nuevo a tu biblioteca.</p></div>'}</section>`}
function profileInsights(){const ids=Object.keys(state.watching),episodes=Object.values(state.watching).reduce((sum,value)=>sum+(Array.isArray(value)?value.length:Number(value)||0),0),ratings=Object.values(state.ratings).map(Number).filter(Boolean),average=ratings.length?(ratings.reduce((a,b)=>a+b,0)/ratings.length).toFixed(1):'—',days=new Set(state.history.map(item=>String(item.at).slice(0,10))).size,genres={};ids.map(id=>SHOWS.find(show=>show.id==id)).filter(Boolean).forEach(show=>String(show.genre||'Otros').split(',').forEach(genre=>{const key=genre.trim();genres[key]=(genres[key]||0)+1}));const favorite=Object.entries(genres).sort((a,b)=>b[1]-a[1]).slice(0,3),statuses=[['watching','Viendo'],['completed','Finalizados'],['paused','En pausa'],['dropped','Ya no sigo']];return `<section class="profile-dashboard"><div class="metric-card"><small>Tiempo visto</small><strong data-watch-time>Calculando…</strong><small data-watch-detail></small></div><div class="metric-card"><span>✓</span><strong>${episodes}</strong><small>Capítulos y películas vistos</small></div></section><section class="profile-columns"><div class="settings-card profile-section"><h2>Estado de tus títulos</h2><div class="status-list">${statuses.map(([key,label])=>`<div><span>${label}</span><strong>${ids.filter(id=>(state.showStatus[id]||'watching')===key).length}</strong></div>`).join('')}<div><span>Para ver después</span><strong>${state.watchlist.length}</strong></div></div></div><div class="settings-card profile-section"><h3>Géneros favoritos</h3><div class="genre-list">${favorite.map(([genre,count])=>`<span>${esc(genre)} <b>${count}</b></span>`).join('')||'<p class="muted">Aún no hay datos.</p>'}</div></div></section>${statuses.map(([key,label])=>{const shows=ids.filter(id=>(state.showStatus[id]||'watching')===key).map(id=>SHOWS.find(show=>show.id==id)).filter(Boolean);return shows.length?`<div class="section-head compact"><div><h2>${label}</h2><p class="muted">${shows.length} ${shows.length===1?'título':'títulos'}</p></div></div><section class="poster-grid profile-shelf">${shows.map(posterCard).join('')}</section>`:''}).join('')}`}
async function refreshCalendar(){if(!tmdbToken)return;const shows=Object.keys(state.watching).map(id=>SHOWS.find(s=>s.id==id)).filter(s=>s?.tmdbId&&mediaType(s)==='tv');for(const old of shows){try{await refreshShowMetadata(old)}catch{}}if(currentView==='calendar'){app.innerHTML=calendar();const p=document.querySelector('#calendarStatus');if(p)p.textContent='Fechas y estados actualizados desde TMDB'}}
function profile(){const watched=Object.values(state.watching).reduce((a,b)=>a+(Array.isArray(b)?b.length:Number(b)||0),0),name=String(state.name||currentUser?.name||'Usuario'),completed=Object.values(state.showStatus).filter(x=>x==='completed').length,history=state.history.slice(0,8);return `<section class="profile-head"><div class="profile-avatar" style="background:${esc(state.profile.avatarColor||'#ff2d74')}">${profileAvatar(name)}</div><div class="profile-copy"><h1>${esc(name)}</h1><span class="muted">@${esc(currentUser?.username||'local')}</span><p>${esc(state.profile.bio||'Añade una biografía a tu perfil')}</p></div><div class="profile-actions"><button class="btn secondary" data-action="toggle-profile-edit">Editar perfil</button><button type="button" class="text-btn" data-action="logout">Cerrar sesión</button></div><div class="stats"><div class="stat"><strong>${watched}</strong><span>VISTOS</span></div><div class="stat"><strong>${Object.keys(state.watching).length}</strong><span>Títulos</span></div><div class="stat"><strong>${completed}</strong><span>Finalizados</span></div></div></section><form id="profileForm" class="settings-card profile-form" hidden><p class="eyebrow">Datos personales</p><h2>Editar perfil</h2><label>Nombre<input name="name" maxlength="80" required value="${esc(name)}"></label><label>Correo<input name="email" type="email" maxlength="254" value="${esc(currentUser?.email||'')}" placeholder="tu@correo.com"></label><label>Biografía<textarea name="bio" maxlength="240" rows="3">${esc(state.profile.bio||'')}</textarea></label><label>Color del avatar<input name="avatarColor" type="color" value="${/^#[0-9a-f]{6}$/i.test(state.profile.avatarColor||'')?esc(state.profile.avatarColor):'#ff2d74'}"></label><div class="actions"><button class="btn" type="submit">Guardar perfil</button><button class="btn secondary" type="button" data-action="toggle-profile-edit">Cancelar</button></div></form><div class="section-head"><div><h2>Mis títulos</h2><p class="muted">Series y películas de tu biblioteca</p></div></div><section class="poster-grid">${Object.keys(state.watching).map(id=>SHOWS.find(s=>s.id==id)).filter(Boolean).map(posterCard).join('')||'<div class="empty">Todavía no has añadido ningún título.</div>'}</section><div class="settings-card"><p class="eyebrow">Actividad reciente</p><h2>Historial</h2><div class="activity-list">${history.map(item=>`<div><span>✓</span><p><b>${esc(item.title)}</b><small>${esc(item.episode)} · ${new Date(item.at).toLocaleDateString('es-ES')}</small></p></div>`).join('')||'<p class="muted">Tu actividad aparecerá aquí.</p>'}</div></div><footer class="catalog-credit"><small>Datos e imágenes de TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</small></footer>`}
function updateChrome(){const avatar=document.querySelector('.topbar .avatar'),name=String(state.name||currentUser?.name||currentUser?.username||'U');avatar.innerHTML=profileAvatar(name);avatar.style.background=state.profile?.avatarColor||'#ff2d74';avatar.setAttribute('title',`Perfil de ${name}`);if(currentView==='profile'&&state.history.length){const activity=app.querySelector('.activity-list');if(activity&&!activity.parentElement.querySelector('[data-action="clear-history"]'))activity.insertAdjacentHTML('afterend','<button class="text-btn danger-action" data-action="clear-history">Borrar historial de actividad</button>')}}
const recommendationsShell=()=>`<div class="section-head"><div><h2>Recomendaciones</h2><p class="muted">Según lo que has visto</p></div><button class="text-btn" data-view="discover">Descubrir más</button></div><section class="poster-grid" id="homeRecommendations"><div class="empty">${tmdbToken?'<span class="spinner"></span> Preparando recomendaciones…':'Conecta TMDB desde tu perfil para recibir recomendaciones.'}</div></section>`;
async function loadHomeRecommendations(){const target=document.querySelector('#homeRecommendations');if(!target||!tmdbToken||homeRecommendationsLoading)return;homeRecommendationsLoading=true;try{const used=new Set([...Object.keys(state.watching).map(Number),...state.watchlist.map(Number)]),seeds=state.history.map(item=>SHOWS.find(show=>show.id==item.showId)).filter(show=>show?.tmdbId).concat(SHOWS.filter(show=>used.has(Number(show.id))&&show.tmdbId)).filter((show,index,list)=>list.findIndex(item=>item.id===show.id)===index).slice(0,3),raw=[];for(const seed of seeds){const type=mediaType(seed),data=await tmdb(`/${type}/${seed.tmdbId}/recommendations?language=es-ES&page=1`);raw.push(...(data.results||[]).map(item=>({...item,media_type:type})));if(raw.length>=18)break}if(raw.length<8){const data=await tmdb('/trending/all/week?language=es-ES');raw.push(...(data.results||[]).filter(item=>item.media_type==='tv'||item.media_type==='movie'))}const seen=new Set(),items=raw.map(item=>fromTmdb(item,item.media_type==='movie'?'movie':'tv')).filter(show=>!used.has(Number(show.id))&&!seen.has(show.id)&&seen.add(show.id)).slice(0,12);storeShows(items);if(currentView==='home'&&document.querySelector('#homeRecommendations'))document.querySelector('#homeRecommendations').innerHTML=items.map(posterCard).join('')||'<div class="empty">No hay recomendaciones nuevas por ahora.</div>'}catch(error){if(currentView==='home'&&document.querySelector('#homeRecommendations'))document.querySelector('#homeRecommendations').innerHTML='<div class="empty">No se pudieron actualizar las recomendaciones.</div>'}finally{homeRecommendationsLoading=false}}
function organizeProfile(){app.querySelectorAll('.profile-shelf').forEach(shelf=>{const head=shelf.previousElementSibling;shelf.remove();if(head?.matches('.section-head.compact'))head.remove()});const historyCard=[...app.querySelectorAll('.settings-card')].find(card=>card.querySelector('h2')?.textContent==='Historial');historyCard?.remove();const tracked=new Set([...Object.keys(state.watching),...state.watchlist.map(String)]),recent=[];state.history.forEach(item=>{const id=String(item.showId);if(tracked.has(id)&&!recent.includes(id))recent.push(id)});const ids=[...recent,...[...tracked].filter(id=>!recent.includes(id))],all=ids.map(id=>SHOWS.find(show=>show.id==id)).filter(Boolean),series=all.filter(show=>mediaType(show)==='tv'),movies=all.filter(show=>mediaType(show)==='movie'),groups=[{type:'tv',title:'Mis series',description:'Tu seguimiento por capítulos',items:series,categories:[['watching','Viendo ahora','Series empezadas con capítulos pendientes'],['completed','Finalizadas','Series con todos los capítulos disponibles vistos'],['watchlist','Ver más tarde','Series que todavía no has empezado'],['dropped','Ya no sigo','Series que has dejado, conservando el progreso']]},{type:'movie',title:'Mis películas',description:'Películas pendientes y vistas',items:movies,categories:[['watchlist','Ver más tarde','Películas que tienes pendientes'],['completed','Vistas','Películas que ya has marcado como vistas']]}];const statusCard=[...app.querySelectorAll('.profile-section')].find(card=>card.querySelector('h2')?.textContent==='Estado de tus títulos'),statusList=statusCard?.querySelector('.status-list');if(statusList)statusList.innerHTML=`<div><span>Series</span><strong>${series.length}</strong></div><div><span>Películas</span><strong>${movies.length}</strong></div><div><span>Viendo ahora</span><strong>${series.filter(show=>showCategory(show)==='watching').length}</strong></div><div><span>Finalizados</span><strong>${all.filter(show=>showCategory(show)==='completed').length}</strong></div>`;const head=[...app.querySelectorAll('.section-head')].find(item=>item.querySelector('h2')?.textContent==='Mis títulos'),grid=head?.nextElementSibling;if(!head||!grid)return;const html=groups.map(group=>`<section class="profile-content-group" data-profile-media="${group.type}"><div class="profile-group-title"><div><h2>${group.title}</h2></div></div>${group.categories.map(([key,label,description])=>{const shows=group.items.filter(show=>showCategory(show)===key),expanded=expandedProfileSections.has(`${group.type}:${key}`),preview=expanded?shows:shows.slice(0,6);return `<div class="section-head compact"><div><h3>${label}</h3><p class="muted">${description}</p></div>${shows.length>6?`<button class="text-btn" data-library-open="${key}" data-library-media="${group.type}" data-expanded="${expanded}" aria-expanded="${expanded}">${expanded?'Ver menos':'Ver todas'}</button>`:''}</div><section class="poster-grid profile-shelf">${preview.map(posterCard).join('')||'<div class="empty">No hay títulos en esta categoría.</div>'}</section>`}).join('')}</section>`).join('');head.insertAdjacentHTML('beforebegin',html);head.remove();grid.remove()}
function syncProfileStats(){const shows=[...new Set([...Object.keys(state.watching),...state.watchlist.map(String)])].map(id=>SHOWS.find(show=>show.id==id)).filter(Boolean),stats=app.querySelectorAll('.profile-head .stat strong');if(stats.length>=3){stats[1].textContent=String(shows.length);stats[2].textContent=String(shows.filter(show=>showCategory(show)==='completed').length)}}
const durationRequests=new Map();
let nextDurationFetch=0;
async function fetchDurations(path,cacheKey,numbers){
  const url=path+'?language=es-ES';
  let data;
  if(!path.startsWith('/movie/')&&tmdbCache.has(url))data=await tmdbCache.get(url);
  else {
    const response=await apiFetch('./api.php?action=tmdb&path='+encodeURIComponent(url));
    if(!response.ok)throw new Error('TMDB');
    data=await response.json();
  }
  const values={};
  if(path.startsWith('/movie/'))values[0]=data.runtime;
  else for(const ep of data.episodes||[])values[ep.episode_number]=ep.runtime;
  if(numbers.some(n=>!values[n])){
    try{
      const [base,season]=path.split('/season/');
      const extra=await tmdb(base+'/durations');
      if(!season)values[0]=extra.runtime||null;
      else for(const ep of data.episodes||[]){
        const [runtime,date]=extra.episodes?.[season+'-'+ep.episode_number]||[];
        if(!values[ep.episode_number]&&runtime&&date&&date===ep.air_date)values[ep.episode_number]=runtime;
      }
    }catch{Object.defineProperty(values,'retry',{value:true})}
  }
  for(const n of numbers)values[n]??=null;
  try{localStorage.setItem(cacheKey,JSON.stringify({time:Date.now(),values,checked:!values.retry}))}catch{}
  return values;
}
let watchTimer,watchVersion=0,storedTime=null;
function scheduleWatchTime(delay=150,attempt=0){
  clearTimeout(watchTimer);
  const owner=currentUser?.id;
  watchTimer=setTimeout(()=>{
    if(currentUser?.id===owner)updateWatchTime(null,attempt).catch(()=>{});
  },delay);
}
function displayWatchTime(){
  const target=app.querySelector('[data-watch-time]');
  if(!target)return;
  const ready=storedTime&&storedTime.owner===currentUser?.id;
  const detail=app.querySelector('[data-watch-detail]');
  target.closest('.metric-card').hidden=false;
  if(!ready||(storedTime.pending&&!storedTime.minutes)){
    target.previousElementSibling.textContent='Tiempo visto';
    target.textContent='—';
    detail.hidden=true;
    return;
  }
  const minutes=storedTime.minutes;
  target.previousElementSibling.textContent=storedTime.pending?'Tiempo mínimo confirmado':'Tiempo visto';
  target.textContent=profileDuration(minutes);
  detail.hidden=minutes<1440;
  detail.textContent=detail.hidden?'':'Equivale a '+Math.floor(minutes/60).toLocaleString('es-ES',{useGrouping:true})+' horas'+(minutes%60?' y '+minutes%60+' minutos':'');
}
async function watchRequest(rows){
  const response=await apiFetch('./api.php?action=watch_time',rows?
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rows})}:{cache:'no-store'});
  if(!response.ok)throw new Error('No se pudo consultar el tiempo visto');
  return response.json();
}
async function updateWatchTime(initial=null,attempt=0){
  if(!currentUser)return;
  clearTimeout(watchTimer);
  const owner=currentUser.id,version=++watchVersion;
  const active=()=>currentUser?.id===owner&&version===watchVersion;
  try{
    await resolveWatchTime(initial,owner,active,attempt);
  }catch{
    if(active())scheduleWatchTime(Math.min(300000,15000*2**attempt),attempt+1);
  }
}
async function resolveWatchTime(initial,owner,active,attempt){
  let summary=initial??await watchRequest();
  let retry=false;
  if(!active())return;
  function publish(){
    storedTime={owner,minutes:summary.minutes,pending:summary.pending};
    displayWatchTime();
  }
  publish();
  // SQLite supplies only marks for which no duration has been saved yet.
  if(summary.missing.length){
    const catalog=new Map(SHOWS.map(show=>[Number(show.id),show]));
    const jobs=new Map(),rows=[];
    for(const [id,season,episode] of summary.missing){
      const show=catalog.get(id),movie=mediaType(show)==='movie';
      if(!show)continue;
      if(!show.tmdbId||show.manual)continue;
      const path=movie?'/movie/'+Number(show.tmdbId):'/tv/'+Number(show.tmdbId)+'/season/'+season;
      if(!jobs.has(path))jobs.set(path,[]);
      jobs.get(path).push([id,season,episode,movie?0:episode]);
    }
    let sinceSave=0;
    async function flush(){
      while(rows.length&&active()){
        summary=await watchRequest(rows.splice(0,1000));
        if(!active())return;
        // Show the first confirmed value without animating every batch.
        if(!storedTime.minutes&&summary.minutes>0)publish();
      }
      sinceSave=0;
    }
    const remote=[];
    for(const [path,items] of jobs){
      if(!active())return;
      const movie=path.startsWith('/movie/');
      const key=(movie?'maraton-film-v3:':'maraton-runtime-v2:')+owner+':'+path;
      const numbers=items.map(item=>item[3]);
      let cached;
      try{cached=JSON.parse(localStorage.getItem(key))}catch{}
      let values=cached?.values;
      const recentMiss=cached?.checked&&Date.now()-cached.time<86400000;
      const needsFetch=!values||!numbers.every(n=>values[n]>0||(recentMiss&&n in values));
      const job={path,items,key,numbers,values};
      if(needsFetch)remote.push(job);
      else collect(job);
    }
    function collect({path,items,values}){
      const movie=path.startsWith('/movie/');
      for(const [id,season,episode,n] of items){
        if(!Number.isInteger(values[n])||values[n]<=0)continue;
        const row=[id,season,episode,values[n]];
        if(movie){
          const film=catalog.get(id);
          row.push(Number(film.tmdbId));
          film.runtime=values[n];
        }
        rows.push(row);
      }
    }
    await flush();
    for(const job of remote){
        if(!active())return;
        const {key,path,numbers}=job;
        const delay=nextDurationFetch-Date.now();
        if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
        if(!active())return;
        if(!durationRequests.has(key)){
          nextDurationFetch=Date.now()+650;
          durationRequests.set(key,fetchDurations(path,key,numbers).finally(()=>durationRequests.delete(key)));
        }
        try{job.values=await durationRequests.get(key)}
        catch{retry=true;continue}
        if(job.values.retry)retry=true;
        if(!active())return;
        collect(job);
        if(++sinceSave>=10||rows.length>=250||(!storedTime.minutes&&rows.length))await flush();
    }
    await flush();
  }
  if(!active())return;
  if(summary.pending) scheduleWatchTime(retry?Math.min(300000,15000*2**attempt):86400000,retry?attempt+1:0);
  publish();
}
function profileDuration(minutes){
  let rest=Math.max(0,Math.floor(minutes));
  const parts=[];
  for(const [size,unit] of [[525600,'año'],[43200,'mes'],[1440,'día'],[60,'hora'],[1,'minuto']]){
    const count=Math.floor(rest/size);
    rest%=size;
    if(count)parts.push(count+' '+(count===1?unit:unit==='mes'?'meses':unit+'s'));
  }
  return parts.length?new Intl.ListFormat('es').format(parts):'0 minutos';
}
function profileExtras(){
  if(currentView==='profile'){groupProfileOverview();displayWatchTime()}
  if(currentUser?.isAdmin&&currentView==='profile')app.insertAdjacentHTML('afterbegin','<section class="settings-card admin-shortcut"><div><p class="eyebrow">Solo administración</p><h2>Tu panel de control</h2></div><button class="btn secondary" data-action="admin-accounts">Ver cuentas registradas</button></section>');
  if(currentView==='profile-edit')app.querySelector('#profileForm')?.insertAdjacentHTML('afterend',`<details class="settings-card"><summary>Cambiar contraseña</summary><form id="changePasswordForm" class="profile-form"><p>Al cambiarla se cerrarán las sesiones de los demás dispositivos.</p><label>Contraseña actual<input type="password" name="currentPassword" autocomplete="current-password" required></label><label>Nueva contraseña<input type="password" name="newPassword" autocomplete="new-password" minlength="8" maxlength="72" required></label><label>Repite la nueva contraseña<input type="password" name="confirmNewPassword" autocomplete="new-password" minlength="8" maxlength="72" required></label><p role="status" data-password-message></p><button class="btn" type="submit">Guardar nueva contraseña</button></form></details>`);
}
function profileAvatar(name){return state.profile?.avatarVersion?`<img class="avatar-photo" src="./api.php?action=avatar&v=${encodeURIComponent(state.profile.avatarVersion)}" alt="Foto de perfil">`:esc(String(name).charAt(0).toUpperCase())}
function avatarEditor(){return `<section class="settings-card"><h2>Foto de perfil</h2><div class="profile-avatar">${profileAvatar(state.name||'U')}</div><p>JPG o PNG, hasta 5 MB.</p><div class="actions avatar-actions"><label class="btn secondary">Elegir foto<input id="avatarFile" type="file" accept="image/jpeg,image/png" hidden></label>${state.profile?.avatarVersion?'<button class="btn secondary" type="button" data-action="remove-avatar">Quitar foto</button>':''}</div><p id="avatarMessage" role="status"></p></section>`}
async function saveAvatar(image){const response=await apiFetch('./api.php?action='+(image===null?'avatar_remove':'avatar_upload'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(image===null?{}:{image})});const result=await response.json();if(!response.ok)throw new Error(result.error||'No se pudo guardar la foto');state.profile.avatarVersion=result.avatarVersion;save();render('profile-edit');showToast(image===null?'Foto eliminada':'Foto guardada')}
document.addEventListener('change',async event=>{if(event.target.id!=='avatarFile')return;const file=event.target.files?.[0];if(!file)return;try{if(!['image/jpeg','image/png'].includes(file.type)||file.size>5*1024*1024)throw new Error('Elige un JPG o PNG de hasta 5 MB');const bitmap=await createImageBitmap(file);try{const canvas=document.createElement('canvas');canvas.width=canvas.height=256;const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,256,256);const side=Math.min(bitmap.width,bitmap.height);context.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,256,256);await saveAvatar(canvas.toDataURL('image/jpeg',0.85).split(',')[1])}finally{bitmap.close()}}catch(error){showToast(error.message||'No se pudo cargar la foto')}finally{event.target.value=''}});
document.addEventListener('click',async event=>{if(event.target.closest('[data-action="remove-avatar"]'))try{await saveAvatar(null)}catch(error){showToast(error.message)}});
function calendarToday(){const now=new Date();return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`}
function nextAvailableEpisode(show,today=calendarToday()){if(mediaType(show)==='movie')return null;const watchedList=state.watchedEpisodes?.[show.id]||[],watched=new Set(watchedList),continuous=hasContinuousNumbering(show,watchedList);for(const season of show.seasonMeta||[]){for(const episode of episodeNumbersForSeason(show,season,continuous)){const key=`${season.number}-${episode}`;if(watched.has(key))continue;const announced=Number(show.nextEpisode?.season)===Number(season.number)&&Number(show.nextEpisode?.episode)===episode?show.nextEpisode.date:null,date=announced||show.episodeDates?.[key];if(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&date<=today)return{season:Number(season.number),episode:Number(episode)}}}return null}
function groupProfileOverview(){
 const dashboard=app.querySelector('.profile-dashboard'),columns=app.querySelector('.profile-columns');if(!dashboard||!columns)return;
 const metric=dashboard.querySelector('.metric-card'),cards=[...columns.querySelectorAll('.profile-section')],genres=cards.find(card=>card.querySelector('h3')?.textContent==='Géneros favoritos'),status=cards.find(card=>card.querySelector('h2')?.textContent==='Estado de tus títulos');
 const overview=document.createElement('section');overview.className='profile-overview';const activity=document.createElement('section');activity.className='settings-card profile-activity';activity.innerHTML='<h2>Tu actividad</h2>';
 const metrics=document.createElement('div');metrics.className='profile-dashboard';if(metric)metrics.append(metric);
 const stats=app.querySelector('.profile-head .stats');if(stats){stats.classList.add('overview-stats');const label=stats.querySelector('.stat span');if(label)label.textContent='Capítulos y películas vistos';metrics.append(stats)}activity.append(metrics);if(genres){genres.classList.add('overview-genres');activity.append(genres)}overview.append(activity);if(status)overview.append(status);dashboard.before(overview);dashboard.remove();columns.remove();
}
let adminFilters={q:'',recent:false,sort:'newest'};
function adminQuery(){return new URLSearchParams({q:adminFilters.q,recent:adminFilters.recent?'1':'0',access:adminFilters.access||'',sort:adminFilters.sort}).toString()}
const adminLabels={remove:'Cuenta eliminada',revoke:'Sesiones cerradas',suspend:'Cuenta suspendida',restore:'Cuenta reactivada'};
function manageDialog(user,page){
 const modal=document.createElement('dialog');
 modal.className='account-modal';
 modal.setAttribute('aria-labelledby','manageTitle');
 modal.innerHTML=`<form class="profile-form">
 <p class="eyebrow">Gestión de cuenta · ID ${Number(user.id)}</p>
 <h2 id="manageTitle">@${esc(user.username)}</h2>
 <label>Acción<select name="operation"><option value="revoke">Cerrar todas sus sesiones</option>${Number(user.suspended)?'<option value="restore">Reactivar cuenta</option>':'<option value="suspend">Suspender cuenta</option>'}<option value="remove">Eliminar cuenta definitivamente</option></select></label>
 <p role="status"></p>
 <label>Escribe el usuario exacto sin @<input name="confirmation" required autocomplete="off" autocapitalize="none" spellcheck="false"></label>
 <label>Tu contraseña de administración<input name="password" required type="password" autocomplete="current-password"></label>
 <div role="alert" class="form-error"></div>
 <div class="actions"><button type="button" class="btn secondary">Cancelar</button><button type="submit" class="btn"></button></div></form>`;
 document.body.append(modal);
 const form=modal.querySelector('form'),submit=form.querySelector('[type=submit]'),select=form.elements.operation;
 const cancel=form.querySelector('[type=button]');
 cancel.onclick=()=>modal.close();
 modal.onclose=()=>modal.remove();
 select.onchange=()=>{
   const remove=select.value==='remove';
   form.elements.password.value='';form.elements.confirmation.value='';
   form.querySelector('[role=status]').textContent=remove?'Se borrarán el perfil, la foto, la biblioteca, el historial y las valoraciones. No se puede deshacer. Las copias anteriores pueden conservar datos hasta que caduquen.':'La persona tendrá que volver a iniciar sesión. Mantendrá su cuenta y sus datos.';
   submit.textContent=remove?'Eliminar cuenta':'Cerrar sesiones';
   if(select.value==='suspend'){submit.textContent='Suspender cuenta';form.querySelector('[role=status]').textContent='Se cerrarán sus sesiones y no podrá entrar hasta que la reactives. Conservará sus datos.'}
   if(select.value==='restore'){submit.textContent='Reactivar cuenta';form.querySelector('[role=status]').textContent='Podrá volver a entrar con su contraseña.'}
   submit.classList.toggle('remove-account',remove);
 };
 select.onchange();
 form.onsubmit=async event=>{
   event.preventDefault();
   const payload={...Object.fromEntries(new FormData(form)),id:Number(user.id)},error=form.querySelector('[role=alert]');
   if(payload.confirmation!==user.username){error.textContent='El usuario no coincide.';return}
   if(payload.operation==='remove'&&!confirm('¿Eliminar definitivamente la cuenta @'+user.username+' y sus datos?'))return;
   submit.disabled=cancel.disabled=select.disabled=true;
   modal.oncancel=e=>e.preventDefault();
   try{
     const response=await apiFetch('./api.php?action=admin_manage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
     const result=await response.json();
     if(!response.ok||!result.ok)throw new Error(result.error||'No se pudo completar la acción.');
     modal.close();showToast(adminLabels[payload.operation]);
     if(currentView==='admin')openAdminAccounts(page);
   }catch(e){error.textContent=e.message;form.elements.password.value=''}
   finally{submit.disabled=cancel.disabled=select.disabled=false;modal.oncancel=null}
 };
 modal.showModal();
}
function renderAdminTools(data,section){
 const inbox=document.createElement('section');
 inbox.className='settings-card';
 section.after(inbox);
 loadBugInbox(inbox);
 const summary=data.summary||{};
 section.insertAdjacentHTML('beforebegin','<section class="settings-card"><h2>Protección del registro</h2><p>Sesiones en espera: '+Number(summary.blockedSessions)+' · Límite compartido: '+(summary.burstSeconds?Number(summary.burstSeconds)+' s restantes':'sin bloqueo')+'</p><button class="btn secondary" data-action="unlock-registration">Desbloquear registros</button></section>');
 section.insertAdjacentHTML('beforebegin',`<section class="admin-summary"><div class="metric-card"><strong>${Number(summary.accounts)||0}</strong><small>Cuentas registradas</small></div><div class="metric-card"><strong>${Number(summary.last30Days)||0}</strong><small>Altas en los últimos 30 días</small></div><div class="metric-card"><strong>${Number(summary.withEmail)||0}</strong><small>Cuentas con correo</small></div></section><form id="adminFilters" class="settings-card admin-filters"><label>Buscar usuario, nombre o correo<input name="q" maxlength="100" value="${esc(adminFilters.q)}" placeholder="Buscar una cuenta"></label><label>Registro<select name="recent"><option value="0">Todas las cuentas</option><option value="1" ${adminFilters.recent?'selected':''}>Últimos 30 días</option></select></label><label>Acceso<select name="access"><option value="">Todos</option><option value="enabled">Habilitado</option><option value="suspended">Suspendido</option></select></label><label>Orden<select name="sort"><option value="newest">Más recientes primero</option><option value="oldest" ${adminFilters.sort==='oldest'?'selected':''}>Más antiguas primero</option></select></label><button class="btn" type="submit">Aplicar filtros</button><button class="btn secondary" type="button" data-action="admin-refresh">Actualizar</button></form>`);
 section.querySelector('.muted').textContent='Exporta las cuentas filtradas. Información privada: no compartas este archivo públicamente.';
 section.classList.add('account-directory');
 section.querySelector('thead tr').insertAdjacentHTML('beforeend','<th>Acceso</th><th>Acciones</th>');
 section.querySelectorAll('tbody tr').forEach((row,index)=>{
   const user=data.users[index],access=row.insertCell(),cell=row.insertCell();
   access.textContent=Number(user.suspended)?'Suspendido':'Habilitado';
   access.style.color=Number(user.suspended)?'var(--accent)':'var(--green)';
   const date=new Date(user.created_at);
   if(!isNaN(date))row.cells[4].textContent=date.toLocaleDateString('es-ES',{dateStyle:'medium'});
   if(Number(user.id)===Number(currentUser.id)){cell.innerHTML='<strong class="admin-self">Tu cuenta</strong>';return}
   const button=document.createElement('button');button.className='btn secondary';button.textContent='Gestionar';
   button.setAttribute('aria-label','Gestionar @'+user.username);
   button.onclick=()=>manageDialog(user,data.page);cell.append(button);
 });
 if(!data.users.length)section.querySelector('tbody').innerHTML='<tr><td colspan="7">No hay cuentas que coincidan con los filtros.</td></tr>';
 const protection=app.querySelector('.settings-card');
 protection.classList.add('registration-tools');
 app.querySelector('#adminFilters [name=access]').value=adminFilters.access||'';
 app.querySelector('.admin-summary').insertAdjacentHTML('beforeend','<div class="metric-card"><strong>'+Number(summary.suspended)+'</strong><small>Cuentas suspendidas</small></div>');
 section.after(protection);
 const log=document.createElement('details');log.className='settings-card';
 log.innerHTML='<summary>Historial de gestión · últimas 20 acciones</summary>'+
 ((summary.events||[]).map(item=>'<p><strong>'+esc(adminLabels[item.operation]||'Acción')+'</strong> · Cuenta #'+Number(item.target)+' · Administración #'+Number(item.actor)+' · '+esc(new Date(item.created_at).toLocaleString('es-ES'))+'</p>').join('')||'<p>Aún no hay acciones registradas.</p>');
 protection.after(log);
}
document.addEventListener('submit',event=>{if(event.target.id!=='adminFilters')return;event.preventDefault();const data=new FormData(event.target);adminFilters={access:data.get('access'),q:String(data.get('q')||'').trim(),recent:data.get('recent')==='1',sort:String(data.get('sort'))};openAdminAccounts(1)});
document.addEventListener('click',event=>{if(event.target.closest('[data-action="admin-refresh"]'))openAdminAccounts(1)});
async function openAdminAccounts(page=1){
 if(!currentUser?.isAdmin)return;
 currentView='admin';app.innerHTML='<div class="section-head"><h1>Cuentas registradas</h1><button class="btn secondary" data-view="profile">Volver al perfil</button></div><p role="status">Cargando cuentas…</p>';
 try{const response=await apiFetch('./api.php?action=admin_accounts&page='+page+'&'+adminQuery(),{headers:{'X-CSRF-Token':csrfToken}}),data=await response.json();if(!response.ok)throw new Error(data.error||'No se pudieron cargar las cuentas');if(currentView!=='admin')return;page=Number(data.page);
 const section=document.createElement('section');section.className='settings-card';section.innerHTML=`<div class="section-head"><h2>${Number(data.total)} cuentas encontradas</h2><button class="btn" data-action="admin-export">Exportar CSV para Excel</button></div><p class="muted">Datos personales: no compartas este archivo públicamente.</p><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>ID</th><th>Nombre</th><th>Usuario</th><th>Correo</th><th>Registro</th></tr></thead><tbody>${data.users.map(user=>`<tr><td>${Number(user.id)}</td><td>${esc(user.name)}</td><td>${esc(user.username)}</td><td>${esc(user.email||'—')}</td><td>${esc(user.created_at)}</td></tr>`).join('')}</tbody></table></div><div class="actions"><button class="btn secondary" data-action="admin-page" data-page="${page-1}" ${page<=1?'disabled':''}>Anterior</button><span>Página ${page} de ${Number(data.pages)}</span><button class="btn secondary" data-action="admin-page" data-page="${page+1}" ${page>=data.pages?'disabled':''}>Siguiente</button></div>`;app.querySelector('[role="status"]')?.remove();app.append(section);renderAdminTools(data,section);
 }catch(error){if(currentView==='admin')app.querySelector('[role="status"]').textContent=error.message}
}
document.addEventListener('click',async event=>{const button=event.target.closest('[data-action]');if(!button)return;const action=button.dataset.action;if(action==='admin-accounts'||action==='admin-page'){openAdminAccounts(Number(button.dataset.page)||1);return}if(action!=='admin-export'||!currentUser?.isAdmin)return;button.disabled=true;try{const response=await apiFetch('./api.php?action=admin_accounts&format=csv&'+adminQuery(),{headers:{'X-CSRF-Token':csrfToken}});if(!response.ok)throw new Error((await response.json()).error||'No se pudo exportar');const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download='maraton-cuentas.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(error){showToast(error.message)}finally{button.disabled=false}});
function renderProfileEditor(){
 currentView='profile-edit';
 const template=document.createElement('template');template.innerHTML=profile();
 const form=template.content.querySelector('#profileForm');form.hidden=false;
 app.innerHTML='<div class="section-head"><h1>Editar perfil</h1><button class="btn secondary" data-view="profile">Volver al perfil</button></div><section class="profile-editor"></section>';
 const emailInput=form.elements.email;
 emailInput.parentElement.insertAdjacentHTML('afterend','<label hidden id="emailProof">Contraseña actual para cambiar el correo<input type="password" name="emailProof" autocomplete="current-password" disabled></label>');
 const proof=form.querySelector('#emailProof input');
 const syncProof=()=>{const changed=emailInput.value.trim().toLowerCase()!==(currentUser.email||'').toLowerCase();proof.disabled=proof.parentElement.hidden=!changed;proof.required=changed;if(!changed)proof.value=''};
 emailInput.addEventListener('input',syncProof);emailInput.addEventListener('change',syncProof);
 app.querySelector('.profile-editor').append(form);
 app.querySelector('.profile-editor').insertAdjacentHTML('beforeend',themeSettings());
 app.querySelector('.profile-editor').insertAdjacentHTML('beforeend','<div class="actions"><button type="button" class="btn secondary" data-action="logout">Cerrar sesión</button></div>');
 app.querySelector('.profile-editor').insertAdjacentHTML('afterbegin',avatarEditor());
 profileExtras();
 app.querySelector('.profile-editor').insertAdjacentHTML('beforeend',`
  <details class="settings-card">
   <summary class="danger-action">Eliminar mi cuenta</summary>
   <form id="deleteAccountForm" class="profile-form">
    <p>¿Seguro que quieres eliminar la cuenta <strong>@${esc(currentUser.username)}</strong>? Se borrarán tu perfil, foto, biblioteca, progreso, historial y valoraciones. Se cerrarán todas tus sesiones. <strong>No podrás deshacerlo.</strong></p>
    ${currentUser.isAdmin?'<p>También perderás el acceso a Administración. Otra cuenta no heredará tus permisos.</p>':''}
    <small>Las copias de seguridad anteriores pueden conservar datos hasta que caduquen.</small>
    <label>Contraseña actual<input type="password" name="password" autocomplete="current-password" required></label>
    <label>Escribe ELIMINAR para confirmar<input name="confirmation" pattern="ELIMINAR" autocomplete="off" required></label>
    <p role="alert"></p>
    <div class="actions"><button type="reset" class="btn secondary">Cancelar</button><button type="submit" class="btn">Eliminar mi cuenta definitivamente</button></div>
   </form>
  </details>`);
 const deletion=app.querySelector('#deleteAccountForm');
 deletion.onreset=()=>{deletion.closest('details').open=false;deletion.querySelector('[role=alert]').textContent=''};
 deletion.onsubmit=async event=>{
   event.preventDefault();
   if(!confirm('¿Eliminar definitivamente tu cuenta y todos tus datos de Maratón?'))return;
   const payload=Object.fromEntries(new FormData(deletion));
   deletion.querySelectorAll('button').forEach(button=>button.disabled=true);
   try{
     const response=await apiFetch('./api.php?action=delete_account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
     const result=await response.json();
     if(!response.ok||!result.ok)throw new Error(result.error||'No se pudo eliminar la cuenta.');
     try{localStorage.removeItem(backupKey())}finally{location.reload()}
   }catch(error){deletion.querySelector('[role=alert]').textContent=error.message;deletion.querySelectorAll('button').forEach(button=>button.disabled=false)}
 };
 document.querySelectorAll('.bottom-nav button').forEach(button=>button.classList.toggle('active',button.dataset.view==='profile'));
 updateChrome();
}
function addPersonalRating(id){
 const tracked=Object.prototype.hasOwnProperty.call(state.watching,id)||state.watchlist.includes(id);
 if(!tracked||dialog.querySelector('.personal-rating'))return;
 const selected=Number(state.ratings[id])||0;
 dialog.querySelector('.dialog-body')?.insertAdjacentHTML('afterbegin',`<section class="personal-rating"><label for="personalRating">Mi valoración</label><p class="muted">Solo tú verás tu nota.</p><select id="personalRating" data-action="personal-rating" data-id="${id}"><option value="0">Sin valorar</option>${Array.from({length:10},(_,i)=>`<option value="${i+1}" ${selected===i+1?'selected':''}>${i+1} / 10</option>`).join('')}</select><p role="status" data-rating-status></p></section>`);
}
document.addEventListener('change',async event=>{
 if(event.target.dataset.action!=='personal-rating')return;
 const select=event.target,id=Number(select.dataset.id),rating=Number(select.value),previous=state.ratings[id],status=select.closest('.personal-rating').querySelector('[data-rating-status]');
 select.disabled=true;status.textContent='Guardando…';
 if(rating)state.ratings[id]=rating;else delete state.ratings[id];
 try{await persistTrackRow(id);save();status.textContent=rating?'Tu valoración está guardada':'Valoración eliminada'}
 catch(error){if(previous===undefined)delete state.ratings[id];else state.ratings[id]=previous;select.value=String(previous||0);status.textContent=error.message}
 finally{select.disabled=false}
});
document.addEventListener('submit',async event=>{
  if(event.target.id!=='changePasswordForm')return;event.preventDefault();const form=event.target,message=form.querySelector('[data-password-message]'),button=form.querySelector('button'),data=Object.fromEntries(new FormData(form));message.textContent='';
  if(data.newPassword!==data.confirmNewPassword){message.textContent='Las nuevas contraseñas no coinciden';return}
  if(new TextEncoder().encode(data.newPassword).length>72){message.textContent='La contraseña es demasiado larga; utiliza menos caracteres.';return}
  button.disabled=true;
  try{const response=await apiFetch('./api.php?action=change_password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({currentPassword:data.currentPassword,newPassword:data.newPassword})}),result=await response.json();if(!response.ok)throw new Error(result.error||'No se pudo cambiar la contraseña');csrfToken=result.csrfToken||csrfToken;form.reset();message.textContent=result.message}catch(error){message.textContent=error.message}finally{button.disabled=false}
});
function render(view=currentView,query=''){if(view==='library')view='profile';applyTheme();if(view==='profile-edit'){renderProfileEditor();return}currentView=view;app.innerHTML=view==='home'?home()+recommendationsShell():view==='discover'?discover(query):view==='calendar'?calendar():view==='library'?library():profile();if(view==='profile'){const form=app.querySelector('#profileForm');form?.insertAdjacentHTML('afterend',profileInsights());organizeProfile();syncProfileStats();profileExtras()}document.querySelectorAll('.bottom-nav button').forEach(b=>b.classList.toggle('active',b.dataset.view===view));updateChrome();if(view==='home')loadHomeRecommendations();if(view==='calendar')refreshCalendar();if(view==='discover'&&!query)loadDiscoverLanding()}
let visibleRefreshFrame=0;
function refreshVisibleView(){if(visibleRefreshFrame||currentView==='discover'||!authScreen.hidden)return;visibleRefreshFrame=requestAnimationFrame(()=>{visibleRefreshFrame=0;const top=window.scrollY;render(currentView);requestAnimationFrame(()=>window.scrollTo({top,left:0,behavior:'instant'}))})}
async function loadSeasonEpisodes(show,seasonNo){let episodes=[];show.seasonEpisodeNumbers=show.seasonEpisodeNumbers&&typeof show.seasonEpisodeNumbers==='object'?show.seasonEpisodeNumbers:{};if(show.tmdbId){episodes=(await tmdb(`/tv/${Number(show.tmdbId)}/season/${Number(seasonNo)}?language=es-ES`)).episodes||[]}else{const cached=show.seasonEpisodeNumbers[seasonNo],count=show.seasonMeta?.find(item=>Number(item.number)===Number(seasonNo))?.count||0;episodes=Array.isArray(cached)&&cached.length?cached.map(number=>({episode_number:Number(number),name:`Episodio ${Number(number)}`})):Array.from({length:count},(_,index)=>({episode_number:index+1,name:`Episodio ${index+1}`}))}show.seasonEpisodeNumbers[seasonNo]=episodes.map(item=>Number(item.episode_number)).filter(number=>number>0);if(show.tmdbId){show.episodeDates={...show.episodeDates};for(const ep of episodes){if(Number(ep.episode_number)>0)show.episodeDates[seasonNo+'-'+Number(ep.episode_number)]=ep.air_date||null}}return episodes}
async function openShow(id,seasonNo){let s=SHOWS.find(x=>x.id===+id);if(!s)return;try{if(s.tmdbId&&(!s.seasonMeta?.length||Date.now()-Number(s.metadataCheckedAt||0)>60*60*1000)){s=(await refreshShowMetadata(s)).show}}catch(e){showToast(e.message)}if(!s.tmdbId&&!s.seasonMeta){const totalSeasons=Math.max(1,Number(s.seasons)||1),totalEpisodes=Math.max(0,Number(s.episodes)||0);s={...s,seasonMeta:Array.from({length:totalSeasons},(_,i)=>({number:i+1,count:Math.floor(totalEpisodes/totalSeasons)+(i<totalEpisodes%totalSeasons?1:0)}))};storeShows([s])}seasonNo=Number(seasonNo||s.seasonMeta?.[0]?.number||1);let episodes=[];try{episodes=await loadSeasonEpisodes(s,seasonNo);storeShows([s])}catch(e){showToast(e.message)}if(!state.watchedEpisodes)state.watchedEpisodes={};const watched=state.watchedEpisodes[id]||[],inList=state.watchlist.includes(+id),backdrop=safeImage(s.backdrop);dialog.querySelector('#dialogContent').innerHTML=`<button class="dialog-close" data-action="close">✕</button><div class="dialog-hero" style="background-image:url('${backdrop}')"><div class="dialog-title"><p class="eyebrow">${esc(s.genre)} · ${esc(s.year)}</p><h2>${esc(s.title)}</h2><span>★ ${esc(s.rating)} · ${esc(s.status||`${Number(s.seasons)||0} temporadas`)}</span></div></div><div class="dialog-body"><p class="muted">${esc(s.desc)}</p><div class="actions"><button class="btn secondary" data-action="toggle-list" data-id="${Number(id)||0}">${inList?'− Quitar de mi lista':'＋ Mi lista'}</button></div><div class="actions">${(s.seasonMeta||[{number:1}]).map(x=>`<button class="btn ${Number(x.number)===seasonNo?'':'secondary'}" data-action="season" data-id="${Number(id)||0}" data-season="${Number(x.number)||0}">T${Number(x.number)||0}</button>`).join('')}</div><div class="episode-list">${episodes.map(ep=>{const number=Number(ep.episode_number)||0,key=`${seasonNo}-${number}`,seen=watched.includes(key);return `<div class="episode ${seen?'watched':''}"><span><strong>${number}. ${esc(ep.name||'Episodio')}</strong><br><small class="muted">${esc(ep.air_date||'Sin fecha')}${ep.runtime?` · ${Number(ep.runtime)||0} min`:''}</small></span><button data-action="episode-real" data-id="${Number(id)||0}" data-season="${seasonNo}" data-ep="${number}">${seen?'✓':'○'}</button></div>`}).join('')||'<div class="empty">No hay información de episodios.</div>'}</div></div>`;dialog.showModal()}
const loadShowContent=openShow;
openShow=async function(id,seasonNo){const firstOpen=!dialog.open;if(firstOpen){dialog.querySelector('#dialogContent').innerHTML='<div class="dialog-loading"><span class="spinner"></span><strong>Cargando episodios…</strong><small>La primera apertura puede tardar unos segundos.</small></div>';dialog.showModal()}dialog.setAttribute('aria-busy','true');const originalShowModal=dialog.showModal;dialog.showModal=()=>{};try{await loadShowContent(id,seasonNo)}finally{dialog.showModal=originalShowModal;dialog.removeAttribute('aria-busy')}};
function csvRows(text){const rows=[];let row=[],cell='',quote=false;for(let i=0;i<text.length;i++){const c=text[i],n=text[i+1];if(c==='"'&&quote&&n==='"'){cell+='"';i++}else if(c==='"')quote=!quote;else if(c===','&&!quote){row.push(cell);cell=''}else if((c==='\n'||c==='\r')&&!quote){if(c==='\r'&&n==='\n')i++;row.push(cell);if(row.some(Boolean))rows.push(row);row=[];cell=''}else cell+=c}row.push(cell);if(row.some(Boolean))rows.push(row);if(rows.length<2)return[];const heads=rows.shift().map(x=>x.trim().toLowerCase());return rows.map(r=>Object.fromEntries(heads.map((h,i)=>[h,r[i]||''])))}
function collectRecords(value,out=[]){if(Array.isArray(value))value.forEach(x=>collectRecords(x,out));else if(value&&typeof value==='object'){out.push(value);Object.values(value).forEach(x=>{if(x&&typeof x==='object')collectRecords(x,out)})}return out}
function normaliseTvTime(objects){const found=new Map();for(const r of objects){const name=r.show_name||r.series_name||r.show_title||r.serie||r.show?.name||r.show?.title||r.series?.name||((r.type==='show'||r.type==='series')&&(r.name||r.title));if(!name||typeof name!=='string'||name.length>180)continue;const watchedFlag=r.watched??r.seen??r.is_watched??r.status;const hasEpisode=r.episode_number!=null||r.episode!=null||r.episode?.number!=null||r.season_number!=null;let item=found.get(name.toLowerCase())||{name:name.trim(),episodes:0,listed:true};if(hasEpisode&&(watchedFlag!==false&&watchedFlag!=='false'&&watchedFlag!=='unwatched'))item.episodes++;const explicit=Number(r.watched_episodes||r.seen_episodes||r.episodes_watched||0);item.episodes=Math.max(item.episodes,explicit);found.set(name.toLowerCase(),item)}return [...found.values()]}
async function parseTvTimeFiles(files){let objects=[];for(const file of files){const text=await file.text();try{objects.push(...collectRecords(JSON.parse(text)))}catch{objects.push(...csvRows(text))}}return normaliseTvTime(objects)}
async function resolveImport(records){const resolved=[];for(let i=0;i<records.length;i++){const rec=records[i];importDialog.querySelector('#importProgress').textContent=`Buscando ${i+1} de ${records.length}: ${rec.name}`;try{const data=await tmdb(`/search/tv?query=${encodeURIComponent(rec.name)}&language=es-ES`),hit=data.results[0];if(hit){let show=fromTmdb(hit);try{show=fromTmdb(await tmdb(`/tv/${hit.id}?language=es-ES`))}catch{}resolved.push({...rec,show})}else resolved.push({...rec,show:null})}catch(e){throw e}}return resolved}
async function startTvTimeImport(files){if(!files.length)return;if(!tmdbToken){showToast('Configura primero el token de TMDB');return}importDialog.querySelector('#importContent').innerHTML=`<div class="import-summary"><p class="eyebrow">Importando TV Time</p><h2>Analizando tus archivos</h2><p class="muted" id="importProgress"><span class="spinner"></span> Leyendo datos…</p></div>`;importDialog.showModal();try{const records=await parseTvTimeFiles(files);if(!records.length)throw new Error('No encontramos nombres de series en esos archivos');const resolved=await resolveImport(records),ok=resolved.filter(x=>x.show);importDialog.querySelector('#importContent').innerHTML=`<div class="import-summary"><p class="eyebrow">Revisión</p><h2>${ok.length} de ${records.length} series identificadas</h2><p class="muted">Comprueba el resultado. Las series no encontradas no se importarán.</p><div class="import-results">${resolved.map(x=>`<div class="import-item ${x.show?'':'missing'}"><span><b>${esc(x.name)}</b><br><small>${Number(x.episodes)||0} episodios detectados</small></span><span>${x.show?`✓ ${esc(x.show.title)}`:'No encontrada'}</span></div>`).join('')}</div><div class="actions"><button class="btn" data-action="confirm-tvtime">Importar ${ok.length} series</button><button class="btn secondary" data-action="cancel-import">Cancelar</button></div></div>`;importDialog._resolved=resolved}catch(e){importDialog.querySelector('#importContent').innerHTML=`<div class="import-summary"><h2>No se pudo preparar la importación</h2><p class="muted">${esc(e.message)}</p><button class="btn secondary" data-action="cancel-import">Cerrar</button></div>`}}
function confirmTvTimeImport(){const items=(importDialog._resolved||[]).filter(x=>x.show);storeShows(items.map(x=>x.show));items.forEach(x=>{const id=x.show.id;if(x.episodes>0)state.watching[id]=Math.max(state.watching[id]||0,x.episodes);else if(!state.watchlist.includes(id))state.watchlist.push(id)});save();persistServer().catch(()=>{});importDialog.close();render('profile');showToast(`${items.length} series importadas`)}
document.addEventListener('click',async event=>{const action=event.target.closest('[data-action]')?.dataset.action;if(action!=='logout')return;event.preventDefault();event.stopImmediatePropagation();try{await flushSave()}catch{}await apiFetch('./api.php?action=logout',{method:'POST'});localStorage.removeItem(backupKey());localStorage.removeItem('maraton-state');localStorage.removeItem('maraton-tmdb-token');localStorage.removeItem('maraton-catalog');location.reload()},true);
document.addEventListener('click',event=>{const button=event.target.closest('[data-library-filter]');if(!button)return;libraryFilter=button.dataset.libraryFilter;render('library')});
document.addEventListener('click',event=>{const button=event.target.closest('[data-library-media-filter]');if(!button)return;libraryMediaFilter=button.dataset.libraryMediaFilter||'all';render('library')});
document.addEventListener('pointerover',event=>{const card=event.target.closest('[data-show]');if(!card||!tmdbToken)return;const show=SHOWS.find(item=>item.id==card.dataset.show);if(!show?.tmdbId||Number(show.metadataCheckedAt||0)>Date.now()-60*60*1000)return;const type=mediaType(show);tmdb(`/${type}/${show.tmdbId}?language=es-ES`).then(data=>storeShows([fromTmdb(data,type)])).catch(()=>{})},{passive:true});
function updateEpisodeUI(id,season,persistChanges=true){const watched=state.watchedEpisodes[id]||[],changedEpisodes=new Map();document.querySelectorAll(`[data-action="episode-real"][data-id="${Number(id)}"][data-season="${Number(season)}"]`).forEach(button=>{const row=button.closest('.episode'),seen=watched.includes(`${season}-${button.dataset.ep}`),wasSeen=row?row.classList.contains('watched'):button.dataset.seen==='true';button.dataset.seen=String(seen);if(row)button.textContent=seen?'✓':'○';row?.classList.toggle('watched',seen);if(wasSeen!==seen)changedEpisodes.set(String(button.dataset.ep),seen)});if(persistChanges)changedEpisodes.forEach((seen,episode)=>persistEpisodeRow(id,season,episode,seen).catch(error=>showToast(error.message)));if(changedEpisodes.size)refreshVisibleView()}
function addHistory(id,keys){const show=SHOWS.find(item=>item.id==id);if(!show||!keys.length)return;const now=new Date().toISOString(),entries=keys.map(value=>{const [season,episode]=value.split('-');return{showId:Number(id),title:String(show.title),episode:`T${season} · E${episode}`,at:now}}),labels=new Set(entries.map(item=>item.episode));state.history=[...entries,...state.history.filter(item=>!(item.showId==id&&labels.has(item.episode)))].slice(0,200)}
const providerLogo=path=>path?safeImage(`https://image.tmdb.org/t/p/w500${path}`):'icon.svg';
const uniqueProviders=items=>[...new Map((items||[]).map(item=>[Number(item.provider_id)||item.provider_name,item])).values()];
const providerPills=items=>uniqueProviders(items).map(item=>`<span class="provider-pill"><img src="${providerLogo(item.logo_path)}" alt=""><b>${esc(item.provider_name||'Plataforma')}</b></span>`).join('');
const tmdbWatchLink=value=>{try{const url=new URL(String(value||''));return url.protocol==='https:'&&/(^|\.)themoviedb\.org$/i.test(url.hostname)?esc(url.href):''}catch{return''}};
const seriesStatusLabel=value=>({ReturningSeries:'En emisión',Ended:'Finalizada',Canceled:'Cancelada',InProduction:'En producción',PostProduction:'En posproducción',Released:'Estrenada',Planned:'Planificada',Rumored:'Anunciada',Pilot:'Piloto'})[String(value||'').replace(/\s/g,'')]||String(value||'Sin confirmar');
const seriesDate=value=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return'';return new Intl.DateTimeFormat('es-ES',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(`${value}T00:00:00Z`))};
function showFacts(show,details={}){const movie=mediaType(show)==='movie',runtime=movie?Number(details.runtime||show.runtime)||0:(details.episode_run_time||[]).find(Number)||Number(details.last_episode_to_air?.runtime)||0,original=String(movie?details.original_title:details.original_name||''),countries=movie?(details.production_countries||[]).map(item=>item.iso_3166_1||item.name):(details.origin_country||[]),facts=[['Estado',seriesStatusLabel(details.status||show.status)],['Estreno',seriesDate(movie?details.release_date:details.first_air_date)||show.year],movie?null:['Temporadas',Number(details.number_of_seasons||show.seasons)||0],movie?null:['Episodios',Number(details.number_of_episodes||show.episodes)||0],runtime?['Duración',movie?`${runtime} min`:`${runtime} min por episodio`]:null,countries.length?['País',countries.join(', ')]:null,!movie&&details.networks?.length?['Canal original',details.networks.map(item=>item.name).join(', ')]:null,!movie&&details.created_by?.length?['Creada por',details.created_by.map(item=>item.name).join(', ')]:null,movie&&details.production_companies?.length?['Productora',details.production_companies.slice(0,2).map(item=>item.name).join(', ')]:null,original&&original!==show.title?['Título original',original]:null].filter(Boolean);return `<div class="series-facts">${facts.map(([label,value])=>`<div><small>${esc(label)}</small><strong>${esc(value)}</strong></div>`).join('')}</div>`}
function watchProvidersMarkup(data){const region=data?.results?.ES;if(!region)return `<div class="watch-empty">No hay información de plataformas disponible para España.</div><p class="provider-credit">Disponibilidad facilitada por JustWatch a través de TMDB.</p>`;const streaming=uniqueProviders([...(region.flatrate||[]),...(region.free||[]),...(region.ads||[])]),rent=uniqueProviders(region.rent),buy=uniqueProviders(region.buy),link=tmdbWatchLink(region.link),groups=[streaming.length?['Incluida con suscripción',streaming]:null,rent.length?['Alquiler',rent]:null,buy.length?['Compra',buy]:null].filter(Boolean);return `${groups.map(([label,items])=>`<div class="provider-group"><small>${esc(label)}</small><div class="provider-list">${providerPills(items)}</div></div>`).join('')||'<div class="watch-empty">No hay opciones disponibles actualmente en España.</div>'}<p class="provider-credit">Disponibilidad facilitada por JustWatch a través de TMDB.${link?` <a href="${link}" target="_blank" rel="noopener noreferrer">Comprobar opciones</a>`:''}</p>`}
async function loadShowExtras(id){const show=SHOWS.find(item=>item.id==id),target=dialog.querySelector(`.show-extras[data-show-id="${Number(id)}"]`);if(!show||!target)return;const type=mediaType(show),kind=type==='movie'?'película':'serie',initialFacts=showFacts(show);if(!show.tmdbId||!tmdbToken){target.innerHTML=`<section class="show-info"><p class="eyebrow">Información de la ${kind}</p>${initialFacts}</section><section class="watch-info"><p class="eyebrow">Dónde verla</p><div class="watch-empty">Conecta TMDB para consultar las plataformas disponibles.</div></section>`;return}try{const [details,providers]=await Promise.all([tmdb(`/${type}/${Number(show.tmdbId)}?language=es-ES`),tmdb(`/${type}/${Number(show.tmdbId)}/watch/providers`)]);if(!target.isConnected||target.dataset.showId!==String(Number(id)))return;target.innerHTML=`<section class="show-info"><p class="eyebrow">Información de la ${kind}</p>${showFacts(show,details)}</section><section class="watch-info"><p class="eyebrow">Dónde verla en España</p>${watchProvidersMarkup(providers)}</section>`}catch{if(target.isConnected)target.innerHTML=`<section class="show-info"><p class="eyebrow">Información de la ${kind}</p>${initialFacts}</section><section class="watch-info"><p class="eyebrow">Dónde verla</p><div class="watch-empty">No se pudo consultar la disponibilidad ahora mismo.</div></section>`}}
const openShowWithEpisodes=openShow;
openShow=async function(id,seasonNo){await openShowWithEpisodes(id,seasonNo);const body=dialog.querySelector('.dialog-body');if(!body)return;const extras=document.createElement('div');extras.className='show-extras';extras.dataset.showId=String(Number(id));extras.innerHTML='<div class="show-extra-loading"><span class="spinner"></span> Consultando información y plataformas...</div>';const description=body.querySelector(':scope > p.muted');description?.insertAdjacentElement('afterend',extras);loadShowExtras(id)};
const openSeriesDetails=openShow;
async function openMovieDetails(id){let movie=SHOWS.find(item=>item.id===Number(id));if(!movie)return;const firstOpen=!dialog.open;if(firstOpen){dialog.querySelector('#dialogContent').innerHTML='<div class="dialog-loading"><span class="spinner"></span><strong>Cargando película...</strong></div>';dialog.showModal()}dialog.setAttribute('aria-busy','true');try{if(movie.tmdbId&&Date.now()-Number(movie.metadataCheckedAt||0)>60*60*1000)movie=(await refreshShowMetadata(movie)).show;const tracked=Object.prototype.hasOwnProperty.call(state.watching,String(movie.id))||state.watchlist.includes(Number(movie.id)),seen=watchedCountForShow(movie)>0,backdrop=safeImage(movie.backdrop);dialog.querySelector('#dialogContent').innerHTML=`<button class="dialog-close" data-action="close" aria-label="Cerrar">X</button><div class="dialog-hero" style="background-image:url('${backdrop}')"><div class="dialog-title"><p class="eyebrow">${esc(movie.genre)} · ${esc(movie.year)}</p><h2>${esc(movie.title)}</h2><span>Valoración ${esc(movie.rating)} · Película</span></div></div><div class="dialog-body"><p class="muted">${esc(movie.desc)}</p><div class="show-extras" data-show-id="${Number(movie.id)}"><div class="show-extra-loading"><span class="spinner"></span> Consultando información y plataformas...</div></div><div class="actions"><button class="btn secondary" data-action="toggle-list" data-id="${Number(movie.id)}">Añadir película</button></div>${tracked?`<div class="movie-progress"><button class="btn ${seen?'secondary':''}" data-action="movie-watched" data-id="${Number(movie.id)}">${seen?'Marcar como no vista':'Marcar película como vista'}</button><p>${seen?'Esta película está guardada como vista.':'La película sigue pendiente.'}</p></div>`:''}</div>`;loadShowExtras(movie.id)}catch(error){showToast(error.message)}finally{dialog.removeAttribute('aria-busy')}}
openShow=async function(id,seasonNo){const item=SHOWS.find(show=>show.id===Number(id));await (mediaType(item)==='movie'?openMovieDetails(id):openSeriesDetails(id,seasonNo));addPersonalRating(Number(id))};
function previousEpisodeKeys(id,season,episode,list){const show=SHOWS.find(item=>item.id==id),watched=new Set(list),seasons=(show?.seasonMeta||[]).map(item=>({number:Number(item.number),count:Number(item.count)})).filter(item=>item.number>0&&item.number<=season&&item.count>0).sort((a,b)=>a.number-b.number),missing=[];if(!show)return missing;show.seasonEpisodeNumbers=show.seasonEpisodeNumbers&&typeof show.seasonEpisodeNumbers==='object'?show.seasonEpisodeNumbers:{};const continuous=hasContinuousNumbering(show,list);for(const item of seasons){for(const number of episodeNumbersForSeason(show,item,continuous)){if(item.number===season&&number>=episode)continue;const key=`${item.number}-${number}`;if(!watched.has(key))missing.push(key)}}return missing}
function showPreviousPrompt(id,season,missing){dialog.querySelector('.episode-prompt')?.remove();const prompt=document.createElement('div'),affectedSeasons=new Set(missing.map(key=>key.split('-')[0])).size;prompt.className='episode-prompt';prompt.innerHTML=`<div><strong>¿Marcar todos los anteriores?</strong><p>Faltan ${missing.length} ${missing.length===1?'episodio anterior':'episodios anteriores'}${affectedSeasons>1?` de ${affectedSeasons} temporadas`:''}.</p></div><div><button class="btn" data-action="confirm-previous">Marcar todos</button><button class="btn secondary" data-action="cancel-previous">Solo este</button></div>`;dialog.querySelector('.episode-list')?.before(prompt);pendingPrevious={id:String(id),season:Number(season),missing};prompt.scrollIntoView({block:'nearest'})}
const autoRefreshActions=new Set(['toggle-list','watch-next','episode','episode-real','confirm-previous','start-watching','stop-watching','resume-watching','movie-watched']);
document.addEventListener('click',event=>{const action=event.target.closest('[data-action]')?.dataset.action;if(autoRefreshActions.has(action))setTimeout(refreshVisibleView,0)},true);
document.addEventListener('click',event=>{const action=event.target.closest('[data-action]')?.dataset.action;if(!['episode-real','confirm-previous','cancel-previous'].includes(action))return;event.preventDefault();event.stopImmediatePropagation();if(action==='cancel-previous'){previousCheck++;pendingPrevious=null;dialog.querySelector('.episode-prompt')?.remove();return}if(action==='confirm-previous'){if(!pendingPrevious)return;const{id,season,missing}=pendingPrevious,list=state.watchedEpisodes[id]||[],missingSet=new Set(missing),previousStatus=state.showStatus[id]||'watching';missing.forEach(key=>{if(!list.includes(key))list.push(key)});state.watchedEpisodes[id]=list;state.watching[id]=list.length;addHistory(id,missing);const statusChanged=reconcileShowStatus(SHOWS.find(show=>show.id==id),{episodeChanged:true});pendingPrevious=null;dialog.querySelector('.episode-prompt')?.remove();updateEpisodeUI(id,season,false);save();persistEpisodeBatch(id,missing).then(async()=>{if(statusChanged)await persistTrackRow(id);showToast(statusChanged&&state.showStatus[id]==='completed'?'Serie finalizada automáticamente':`${missing.length} episodios anteriores guardados`)}).catch(error=>{state.watchedEpisodes[id]=list.filter(key=>!missingSet.has(key));state.watching[id]=state.watchedEpisodes[id].length;state.showStatus[id]=previousStatus;state.history=state.history.filter(item=>item.showId!=id||!missingSet.has(String(item.episode).replace(/^T(\d+) · E(\d+)$/,'$1-$2')));updateEpisodeUI(id,season,false);save();showToast(`No se guardaron los anteriores: ${error.message}`)});return}const button=event.target.closest('[data-action="episode-real"]'),id=button.dataset.id,season=Number(button.dataset.season),episode=Number(button.dataset.ep),key=`${season}-${episode}`,list=state.watchedEpisodes[id]||[],index=list.indexOf(key),check=++previousCheck;dialog.querySelector('.episode-prompt')?.remove();pendingPrevious=null;if(index>=0){list.splice(index,1);state.history=state.history.filter(item=>!(item.showId==id&&item.episode===`T${season} · E${episode}`));showToast('Episodio desmarcado')}else{list.push(key);addHistory(id,[key]);showToast('Episodio visto')}state.watchedEpisodes[id]=list;state.watching[id]=list.length;state.showStatus[id]=state.showStatus[id]||'watching';const statusChanged=reconcileShowStatus(SHOWS.find(show=>show.id==id),{episodeChanged:true});updateEpisodeUI(id,season);save();if(statusChanged)persistTrackRow(id).then(()=>showToast(state.showStatus[id]==='completed'?'Serie finalizada automáticamente':'Serie guardada en Viendo')).catch(error=>showToast(error.message));if(index<0){const missing=previousEpisodeKeys(id,season,episode,list);if(check===previousCheck&&list.includes(key)&&missing.length)showPreviousPrompt(id,season,missing)}},true);
document.addEventListener('click',event=>{if(!event.target.closest('[data-action="export"]'))return;event.preventDefault();event.stopImmediatePropagation();const backup={version:4,exportedAt:new Date().toISOString(),state,catalog:serverSnapshot().catalog},blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='maraton-copia.json';link.click();URL.revokeObjectURL(url)},true);
document.addEventListener('click',async e=>{const v=e.target.closest('[data-view]')?.dataset.view,show=e.target.closest('[data-show]')?.dataset.show,a=e.target.closest('[data-action]'),id=a?.dataset.id;if(v)render(v);if(show)openShow(show);if(!a)return;if(a.dataset.action==='close')dialog.close();if(a.dataset.action==='toggle-list'){const n=+id,i=state.watchlist.indexOf(n);i>=0?state.watchlist.splice(i,1):state.watchlist.push(n);save();showToast(i>=0?'Eliminada de tu lista':'Añadida a tu lista');if(dialog.open)openShow(n);else render();}if(a.dataset.action==='watch-next'){state.watching[id]=Math.min((state.watching[id]||0)+1,SHOWS.find(s=>s.id==id).episodes);save();showToast('Progreso actualizado');openShow(id);}if(a.dataset.action==='episode'){state.watching[id]=+a.dataset.ep;save();showToast('Episodio marcado');openShow(id);}if(a.dataset.action==='export'){const backup={version:3,exportedAt:new Date().toISOString(),state,catalog:SHOWS.filter(s=>s.tmdbId)};const blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='maraton-copia.json';link.click();URL.revokeObjectURL(url);}if(a.dataset.action==='import-tvtime')document.querySelector('#tvtimeFiles').click();if(a.dataset.action==='confirm-tvtime')confirmTvTimeImport();if(a.dataset.action==='cancel-import')importDialog.close();if(a.dataset.action==='logout'){try{await saveInFlight}catch{}await apiFetch('./api.php?action=logout',{method:'POST'});localStorage.removeItem(backupKey());localStorage.removeItem('maraton-state');localStorage.removeItem('maraton-tmdb-token');localStorage.removeItem('maraton-catalog');location.reload()}});
document.addEventListener('click',event=>{const button=event.target.closest('[data-action="toggle-list"]');if(button)queueMicrotask(()=>persistTrackRow(button.dataset.id).catch(error=>showToast(error.message)))});
document.addEventListener('click',async event=>{if(!event.target.closest('[data-action="clear-history"]'))return;if(!window.confirm('¿Quieres borrar todo el historial de actividad? Los episodios seguirán marcados como vistos.'))return;const response=await apiFetch('./api.php?action=history_clear',{method:'POST'}),result=await response.json().catch(()=>({}));if(!response.ok){showToast(result.error||'No se pudo borrar el historial');return}state.history=[];save();render('profile');showToast('Historial borrado')});
document.addEventListener('click',e=>{const a=e.target.closest('[data-action]');if(a?.dataset.action==='season')openShow(a.dataset.id,+a.dataset.season)});
document.addEventListener('change',e=>{if(e.target.id==='tvtimeFiles')startTvTimeImport([...e.target.files]);});
let searchTimer,searchRequest=0;const searchInput=document.querySelector('#searchInput');searchInput.addEventListener('input',e=>{const query=e.target.value.trim(),request=++searchRequest;clearTimeout(searchTimer);render('discover',query);if(!query)return;if(tmdbToken&&query.length>=2){searchTimer=setTimeout(async()=>{if(request!==searchRequest)return;app.innerHTML=discover(query,[],true);try{const results=await searchTmdb(query);if(request===searchRequest&&searchInput.value.trim()===query)app.innerHTML=discover(query,results)}catch(err){if(request===searchRequest)showToast(err.message)}},300)}});searchInput.addEventListener('search',()=>{if(!searchInput.value){searchRequest++;clearTimeout(searchTimer);render('discover')}});
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key==='k'){e.preventDefault();document.querySelector('#searchInput').focus()}if(e.key==='Escape'&&dialog.open)dialog.close()});
window.addEventListener('pagehide',()=>{if(serverSavePending||saveRevision>lastSavedRevision)apiFetch('./api.php?action=data',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},body:JSON.stringify(serverSnapshot())}).catch(()=>{})});
dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close()});
new MutationObserver(()=>{const body=dialog.querySelector('.dialog-body'),anchor=body?.querySelector('[data-action="toggle-list"]');if(!body||!anchor)return;const id=Number(anchor.dataset.id)||0,item=SHOWS.find(show=>show.id===id),movie=mediaType(item)==='movie',tracked=Object.prototype.hasOwnProperty.call(state.watching,String(id))||state.watchlist.includes(id),start=document.createElement('button');start.className='btn';start.dataset.action='start-watching';start.dataset.id=String(id);start.textContent=tracked?(movie?'Película añadida':'Serie añadida'):(movie?'Añadir película':'Añadir serie');start.disabled=tracked;anchor.replaceWith(start);if(item?.manual){const edit=document.createElement('button');edit.className='btn secondary';edit.dataset.action='edit-manual';edit.dataset.id=String(id);edit.textContent='Editar datos';start.parentElement?.append(edit)}queueMicrotask(syncStopWatchingButton)},).observe(dialog.querySelector('#dialogContent'),{childList:true});
function syncStopWatchingButton(){const start=dialog.querySelector('[data-action="start-watching"]');if(!start)return;const actions=start.parentElement,id=Number(start.dataset.id)||0,show=SHOWS.find(item=>item.id===id),movie=mediaType(show)==='movie',tracked=Object.prototype.hasOwnProperty.call(state.watching,String(id))||state.watchlist.includes(id),category=show?showCategory(show):'',watched=show?watchedCountForShow(show):0,wanted=!movie&&watched>0&&(category==='watching'||category==='dropped')?(category==='dropped'?'resume-watching':'stop-watching'):'';let existing=actions?.querySelector('[data-action="stop-watching"],[data-action="resume-watching"]');if(existing?.dataset.action!==wanted){existing?.remove();existing=null}if(wanted&&!existing&&actions){const button=document.createElement('button');button.className=wanted==='stop-watching'?'btn secondary stop-tracking':'btn secondary';button.dataset.action=wanted;button.dataset.id=String(id);button.textContent=wanted==='stop-watching'?'Ya no quiero seguir viéndola':'Retomar serie';actions.append(button)}let edit=actions?.querySelector('[data-action="edit-manual"]');if(show?.manual&&!edit&&actions){edit=document.createElement('button');edit.className='btn secondary';edit.dataset.action='edit-manual';edit.dataset.id=String(id);edit.textContent='Editar datos'}else if(!show?.manual)edit?.remove();let remove=actions?.querySelector('[data-action="delete-series"]');if(!tracked){remove?.remove();return}if(!remove&&actions){remove=document.createElement('button');remove.className='btn secondary delete-series';remove.dataset.action='delete-series';remove.dataset.id=String(id);remove.textContent=movie?'Eliminar película':'Eliminar serie';actions.append(remove)}}
new MutationObserver(syncStopWatchingButton).observe(dialog.querySelector('#dialogContent'),{childList:true,subtree:true});
new MutationObserver(()=>setTimeout(syncStopWatchingButton,0)).observe(dialog.querySelector('#dialogContent'),{childList:true,subtree:true});
document.addEventListener('click',async event=>{const start=event.target.closest('[data-action="start-watching"]'),library=event.target.closest('[data-library-open]');if(library){const category=library.dataset.libraryOpen,type=library.dataset.libraryMedia,grid=library.closest('.section-head').nextElementSibling,tracked=new Set([...Object.keys(state.watching).map(Number),...state.watchlist.map(Number)]),items=SHOWS.filter(show=>tracked.has(Number(show.id))&&mediaType(show)===type&&showCategory(show)===category),expanded=expandedProfileSections.has(`${type}:${category}`);if(expanded)expandedProfileSections.delete(`${type}:${category}`);else expandedProfileSections.add(`${type}:${category}`);library.setAttribute('aria-expanded',String(!expanded));grid.innerHTML=(expanded?items.slice(0,6):items).map(posterCard).join('');library.dataset.expanded=String(!expanded);library.textContent=expanded?'Ver todas':'Ver menos';return}if(!start)return;const id=Number(start.dataset.id)||0;if(!id||Object.prototype.hasOwnProperty.call(state.watching,String(id))||state.watchlist.includes(id))return;state.watching[id]=0;state.showStatus[id]='watching';reconcileShowStatus(SHOWS.find(show=>show.id==id));save();start.disabled=true;try{await persistTrackRow(id);showToast('Añadida a Ver más tarde');if(dialog.open)openShow(id)}catch(error){delete state.watching[id];delete state.showStatus[id];const listed=state.watchlist.indexOf(id);if(listed>=0)state.watchlist.splice(listed,1);save();start.disabled=false;showToast(error.message)} });
document.addEventListener('click',async event=>{const button=event.target.closest('[data-action="stop-watching"],[data-action="resume-watching"]');if(!button)return;const id=Number(button.dataset.id)||0,show=SHOWS.find(item=>item.id===id);if(!show)return;const previous=state.showStatus[id]||'watching',stopping=button.dataset.action==='stop-watching';button.disabled=true;state.showStatus[id]=stopping?'dropped':'watching';reconcileShowStatus(show);save();try{await persistTrackRow(id);showToast(stopping?'Guardada en Ya no sigo':'Serie retomada');if(dialog.open)openShow(id)}catch(error){state.showStatus[id]=previous;reconcileShowStatus(show);save();button.disabled=false;showToast(error.message)}});
document.addEventListener('click',async event=>{const button=event.target.closest('[data-action="movie-watched"]');if(!button)return;const id=Number(button.dataset.id)||0,movie=SHOWS.find(item=>item.id===id);if(!movie||mediaType(movie)!=='movie')return;const previous={watching:state.watching[id],watched:[...(state.watchedEpisodes[id]||[])],status:state.showStatus[id],watchlist:[...state.watchlist],history:[...state.history]},seen=watchedCountForShow(movie)>0;button.disabled=true;if(seen){state.watchedEpisodes[id]=[];state.watching[id]=0;state.history=state.history.filter(item=>Number(item.showId)!==id)}else{state.watchedEpisodes[id]=['1-1'];state.watching[id]=1;addHistory(id,['1-1'])}reconcileShowStatus(movie);save();try{await persistEpisodeRow(id,1,1,!seen);await persistTrackRow(id);showToast(seen?'Película marcada como no vista':'Película marcada como vista');if(dialog.open)openShow(id)}catch(error){state.watching[id]=previous.watching;state.watchedEpisodes[id]=previous.watched;if(previous.status===undefined)delete state.showStatus[id];else state.showStatus[id]=previous.status;state.watchlist=previous.watchlist;state.history=previous.history;save();button.disabled=false;showToast(error.message)}});
document.addEventListener('click',async event=>{const button=event.target.closest('[data-action="delete-series"]');if(!button)return;const id=Number(button.dataset.id)||0,show=SHOWS.find(item=>item.id===id),movie=mediaType(show)==='movie';if(!show||!window.confirm(`¿Eliminar ${show.title}? Se borrarán ${movie?'su estado de vista':'todos sus capítulos vistos'} y su progreso.`))return;button.disabled=true;try{await persistDeleteShow(id);delete state.watching[id];delete state.watchedEpisodes[id];delete state.showStatus[id];delete state.ratings[id];state.watchlist=state.watchlist.filter(item=>Number(item)!==id);state.history=state.history.filter(item=>Number(item.showId)!==id);const index=SHOWS.findIndex(item=>item.id===id);if(index>=0)SHOWS.splice(index,1);save();dialog.close();render(currentView);showToast('Título eliminado')}catch(error){button.disabled=false;showToast(error.message)}});
document.addEventListener('click',event=>{const add=event.target.closest('[data-action="manual-add"]'),edit=event.target.closest('[data-action="edit-manual"]');if(add)openManualTitleForm(add.dataset.query||searchInput.value.trim());else if(edit)openManualTitleForm('',Number(edit.dataset.id)||0)});
document.addEventListener('change',event=>{if(event.target.name!=='contentType'||event.target.form?.id!=='manualTitleForm')return;const fields=event.target.form.querySelector('[data-manual-series-fields]');fields.hidden=event.target.value==='movie';fields.querySelector('input').required=event.target.value!=='movie'});
document.addEventListener('submit',async event=>{if(event.target.id!=='manualTitleForm')return;event.preventDefault();const form=event.target,data=Object.fromEntries(new FormData(form)),editId=Number(form.dataset.id)||0,existing=SHOWS.find(show=>show.id===editId&&show.manual===true),title=String(data.title||'').trim(),type=data.contentType==='movie'?'movie':'tv',year=String(data.year||'').trim(),description=String(data.description||'').trim();if(!title||title.length>180){showToast('Escribe un título válido');return}if(year&&!/^\d{4}$/.test(year)){showToast('El año debe tener cuatro cifras');return}if(existing&&existing.contentType!==type&&watchedCountForShow(existing)>0){showToast('No puedes cambiar el tipo de un título con progreso');return}const counts=type==='tv'?String(data.episodeCounts||'').split(/[,;\s]+/).filter(Boolean).map(Number):[];if(type==='tv'&&(!counts.length||counts.some(count=>!Number.isInteger(count)||count<1||count>1000)||counts.reduce((sum,count)=>sum+count,0)>5000)){showToast('Indica los episodios de cada temporada');return}const id=existing?.id||nextManualId(),previous=existing?structuredClone(existing):null,previousTracking={watching:state.watching[id],status:state.showStatus[id],watchlist:[...state.watchlist]},show={...existing,id,tmdbId:0,manual:true,contentType:type,title,year:year||'—',genre:type==='movie'?'Película':'Serie',poster:'icon.svg',backdrop:'',rating:'—',seasons:type==='movie'?0:counts.length,episodes:type==='movie'?1:counts.reduce((sum,count)=>sum+count,0),runtime:0,desc:description||'Título añadido manualmente porque todavía no aparece en TMDB.',seasonMeta:type==='movie'?[]:counts.map((count,index)=>({number:index+1,count,name:`Temporada ${index+1}`})),nextEpisode:null,status:existing?.status||'',seasonEpisodeNumbers:existing?.seasonEpisodeNumbers||{},metadataCheckedAt:Date.now()};storeShows([show]);if(!existing){state.watching[id]=0;state.showStatus[id]='watching'}reconcileShowStatus(show);save();const submit=form.querySelector('[type="submit"]');submit.disabled=true;try{await persistTrackRow(id);dialog.close();libraryFilter='all';libraryMediaFilter=type;render('library');showToast(existing?'Datos actualizados':'Título añadido a tu biblioteca')}catch(error){const index=SHOWS.findIndex(item=>item.id===id);if(previous)SHOWS[index]=previous;else if(index>=0)SHOWS.splice(index,1);if(previousTracking.watching===undefined)delete state.watching[id];else state.watching[id]=previousTracking.watching;if(previousTracking.status===undefined)delete state.showStatus[id];else state.showStatus[id]=previousTracking.status;state.watchlist=previousTracking.watchlist;save();submit.disabled=false;showToast(error.message)}});
document.addEventListener('change',e=>{const action=e.target.dataset.action,id=Number(e.target.dataset.id)||0;if(action==='show-status'){state.showStatus[id]=['watching','paused','completed','dropped'].includes(e.target.value)?e.target.value:'watching';if(!state.watching[id])state.watching[id]=0;save();persistTrackRow(id).catch(error=>showToast(error.message));showToast('Estado actualizado')}if(action==='rate-show'){const rating=Number(e.target.value);if(rating>=1&&rating<=10)state.ratings[id]=rating;else delete state.ratings[id];save();persistTrackRow(id).catch(error=>showToast(error.message));showToast(rating?'Valoración guardada':'Valoración eliminada')}});
document.addEventListener('change',event=>{if(['show-status','rate-show'].includes(event.target.dataset.action))setTimeout(refreshVisibleView,0)});
dialog.addEventListener('close',refreshVisibleView);
document.addEventListener('click',e=>{const action=e.target.closest('[data-action]')?.dataset.action;if(action==='toggle-profile-edit'){render(currentView==='profile-edit'?'profile':'profile-edit');window.scrollTo(0,0)}});
document.addEventListener('submit',async e=>{if(e.target.id!=='profileForm')return;e.preventDefault();const data=Object.fromEntries(new FormData(e.target)),name=String(data.name||'').trim(),email=String(data.email||'').trim().toLowerCase(),bio=String(data.bio||'').trim(),color=String(data.avatarColor||'');if(name.length<2||name.length>80){showToast('El nombre debe tener entre 2 y 80 caracteres');return}if(email&&!e.target.elements.email.checkValidity()){showToast('Introduce un correo válido');return}try{await persistProfile(email,data.emailProof,name,bio,color);state.name=name;state.profile={...state.profile,bio,avatarColor:color};save();currentUser={...currentUser,name,email};render('profile');showToast('Perfil guardado')}catch(error){showToast(error.message)}});
if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(registration=>registration.update()).catch(()=>{});
function setAuthMode(mode,hasUsers=true){authMode=mode;const register=mode==='register',forgot=mode==='forgot',reset=mode==='reset-confirm',login=mode==='login',password=document.querySelector('[name=password]'),name=document.querySelector('[name=name]'),username=document.querySelector('[name=username]'),email=document.querySelector('[name=email]'),identifier=document.querySelector('[name=identifier]'),confirm=document.querySelector('[name=confirmPassword]'),secondary=document.querySelector('#authSecondary'),titles={login:['Iniciar sesión','Introduce tu usuario y contraseña para entrar.'],register:['Crear tu cuenta','El correo te servirá para recuperar la cuenta.'],forgot:['Recuperar tu cuenta','Introduce tu usuario o correo y te enviaremos un enlace seguro.'],'reset-confirm':['Nueva contraseña','Elige una contraseña nueva para volver a entrar.']},copy=titles[mode]||titles.login;document.querySelector('#authTitle').textContent=copy[0];document.querySelector('#authHelp').textContent=copy[1];document.querySelector('.auth-tabs').hidden=forgot||reset;document.querySelector('#nameField').hidden=!register;document.querySelector('#usernameField').hidden=forgot||reset;document.querySelector('#emailField').hidden=!register;document.querySelector('#recoveryField').hidden=!forgot;document.querySelector('#passwordField').hidden=forgot;document.querySelector('#confirmField').hidden=!(register||reset);document.querySelector('#registerPrivacy').hidden=!register;document.querySelector('#passwordStrength').hidden=!(register||reset);document.querySelector('#authSubmit').textContent=register?'Crear mi cuenta':forgot?'Enviar enlace':reset?'Guardar nueva contraseña':'Entrar';secondary.hidden=register;secondary.textContent=forgot||reset?'Volver al inicio de sesión':'He olvidado mi contraseña';password.autocomplete=register||reset?'new-password':'current-password';name.required=register;username.required=login||register;email.required=register;identifier.required=forgot;password.required=!forgot;confirm.required=register||reset;if(!register){name.value='';email.value=''}if(!forgot)identifier.value='';if(!(register||reset))confirm.value='';document.querySelectorAll('[data-auth-mode]').forEach(button=>{const active=button.dataset.authMode===mode;button.classList.toggle('active',active);button.setAttribute('aria-selected',String(active))});const error=document.querySelector('#authError');error.textContent='';error.classList.remove('success');if(!hasUsers&&login)document.querySelector('#authHelp').textContent='Todavía no hay cuentas. Selecciona “Crear cuenta” para comenzar.'}
document.querySelectorAll('[data-auth-mode]').forEach(button=>button.addEventListener('click',()=>setAuthMode(button.dataset.authMode)));
document.querySelector('#authSecondary').addEventListener('click',()=>{if(authMode==='login'){if(!passwordResetAvailable){const error=document.querySelector('#authError');error.textContent='La recuperación por correo todavía no está configurada.';error.classList.remove('success');return}setAuthMode('forgot')}else setAuthMode('login')});
document.querySelector('[data-action="toggle-password"]').addEventListener('click',e=>{const input=document.querySelector('[name=password]'),show=input.type==='password';input.type=show?'text':'password';e.currentTarget.textContent=show?'Ocultar':'Ver';e.currentTarget.setAttribute('aria-label',show?'Ocultar contraseña':'Mostrar contraseña')});
document.querySelector('[name=password]').addEventListener('input',e=>{const value=e.target.value,score=[value.length>=8,value.length>=12,/[a-z]/.test(value)&&/[A-Z]/.test(value),/\d/.test(value),/[^\w]/.test(value)].filter(Boolean).length,bar=document.querySelector('#passwordStrength i'),label=document.querySelector('#passwordStrength small'),levels=['Usa 8 caracteres o más','Contraseña débil','Contraseña aceptable','Contraseña buena','Contraseña fuerte','Contraseña muy fuerte'];bar.style.width=`${score*20}%`;bar.style.background=score<2?'#ff6b6b':score<4?'#ffb74d':'#35d69f';label.textContent=levels[score]});
document.addEventListener('click',async event=>{
 const button=event.target.closest('[data-action="unlock-registration"]');
 if(!button||!currentUser?.isAdmin||!confirm('¿Quitar las esperas de registro de todos los navegadores? No se modifican las cuentas.'))return;
 button.disabled=true;
 try{const response=await apiFetch('./api.php?action=unlock_registration',{method:'POST'});if(!response.ok)throw new Error('No se pudo desbloquear el registro');showToast('Registros desbloqueados');openAdminAccounts(1)}
 catch(error){showToast(error.message);button.disabled=false}
});
let authPending=false,registrationUntil=0,registrationTimer;
function registrationWaiting(){
 clearTimeout(registrationTimer);
 const button=document.querySelector('#authSubmit'),error=document.querySelector('#authError');
 const left=Math.ceil((registrationUntil-Date.now())/1000);
 if(authMode!=='register'||left<=0){
   if(button.dataset.waiting){delete button.dataset.waiting;button.disabled=authPending;if(authMode==='register')error.textContent='';}
   return false;
 }
 button.dataset.waiting='1';button.disabled=true;
 error.textContent='Podrás volver a intentarlo en '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0')+'.';
 registrationTimer=setTimeout(registrationWaiting,1000);return true;
}
document.querySelectorAll('[data-auth-mode]').forEach(tab=>tab.addEventListener('click',registrationWaiting));
authForm.addEventListener('submit',async e=>{e.preventDefault();if(authPending||registrationWaiting())return;const b=Object.fromEntries(new FormData(authForm)),error=document.querySelector('#authError'),button=document.querySelector('#authSubmit');error.textContent='';error.classList.remove('success');if(!authForm.checkValidity()){authForm.reportValidity();return}if((authMode==='register'||authMode==='reset-confirm')&&b.password!==b.confirmPassword){error.textContent='Las contraseñas no coinciden';document.querySelector('[name=confirmPassword]').focus();return}delete b.confirmPassword;authPending=true;button.disabled=true;const original=button.textContent;button.innerHTML='<span class="spinner"></span> Comprobando…';try{if(authMode==='forgot'){const r=await apiFetch('./api.php?action=password_reset_request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier:b.identifier})}),data=await r.json();if(!r.ok)throw new Error(data.error||'No se pudo enviar la solicitud');error.textContent=data.message;error.classList.add('success');return}if(authMode==='reset-confirm'){const r=await apiFetch('./api.php?action=password_reset_confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:resetToken,password:b.password})}),data=await r.json();if(!r.ok)throw new Error(data.error||'No se pudo cambiar la contraseña');csrfToken=data.csrfToken||csrfToken;resetToken='';history.replaceState({},'',location.pathname);authForm.reset();setAuthMode('login');document.querySelector('#authHelp').textContent=data.message;return}const r=await apiFetch(`./api.php?action=${authMode}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),data=await r.json();if(r.status===429&&authMode==='register'&&data.retryAfter){registrationUntil=Date.now()+Number(data.retryAfter)*1000;return}if(!r.ok)throw new Error(data.error||'No se pudo acceder');currentUser=data.user;csrfToken=data.csrfToken||csrfToken;if(authMode==='register'){state={...structuredClone(defaultState),name:data.user.name};await apiFetch('./api.php?action=data',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(serverSnapshot())})}authScreen.hidden=true;authForm.reset();await loadUserData();if(authMode==='register'&&!installLink.hidden&&currentUser)openInstall()}catch(err){error.textContent=err.message}finally{authPending=false;button.disabled=false;button.textContent=original;registrationWaiting()}});
async function loadUserData(){try{const response=await fetch('./api.php?action=data',{cache:'no-store'}),data=await response.json();if(response.status===401||response.status===403){location.reload();return}if(!response.ok)throw new Error(data.error||'No se pudieron cargar los datos');const local=readLocalBackup(),recoverLocal=data.exists&&activityScore(data.state)===0&&activityScore(local?.state)>0;if(recoverLocal){state=ensureState(local.state);tmdbToken='server';SHOWS=[];if(Array.isArray(local.catalog))storeShows(local.catalog);await persistServer();showToast('Datos recuperados y migrados a SQLite')}else if(data.exists&&data.state){state=ensureState(data.state);tmdbToken='server';SHOWS=[];if(Array.isArray(data.catalog))storeShows(data.catalog);writeLocalBackup(Date.parse(data.savedAt)||Date.now())}else{state=ensureState({...structuredClone(defaultState),name:currentUser.name});writeLocalBackup();await persistServer()}if(data.watchTime&&!recoverLocal){storedTime={owner:currentUser.id,minutes:data.watchTime.minutes,pending:data.watchTime.pending};if(data.watchTime.pending)updateWatchTime(data.watchTime).catch(()=>{})}else scheduleWatchTime();render();refreshTrackedStatuses().catch(()=>{})}catch(error){const local=readLocalBackup();if(local?.state){state=ensureState(local.state);SHOWS=[];if(Array.isArray(local.catalog))storeShows(local.catalog);render();showToast('Sin conexión: usando copia de emergencia')}else throw error}}
async function bootstrap(){try{localStorage.removeItem('maraton-state');localStorage.removeItem('maraton-tmdb-token');localStorage.removeItem('maraton-catalog');const r=await fetch('./api.php?action=status',{cache:'no-store'}),status=await r.json();csrfToken=status.csrfToken||'';passwordResetAvailable=status.passwordResetAvailable===true;document.querySelector('[data-auth-mode="register"]').hidden=status.registrationOpen===false;if(/^[a-f0-9]{64}$/.test(resetToken)){setAuthMode('reset-confirm',status.hasUsers);authScreen.hidden=false;return}if(!status.authenticated){setAuthMode(status.hasUsers?'login':'register',status.hasUsers);authScreen.hidden=false;return}currentUser=status.user;authScreen.hidden=true;await loadUserData()}catch{authScreen.hidden=false;document.querySelector('#authError').textContent='No se pudo conectar con el servidor.'}}
const installBox=document.querySelector('#installBox'),installLink=document.querySelector('#installLink');
const installNow=document.querySelector('#installNow'),installHelp=document.querySelector('#installHelp');
let installEvent=null;
installLink.hidden=matchMedia('(display-mode: standalone)').matches||!!navigator.standalone;
function openInstall(){
 const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
 installNow.hidden=!installEvent;
 installBox.querySelector('.secondary').textContent=installEvent?'Ahora no':'Cerrar';
 installHelp.textContent=installEvent?'¿Quieres instalar Maratón en este dispositivo?':
 ios?'Pulsa Compartir → Añadir a pantalla de inicio → Añadir. Si no aparece, abre esta web en Safari.':
 /Android/.test(navigator.userAgent)?'En el menú ⋮ elige «Instalar aplicación» o «Añadir a pantalla de inicio». Si no aparece, abre la web en Chrome.':
 'Busca «Instalar Maratón» en la barra de direcciones o en el menú del navegador. Si no aparece, arrastra el icono junto a la dirección al escritorio para crear un acceso directo.';
 if(!installBox.open)installBox.showModal();
}
window.addEventListener('beforeinstallprompt',event=>{
 event.preventDefault();installEvent=event;
 if(installBox.open)openInstall();
});
window.addEventListener('appinstalled',()=>{installLink.hidden=true;installEvent=null;installBox.close()});
installLink.onclick=openInstall;
installBox.querySelector('.secondary').onclick=()=>installBox.close();
installNow.onclick=async()=>{
 const pending=installEvent;installEvent=null;installBox.close();
 try{await pending.prompt()}catch{openInstall()}
};

async function bugRequest(action,payload){
 const response=await apiFetch('./api.php?action='+action,{
   method:payload?'POST':'GET',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
   body:JSON.stringify(payload)
 });
 const data=await response.json();
 if(!response.ok)throw new Error(data.error||'No se pudo completar la solicitud.');
 return data;
}
const reportBox=document.querySelector('#reportBox'),reportForm=document.querySelector('#reportForm');
document.querySelector('#reportLink').onclick=()=>reportBox.showModal();
reportForm.querySelector('.secondary').onclick=()=>reportBox.close();
reportBox.onclose=()=>{reportForm.reset();reportForm.querySelector('[role=alert]').textContent=''};
reportForm.onsubmit=async event=>{
 event.preventDefault();
 const submit=reportForm.querySelector('[type=submit]');
 if(submit.disabled)return;
 submit.disabled=true;
 try{
   await bugRequest('report_bug',{message:reportForm.querySelector('textarea').value});
   reportBox.close();showToast('Aviso enviado');
 }catch(error){reportForm.querySelector('[role=alert]').textContent=error.message}
 finally{submit.disabled=false}
};
async function loadBugInbox(inbox){
 inbox.textContent='Cargando avisos…';
 try{
   const {reports}=await bugRequest('admin_bugs');
   inbox.innerHTML='<h2>Errores pendientes</h2>';
   if(!reports.length)inbox.append('No hay avisos pendientes.');
   for(const report of reports){
     const row=document.createElement('article');
     row.innerHTML='<h3></h3><p class="bug-message"></p><button class="btn secondary">Marcar como resuelto</button>';
     row.querySelector('h3').textContent='Cuenta #'+report.user_id+' · '+new Date(report.created_at).toLocaleString('es-ES');
     row.querySelector('p').textContent=report.message;
     const button=row.querySelector('button');
     button.onclick=async()=>{
       button.disabled=true;
       try{await bugRequest('resolve_bug',{id:report.id});await loadBugInbox(inbox)}
       catch(error){button.disabled=false;showToast(error.message)}
     };
     inbox.append(row);
   }
 }catch{inbox.textContent='No se pudieron cargar los avisos.'}
}
// A tab can stay open across midnight. Count its next interaction, not idle time.
let activityDay='',nextActivityCheck=0;
function noteActivity(event){
  if(!event.isTrusted||!currentUser||!authScreen.hidden||Date.now()<nextActivityCheck)return;
  nextActivityCheck=Date.now()+30000;
  const day=currentUser.id+':'+new Intl.DateTimeFormat('es-ES',{timeZone:'Europe/Madrid'}).format(new Date());
  if(day===activityDay)return;
  apiFetch('./api.php?action=activity',{method:'POST'}).then(response=>{if(response.ok)activityDay=day}).catch(()=>{});
}
document.addEventListener('pointerdown',noteActivity,{passive:true});
document.addEventListener('keydown',noteActivity);
bootstrap();
