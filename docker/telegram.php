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
function botInfo(PDO $db):array {
    $now=new DateTimeImmutable('now',new DateTimeZone('Europe/Madrid'));
    $start=$db->quote(gmdate('c',$now->setTime(0,0)->getTimestamp()));
    $accounts=$db->query('SELECT COUNT(*) FROM users')->fetchColumn();
    $new=$db->query("SELECT COUNT(*) FROM users WHERE created_at >= $start")->fetchColumn();
    $activity=$db->query("SELECT COUNT(*) FROM user_data WHERE updated_at >= $start")->fetchColumn();
    $bugs=$db->query("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='bug_reports'")->fetchColumn()
        ?$db->query('SELECT COUNT(*) FROM bug_reports WHERE resolved=0')->fetchColumn():0;
    $slot=intdiv(time(),900);
    $counts=$db->query("SELECT kind,SUM(n) FROM notification_counts WHERE slot > $slot-96 GROUP BY kind")->fetchAll(PDO::FETCH_KEY_PAIR);
    $today="Altas hoy: $new\nCuentas con cambios guardados hoy: $activity";
    $users="Cuentas registradas: $accounts";
    $pending="Errores pendientes: $bugs";
    $security="Últimas 24 h (aprox.)\nAccesos fallidos: ".($counts['failed']??0)."\nAccesos denegados al panel: ".($counts['denied']??0)."\nRegistros limitados: ".($counts['limited']??0);
    return ['/estado'=>'Bot conectado. Base de datos accesible.','/usuarios'=>$users,'/hoy'=>$today,'/bugs'=>$pending,
        '/seguridad'=>$security,'/resumen'=>"Maratón · ".$now->format('d/m/Y')."\n$users\n$today\n$pending\n$security"];
}
function botAlerts(PDO $db,array &$state):string {
    $slot=intdiv(time(),900);
    $messages=[];
    $version=(int)$db->query('SELECT auth_version FROM users WHERE id=1')->fetchColumn();
    if(isset($state['version'])&&$version!==$state['version'])$messages[]='Ha cambiado tu contraseña o se han revocado tus sesiones.';
    $state['version']=$version;
    $labels=['register'=>'Nuevas cuentas','delete_account'=>'Bajas voluntarias','report_bug'=>'Nuevos avisos de errores',
        'denied'=>'Accesos denegados al panel','login'=>'Inicios de sesión en tu cuenta','error'=>'Errores internos',
        'failed'=>'Intentos fallidos de inicio de sesión','limited'=>'Intentos de registro limitados'];
    $removed=(int)$db->query("SELECT COUNT(*) FROM admin_events WHERE operation='remove'")->fetchColumn();
    if($removed>($state['removed']??$removed))$messages[]='Cuentas eliminadas desde administración: '.($removed-$state['removed']);
    $state['removed']=$removed;
    $db->exec("DELETE FROM notification_counts WHERE slot <= $slot-96");
    foreach($db->query('SELECT slot,kind,n FROM notification_counts') as $row){
        $kind=$row['kind'];$n=(int)$row['n'];$bucket=$row['slot'];
        $previous=$state['seen'][$bucket][$kind]??0;
        if(!isset($labels[$kind])||$n<=$previous)continue;
        if(in_array($kind,['failed','limited','denied','error'],true)&&($previous||$n<(['failed'=>10,'limited'=>5][$kind]??1)))continue;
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
    $help="Maratón conectado.\n/estado · /usuarios · /hoy · /bugs · /seguridad · /resumen";
    $last=0;
    while(true){
        try{
            if(!is_file($dir.'/maraton.sqlite')){sleep(10);continue;}
            $db=new PDO('sqlite:'.$dir.'/maraton.sqlite');
            $db->exec('PRAGMA busy_timeout=2000');
            if(!isAccountAdmin($db,1)){sleep(30);continue;}
            $db->exec('CREATE TABLE IF NOT EXISTS notification_counts(slot INTEGER,kind TEXT,n INTEGER,PRIMARY KEY(slot,kind))');
            $next=$state;
            $updates=telegram('getUpdates',['timeout'=>10,'offset'=>$state['offset']??0,'allowed_updates'=>['message']]);
            if(!isAccountAdmin($db,1))continue;
            $reply=empty($state['ready'])?$help:'';
            foreach($updates as $update){
                $next['offset']=$update['update_id']+1;
                $command=privateCommand($update['message']??[],$chat);
                if(str_starts_with($command,'/'))$reply=botInfo($db)[$command]??$help;
            }
            if(time()-$last>=60){
                $reply=trim($reply."\n".botAlerts($db,$next));
                $last=time();
            }
            if($reply!=='')telegram('sendMessage',['chat_id'=>$chat,'text'=>$reply]);
            $next['ready']=true;
            if($next!==$state){
                if(!file_put_contents($file.'.tmp',json_encode($next,JSON_THROW_ON_ERROR))||!rename($file.'.tmp',$file))throw new RuntimeException();
                $state=$next;
            }
        }catch(Throwable $e){error_log('Maraton: bot no disponible, reintentando');sleep(30);}
    }
}
if(realpath($_SERVER['SCRIPT_FILENAME'])===__FILE__)runTelegram();
