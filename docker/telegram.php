<?php
declare(strict_types=1);
if(PHP_SAPI!=='cli')exit;
require_once is_file(__DIR__.'/../admin.php')?__DIR__.'/../admin.php':'/var/www/html/admin.php';

function telegram(string $method,array $args):array {
    $ctx=stream_context_create(['http'=>['method'=>'POST','timeout'=>20,'follow_location'=>0,
        'header'=>"Content-Type: application/json\r\n",'content'=>json_encode($args,JSON_THROW_ON_ERROR)]]);
    $raw=@file_get_contents('https://api.telegram.org/bot'.getenv('MARATON_TELEGRAM_TOKEN').'/'.$method,false,$ctx);
    $response=json_decode($raw?:'{}',true);
    if(empty($response['ok']))throw new RuntimeException('Telegram no disponible');
    return $response['result'];
}
function privateCommand(array $message,string $chat):string {
    if(($message['chat']['type']??'')!=='private'||(string)($message['chat']['id']??'')!==$chat||
        (string)($message['from']['id']??'')!==$chat||!empty($message['from']['is_bot']))return '';
    return explode('@',trim($message['text']??''))[0];
}
function bugText(array $row,int $limit=160):string {
    $text=preg_replace('/[\p{C}\s]+/u',' ',trim($row['message']));
    $text=preg_replace('/https?:\/\/\S+|\S+@\S+|[\w-]{32,}/iu','[oculto]',$text);
    $text=preg_replace('/(contraseña|password|token|clave)\s*[:=]?\s*\S+/iu','$1 [oculto]',$text);
    return '#'.$row['id'].' · Cuenta '.$row['user_id'].' — '.mb_substr($text,0,$limit).(mb_strlen($text)>$limit?'…':'');
}
function bugPage(PDO $db,int $page=1,int $size=5):string {
    $total=(int)$db->query('SELECT COUNT(*) FROM bug_reports WHERE resolved=0')->fetchColumn();
    $offset=($page-1)*$size;
    $lines=["Errores pendientes: $total"];
    foreach($db->query("SELECT id,user_id,message FROM bug_reports WHERE resolved=0 ORDER BY id DESC LIMIT $size OFFSET $offset") as $row){
        $lines[]=bugText($row);
    }
    if($total>$offset+$size)$lines[]='Siguiente: /bugs '.($page+1);
    if($total)$lines[]='Detalle: /bug ID';
    return implode("\n",$lines);
}
function blockedAccounts(PDO $db,int $page=1):string {
    $count=(int)$db->query('SELECT COUNT(*) FROM users WHERE suspended=1')->fetchColumn();
    $temporary=(int)$db->query('SELECT COUNT(*) FROM login_attempts WHERE attempts>=5 AND window_started>'.(time()-900))->fetchColumn();
    $offset=($page-1)*15;
    $lines=["Cuentas suspendidas: $count"];
    foreach($db->query("SELECT id,username FROM users WHERE suspended=1 ORDER BY id LIMIT 15 OFFSET $offset") as $row){
        $lines[]='#'.$row['id'].' · @'.$row['username'];
    }
    if($count>$offset+15)$lines[]='Siguiente: /bloqueados '.($page+1);
    $lines[]="Bloqueos temporales de acceso: $temporary";
    return implode("\n",$lines);
}
function recentErrors(PDO $db):array {
    if(!$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_errors'")->fetchColumn())return [];
    $cutoff=intdiv(time(),900)-96;
    return $db->query("SELECT code,reason,SUM(n) AS total,MAX(last_seen) AS latest FROM service_errors
        WHERE slot>$cutoff AND reason NOT LIKE 'Portadas:%' GROUP BY code,reason ORDER BY latest DESC")->fetchAll(PDO::FETCH_ASSOC);
}
function errorLine(array $row):string {
    $time=(new DateTimeImmutable('@'.$row['latest']))->setTimezone(new DateTimeZone('Europe/Madrid'));
    return $row['reason']." · HTTP ".$row['code']."\nÚltimo: ".$time->format('d/m H:i')." · Casos en 24 h: ".$row['total'];
}
function incidentLabel(string $value):string {
    $value=preg_replace('/[\p{C}\s]+/u',' ',trim($value));
    return mb_substr(preg_replace('~https?://\S+|\S+@\S+~iu','[oculto]',$value),0,120);
}
function progressStatus(PDO $db,?array &$state=null):string {
    $tables=$db->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(PDO::FETCH_COLUMN);
    $cutoff=time()-86400;
    $lines=[];$groups=[];$open=0;$resolved=0;$newOpen=0;$newDone=0;
    $titles=in_array('incident_titles',$tables,true);
    $catalog=in_array('saved_shows',$tables,true);
    foreach(['progress_incidents','track_incidents'] as $table){
        if(!in_array($table,$tables,true))continue;
        $track=$table==='track_incidents';
        $idKey=$track?'trackId':'progressId';
        $doneKey=$track?'trackConfirmed':'confirmed';
        $cursor=$state[$idKey]??0;
        $seen=[];
        $fields=$track?'NULL AS season,NULL AS episode,NULL AS wanted':'i.season,i.episode,i.wanted';
        $fields.=$titles?',t.title,t.kind':',NULL AS title,NULL AS kind';
        $join=$titles?' LEFT JOIN incident_titles t ON t.user_id=i.user_id AND t.show_id=i.show_id':'';
        if($catalog){
            $fields.=",CASE WHEN t2.payload IS NOT NULL AND ".($titles?'t.title IS NULL':'1')." THEN t2.payload END AS fallback";
            $join.=' LEFT JOIN saved_shows t2 ON t2.user_id=i.user_id AND t2.show_id=i.show_id';
        }
        $sql="SELECT i.id,i.user_id,i.show_id,i.resolved_at,i.failed_at,u.username,$fields
            FROM $table i JOIN users u ON u.id=i.user_id $join
            WHERE i.resolved_at IS NULL OR i.resolved_at>=$cutoff ORDER BY i.id";
        foreach($db->query($sql) as $row){
            $id=(int)$row['id'];
            $cursor=max($cursor,$id);
            $done=$row['resolved_at']!==null;
            if($done){
                $resolved++;$seen[$id]=1;
                if(isset($state[$doneKey][$id]))continue;
                $newDone++;
            }else{
                $open++;
                if($id<=($state[$idKey]??0))continue;
                $newOpen++;
            }
            $fallback=json_decode($row['fallback']??'{}',true);
            $movie=($row['kind']??$fallback['contentType']??'tv')==='movie';
            $key=implode(':',[$table,$done?1:0,$row['user_id'],$row['show_id'],$row['wanted'],$row['season']]);
            if(!isset($groups[$key])){
                $title=incidentLabel((string)($row['title']??$fallback['title']??''))?:'Título #'.$row['show_id'];
                $who='@'.incidentLabel($row['username']);
                $operation=$track?'guardar en la biblioteca':($row['wanted']?'marcar como visto':'desmarcar');
                $groups[$key]=['label'=>($done?'✅ Guardado confirmado':'🔴 No se pudo '.$operation)." · $who\n".($movie?'Película':'Serie').": $title",
                    'season'=>!$track&&!$movie?$row['season']:null,'episodes'=>[],'time'=>0];
            }
            if($groups[$key]['season']!==null)$groups[$key]['episodes'][]=(int)$row['episode'];
            $groups[$key]['time']=max($groups[$key]['time'],(int)($row['resolved_at']??$row['failed_at']));
        }
        if($state!==null){
            $state[$idKey]=$cursor;
            $state[$doneKey]=$seen;
            $db->exec("DELETE FROM $table WHERE resolved_at<$cutoff");
        }
    }
    if($state!==null&&$titles){
        $conditions=[];
        foreach(['progress_incidents','track_incidents'] as $table){
            if(in_array($table,$tables,true))$conditions[]="NOT EXISTS(SELECT 1 FROM $table i WHERE i.user_id=incident_titles.user_id AND i.show_id=incident_titles.show_id)";
        }
        if($conditions)$db->exec('DELETE FROM incident_titles WHERE '.implode(' AND ',$conditions));
    }
    if($state!==null&&!$newOpen&&!$newDone)return '';
    foreach($groups as $group){
        $label=$group['label'];
        $episodes=$group['episodes'];
        if($episodes){
            sort($episodes);
            $label.=' · T'.$group['season'].' · E'.implode(', ',array_slice($episodes,0,10));
            if(count($episodes)>10)$label.=' y '.(count($episodes)-10).' más';
        }
        $lines[]=$label.' · '.(new DateTimeImmutable('@'.$group['time']))->setTimezone(new DateTimeZone('Europe/Madrid'))->format('d/m H:i');
    }
    $count=$state===null?$resolved:$newDone;
    if($count)$lines[]="$count ".($count===1?'cambio confirmado':'cambios confirmados');
    if($open)$lines[]="⏳ Progreso pendiente de confirmar: $open ".($open===1?'cambio':'cambios').'.';
    elseif($count)$lines[]='No quedan cambios de progreso pendientes de confirmar.';
    return implode("\n",$lines);
}
function serviceStatus(PDO $db,?array &$state=null):string {
    if(!$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_pending'")->fetchColumn())return '';
    $labels=['tmdb'=>'Consulta a TMDB completada',
        'avatar_upload'=>'Foto de perfil guardada','avatar'=>'Foto de perfil guardada',
        'watch_time'=>'Guardado de duraciones completado','profile'=>'Perfil guardado',
        'track'=>'Título guardado','show_delete'=>'Título eliminado','register'=>'Cuenta creada',
        'change_password'=>'Contraseña cambiada','password_reset_confirm'=>'Contraseña restablecida',
        'admin_manage'=>'Acción de administración completada','data'=>'Biblioteca guardada'];
    $cutoff=time()-86400;
    $cursor=(int)($state['recoveryId']??0);
    $pending=$db->query("SELECT reason,COUNT(*) FROM service_pending WHERE action<>'image' GROUP BY reason")->fetchAll(PDO::FETCH_KEY_PAIR);
    $lines=[];
    $q=$db->prepare('SELECT action,reason,COUNT(*) AS n,MAX(confirmed) AS latest,MAX(id) AS last_id
        FROM service_recovered WHERE id>? AND confirmed>=? AND action<>\'image\' GROUP BY action,reason ORDER BY latest DESC');
    $q->execute([$cursor,$cutoff]);
    foreach($q as $row){
        $cursor=max($cursor,(int)$row['last_id']);
        $hour=(new DateTimeImmutable('@'.$row['latest']))->setTimezone(new DateTimeZone('Europe/Madrid'))->format('d/m H:i');
        $label=$labels[$row['action']]??'Operación completada';
        $lines[]="✅ $label · $hour\nAntes: ".$row['reason']."\nOperaciones recuperadas: ".$row['n'];
        if($state!==null&&!empty($pending[$row['reason']]))$lines[]='⏳ Quedan sin confirmar del mismo tipo: '.$pending[$row['reason']];
    }
    if($state!==null){
        $state['recoveryId']=$cursor;
        $db->exec("DELETE FROM service_recovered WHERE confirmed<$cutoff");
        $db->exec("DELETE FROM service_pending WHERE last_failed<CAST(strftime('%s','now') AS INTEGER)-604800");
    }else{
        foreach($pending as $reason=>$n)$lines[]="⏳ Sin confirmar ($n): $reason";
    }
    return implode("\n",$lines);
}
function botInfo(PDO $db):array {
    $now=new DateTimeImmutable('now',new DateTimeZone('Europe/Madrid'));
    $start=$db->quote(gmdate('c',$now->setTime(0,0)->getTimestamp()));
    $accounts=$db->query('SELECT COUNT(*) FROM users')->fetchColumn();
    $new=$db->query("SELECT COUNT(*) FROM users WHERE created_at >= $start")->fetchColumn();
    $activity=$db->query("SELECT COUNT(*) FROM account_activity WHERE last_day=".$db->quote($now->format('Y-m-d')))->fetchColumn();
    $slot=intdiv(time(),900);
    $counts=$db->query("SELECT kind,SUM(n) FROM notification_counts WHERE slot > $slot-96 GROUP BY kind")->fetchAll(PDO::FETCH_KEY_PAIR);
    $today="Registradas hoy: $new\nActivas hoy: $activity";
    $users="Cuentas en total: $accounts";
    $pending=bugPage($db);
    $blocked=blockedAccounts($db);
    $security="Últimas 24 h (aprox.)\nAccesos fallidos: ".($counts['failed']??0)."\nAccesos denegados al panel: ".($counts['denied']??0)."\nRegistros limitados: ".($counts['limited']??0);
    $errors=recentErrors($db);
    $legacy=(int)($counts['error']??0);
    $total=array_sum(array_column($errors,'total'))+$legacy;
    $details=[$total?"Errores de servicio · últimas 24 h (aprox.): $total":'Sin errores de servicio en las últimas 24 h.'];
    foreach($errors as $row)$details[]='• '.errorLine($row);
    $progress=progressStatus($db);
    if($progress!=='')$details[]=$progress;
    $services=serviceStatus($db);
    if($services!=='')$details[]=$services;
    if($legacy)$details[]="Anteriores a la actualización, sin detalle: $legacy";
    $security.="\n\n".implode("\n\n",$details);
    return ['/estado'=>'Bot conectado. Base de datos accesible.','/usuarios'=>$users."\n".$today,'/hoy'=>$today,'/bugs'=>$pending,
        '/bloqueados'=>$blocked,'/errores'=>implode("\n\n",$details),'/seguridad'=>$security,'/resumen'=>"Maratón · ".$now->format('d/m/Y')."\n$today\n$users\n\n$pending\n\n$blocked\n\n$security"];
}
function botCommand(PDO $db,string $command,string $help):string {
    if(preg_match('/^\/(bugs|bloqueados) ([1-9]\d{0,5})$/D',$command,$m))
        return $m[1]==='bugs'?bugPage($db,(int)$m[2]):blockedAccounts($db,(int)$m[2]);
    if(preg_match('/^\/bug ([1-9]\d{0,9})$/D',$command,$m)){
        $q=$db->prepare('SELECT id,user_id,message FROM bug_reports WHERE id=? AND resolved=0');
        $q->execute([$m[1]]);
        return ($row=$q->fetch(PDO::FETCH_ASSOC))?bugText($row,1500):'No hay un aviso pendiente con ese número.';
    }
    return botInfo($db)[$command]??$help;
}
function botAlerts(PDO $db,array &$state):string {
    $slot=intdiv(time(),900);
    $messages=[];
    $version=(int)$db->query('SELECT auth_version FROM users WHERE id=1')->fetchColumn();
    if(isset($state['version'])&&$version!==$state['version'])$messages[]='Ha cambiado tu contraseña o se han revocado tus sesiones.';
    $state['version']=$version;
    $labels=['register'=>'Nuevas cuentas','delete_account'=>'Bajas voluntarias',
        'denied'=>'Accesos denegados al panel','login'=>'Inicios de sesión en tu cuenta',
        'failed'=>'Intentos fallidos de inicio de sesión','limited'=>'Intentos de registro limitados'];
    $removed=(int)$db->query("SELECT COUNT(*) FROM admin_events WHERE operation='remove'")->fetchColumn();
    if($removed>($state['removed']??$removed))$messages[]='Cuentas eliminadas desde administración: '.($removed-$state['removed']);
    $state['removed']=$removed;
    $lastBug=(int)($state['bugId']??0);
    $q=$db->prepare('SELECT id,user_id,message FROM bug_reports WHERE resolved=0 AND id>? ORDER BY id LIMIT 5');
    $q->execute([$lastBug]);
    foreach($q as $report){
        $messages[]="Aviso de error · ".bugText($report)."\n/bug ".$report['id'];
        $state['bugId']=(int)$report['id'];
    }
    $blocked=blockedAccounts($db);
    $fingerprint=hash('sha256',$blocked);
    if(($state['blocked']??'')!==$fingerprint&&(isset($state['blocked'])||preg_match('/[1-9]/',$blocked)))$messages[]=$blocked;
    $state['blocked']=$fingerprint;
    $db->exec("DELETE FROM notification_counts WHERE slot <= $slot-96");
    // Same incident across multiple quarter-hour buckets: alert only on first
    // occurrence or after a full hour without any repeat.
    $incidents=[];
    $progress=progressStatus($db,$state);
    if($progress!=='')$messages[]=$progress;
    $errors=recentErrors($db);
    foreach($errors as $row){
        $key=hash('sha256',$row['code'].':'.$row['reason']);
        $last=(int)($state['incidents'][$key]??0);
        $incidents[$key]=(int)$row['latest'];
        if($row['reason']==='No se pudo guardar el progreso de capítulos'&&$progress!=='')continue;
        if($row['latest']-$last>=3600)$messages[]="⚠️ ".errorLine($row);
    }
    $state['incidents']=$incidents;
    $services=serviceStatus($db,$state);
    if($services!=='')$messages[]=$services;
    if($db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_errors'")->fetchColumn())
        $db->exec("DELETE FROM service_errors WHERE slot <= $slot-96");
    foreach($db->query('SELECT slot,kind,n FROM notification_counts') as $row){
        $kind=$row['kind'];$n=(int)$row['n'];$bucket=$row['slot'];
        $previous=$state['seen'][$bucket][$kind]??0;
        if(!isset($labels[$kind])||$n<=$previous)continue;
        if(in_array($kind,['failed','limited','denied'],true)&&($previous||$n<(['failed'=>10,'limited'=>5][$kind]??1)))continue;
        $messages[]=$labels[$kind].': '.($n-$previous);
        $state['seen'][$bucket][$kind]=$n;
    }
    foreach(array_keys($state['seen']??[]) as $bucket)if($bucket<=$slot-96)unset($state['seen'][$bucket]);
    $now=new DateTimeImmutable('now',new DateTimeZone('Europe/Madrid'));
    if($now->format('H')>=22&&($state['daily']??'')!==$now->format('Y-m-d')){
        $messages[]=botInfo($db)['/resumen'];
        $state['daily']=$now->format('Y-m-d');
    }
    return implode("\n",$messages);
}
function runTelegram():void {
    $chat=(string)getenv('MARATON_TELEGRAM_CHAT_ID');
    if(!preg_match('/^[1-9][0-9]+$/D',$chat)||!preg_match('/^\d+:[\w-]+$/D',(string)getenv('MARATON_TELEGRAM_TOKEN')))exit(1);
    $dir=getenv('MARATON_DATA_DIR');
    $file=$dir.'/telegram-state.json';
    umask(0077);
    $lock=fopen($dir.'/telegram.lock','c');
    if(!$lock||!flock($lock,LOCK_EX|LOCK_NB))exit(1);
    $state=json_decode(@file_get_contents($file)?:'{}',true)?:[];
    $help="Maratón conectado.\n/resumen · /usuarios · /hoy\n/bugs · /bug ID · /bloqueados\n/estado · /seguridad · /errores";
    $last=0;
    while(true){
        try{
            if(!is_file($dir.'/maraton.sqlite')){sleep(10);continue;}
            $db=new PDO('sqlite:'.$dir.'/maraton.sqlite');
            $db->exec('PRAGMA busy_timeout=2000');
            if(!isAccountAdmin($db,1)){sleep(30);continue;}
            $db->exec('CREATE TABLE IF NOT EXISTS notification_counts(slot INTEGER,kind TEXT,n INTEGER,PRIMARY KEY(slot,kind))');
            $db->exec('CREATE TABLE IF NOT EXISTS bug_reports(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,message TEXT NOT NULL,created_at TEXT NOT NULL,resolved INTEGER NOT NULL DEFAULT 0)');
            $next=$state;
            $updates=telegram('getUpdates',['timeout'=>10,'offset'=>$state['offset']??0,'allowed_updates'=>['message']]);
            if(!isAccountAdmin($db,1))continue;
            $reply=empty($state['ready'])?$help:'';
            foreach($updates as $update){
                $next['offset']=$update['update_id']+1;
                $command=privateCommand($update['message']??[],$chat);
                if(str_starts_with($command,'/'))$reply=botCommand($db,$command,$help);
            }
            if(time()-$last>=60){
                $reply=trim($reply."\n".botAlerts($db,$next));
                $last=time();
            }
            if($reply!==''){
                foreach(mb_str_split($reply,3500) as $part)telegram('sendMessage',['chat_id'=>$chat,'text'=>$part,
                    'protect_content'=>true,'link_preview_options'=>['is_disabled'=>true],
                    'reply_markup'=>['keyboard'=>[['/resumen','/hoy','/usuarios'],['/bugs','/bloqueados'],['/estado','/seguridad','/errores']],'resize_keyboard'=>true]]);
            }
            $next['ready']=true;
            if($next!==$state){
                // Remember successful delivery even if persisting the cursor fails.
                $state=$next;
                if(!file_put_contents($file.'.tmp',json_encode($next,JSON_THROW_ON_ERROR))||!rename($file.'.tmp',$file))throw new RuntimeException();
            }
        }catch(Throwable $e){error_log('Maraton: bot no disponible, reintentando');sleep(30);}
    }
}
if(realpath($_SERVER['SCRIPT_FILENAME'])===__FILE__)runTelegram();
