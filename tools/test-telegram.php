<?php
require __DIR__.'/../docker/telegram.php';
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
echo "Telegram: OK\n";
