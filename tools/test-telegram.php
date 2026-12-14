<?php
require __DIR__.'/../docker/telegram.php';
require_once __DIR__.'/../security.php';
require __DIR__.'/monitor-maraton.php';
$msg=['from'=>['id'=>123],'chat'=>['id'=>123,'type'=>'private'],'text'=>'/usuarios'];
if(privateCommand($msg,'123')!=='/usuarios'||privateCommand($msg,'456')!=='')throw new LogicException('Owner');
$msg['chat']['type']='group';
if(privateCommand($msg,'123')!=='')throw new LogicException('Group');
$db=new PDO('sqlite::memory:');
$db->exec("CREATE TABLE users(id INTEGER,auth_version INTEGER,created_at TEXT,username TEXT,suspended INTEGER);
 INSERT INTO users VALUES(1,1,'2020-01-01','owner',0);
 CREATE TABLE account_activity(user_id INTEGER PRIMARY KEY,last_day TEXT);
 CREATE TABLE login_attempts(attempts INTEGER,window_started INTEGER);
 CREATE TABLE bug_reports(id INTEGER PRIMARY KEY,user_id INTEGER,message TEXT,resolved INTEGER);
 CREATE TABLE admin_events(operation TEXT);
 CREATE TABLE notification_counts(slot INTEGER,kind TEXT,n INTEGER)");
$slot=intdiv(time(),900);
$db->exec("INSERT INTO notification_counts VALUES($slot,'register',2),($slot,'failed',9)");
$state=[];
$first=botAlerts($db,$state);
if(!str_contains($first,'Nuevas cuentas: 2')||str_contains($first,'Intentos fallidos de inicio')||botAlerts($db,$state)!=='')throw new LogicException('Duplicate');
$db->exec("UPDATE notification_counts SET n=10 WHERE kind='failed'");
if(!str_contains(botAlerts($db,$state),'Intentos fallidos de inicio'))throw new LogicException('Threshold');
$db->exec("INSERT INTO users VALUES(2,1,'".gmdate('c')."','test',1);
 INSERT INTO account_activity VALUES(1,'".(new DateTimeImmutable('now',new DateTimeZone('Europe/Madrid')))->format('Y-m-d')."');
 INSERT INTO bug_reports VALUES(12,2,'Error en series test@example.org',0),(13,2,'Resuelto',1)");
$info=botInfo($db);
foreach(['Registradas hoy: 1','Activas hoy: 1','Cuentas en total: 2','Errores pendientes: 1','@test'] as $label)
    if(!str_contains($info['/resumen'],$label))throw new LogicException($label);
$detail=botCommand($db,'/bug 12','');
if(str_contains($detail,'example.org')||!str_contains($detail,'Error en series'))throw new LogicException('Bug privacy');
$alerts=botAlerts($db,$state);
if(!str_contains($alerts,'/bug 12')||!str_contains($alerts,'@test')||botAlerts($db,$state)!=='')throw new LogicException('Alerts');
$monitor=[];
foreach([false,false,true,false,false,false,false,true,true] as $i=>$ok)
    if((monitorChange($monitor,$ok,$i*60)!==null)!==in_array($i,[5,7],true))throw new LogicException('Outage');
$db->exec("INSERT INTO notification_counts VALUES($slot,'error',2)");
recordServiceError($db,'tmdb',502,'private@example.com',429);
recordServiceError($db,'tmdb',502,'private@example.com',429);
$firstError=botAlerts($db,$state);
if(!str_contains($firstError,'límite de solicitudes')||!str_contains($firstError,'Casos en 24 h: 2')||
   str_contains($firstError,'private@')||str_contains($firstError,'Errores internos'))throw new LogicException('Error details');
$db->exec('UPDATE service_errors SET slot=slot-1,last_seen=last_seen-900');
recordServiceError($db,'tmdb',502,'',429);
if(botAlerts($db,$state)!=='')throw new LogicException('Repeated error');
recordServiceError($db,'watch_time',500,'private@example.com');
if(!str_contains(botAlerts($db,$state),'Tiempo visto'))throw new LogicException('Different failures');
$details=botCommand($db,'/errores','');
foreach(['/seguridad','/resumen'] as $command){
    $summary=botCommand($db,$command,'');
    if(!str_contains($summary,$details)||!str_contains($summary,'Tiempo visto')||
       !str_contains($summary,'límite de solicitudes')||!str_contains($summary,'Último:'))throw new LogicException($command);
}
if(!str_contains($details,'Casos en 24 h: 3')||!str_contains($details,'sin detalle: 2')||str_contains($details,'private@'))throw new LogicException('Error history');
foreach($state['incidents'] as &$last)$last-=3700;
unset($last);
recordServiceError($db,'tmdb',502,'',429);
if(!str_contains(botAlerts($db,$state),'TMDB'))throw new LogicException('Recurring incident');
putenv('MARATON_ALERTS=1');
$db->exec('CREATE TABLE watched_episodes(user_id INTEGER,show_id INTEGER,season INTEGER,episode INTEGER)');
progressIncident($db,2,90,[[1,4],[1,5]],true,false);
progressIncident($db,2,90,[[1,4]],true,false);
if(!str_contains(botAlerts($db,$state),'2 cambios')||botAlerts($db,$state)!=='')throw new LogicException('Pending');
$db->exec('INSERT INTO watched_episodes VALUES(1,90,1,4),(2,90,1,6)');
progressIncident($db,1,90,[[1,4]],true,true);
progressIncident($db,2,90,[[1,6]],true,true);
progressIncident($db,2,90,[[1,4]],false,true);
progressIncident($db,2,90,[[1,4]],true,true);
if(botAlerts($db,$state)!=='')throw new LogicException('Unrelated or uncommitted');
$db->exec('INSERT INTO watched_episodes VALUES(2,90,1,4)');
progressIncident($db,2,90,[[1,4]],true,true);
$partial=botAlerts($db,$state);
if(!str_contains($partial,'1 cambio confirmado')||!str_contains($partial,'pendiente de confirmar: 1'))throw new LogicException('Partial');
$db->exec('INSERT INTO watched_episodes VALUES(2,90,1,5)');
progressIncident($db,2,90,[[1,4],[1,5]],true,true);
if(!str_contains(botAlerts($db,$state),'No quedan')||botAlerts($db,$state)!=='')throw new LogicException('Recovery');
progressIncident($db,2,90,[[1,4]],false,false);
$db->exec('DELETE FROM watched_episodes WHERE user_id=2 AND episode=4');
progressIncident($db,2,90,[[1,4]],false,true);
if(!str_contains(botAlerts($db,$state),'1 cambio confirmado')||!str_contains(botInfo($db)['/errores'],'3 cambios confirmados'))throw new LogicException('Unmark');
foreach([
    ['tmdb',['path'=>'/movie/1'],['path'=>'/movie/2']],
    ['image',['path'=>'/t/p/w500/a.jpg'],['path'=>'/t/p/w500/b.jpg']],
    ['profile',['name'=>'A','email'=>'hidden@example.com'],['name'=>'B']],
    ['track',['showId'=>12,'status'=>'watching'],['showId'=>12,'status'=>'completed']],
    ['admin_manage',['id'=>5,'operation'=>'restore'],['id'=>5,'operation'=>'remove']],
    ['watch_time',['rows'=>[[1,1,1,45]]],['rows'=>[[2,1,1,45]]]]
] as [$action,$target,$other]){
    $retryScope=retryScope($action,1,$target);
    recordServiceError($db,$action,500,'');
    recordServiceError($db,$action,500,'');
    confirmRetry($db,retryScope($action,2,$target));
    confirmRetry($db,retryScope($action,1,$other));
    if(!str_contains(serviceStatus($db),'Sin confirmar (1)')||serviceStatus($db,$state)!=='')throw new LogicException('Unrelated recovery '.$action);
    confirmRetry($db,$retryScope);
    confirmRetry($db,$retryScope);
    $notice=botAlerts($db,$state);
    if(!str_contains($notice,'Operaciones recuperadas: 1')||str_contains($notice,'hidden@')||botAlerts($db,$state)!=='')throw new LogicException('Recovery '.$action);
}
if(!str_contains(botInfo($db)['/errores'],'Perfil guardado'))throw new LogicException('Recovery report');
echo "Telegram: OK\n";
