<?php
declare(strict_types=1);
if(PHP_SAPI!=='cli')exit;
require_once __DIR__.'/../docker/telegram.php';

function monitorChange(array &$state,bool $ok,int $now):?string {
    if(!$ok){
        $state['since']??=$now;
        $state['failures']=($state['failures']??0)+1;
        if($state['failures']<3||!empty($state['down']))return null;
        $state['down']=true;
        return 'Maratón no responde desde fuera. Han fallado tres comprobaciones seguidas. Revisa el servidor, el dominio y la conexión.';
    }
    $elapsed=max(1,(int)ceil(($now-($state['since']??$now))/60));
    $notify=!empty($state['down']);
    $state=['failures'=>0];
    return $notify?"Maratón vuelve a responder. Incidencia de unos $elapsed min.":null;
}
function monitorOnce():void {
    $url=rtrim((string)getenv('MARATON_PUBLIC_URL'),'/');
    $chat=(string)getenv('MARATON_TELEGRAM_CHAT_ID');
    $directory=(string)getenv('MARATON_MONITOR_DIR');
    if(!preg_match('~^https://[a-z0-9.-]+$~iD',$url)||!preg_match('/^[1-9]\d+$/D',$chat)
        ||!getenv('MARATON_TELEGRAM_TOKEN')||!is_dir($directory))throw new RuntimeException('Falta configuración del monitor');
    umask(0077);
    $file=$directory.'/maraton-monitor.json';
    $lock=fopen($file.'.lock','c');
    if(!$lock||!flock($lock,LOCK_EX|LOCK_NB))return;
    $state=is_file($file)?json_decode(file_get_contents($file),true,512,JSON_THROW_ON_ERROR):[];
    $ctx=stream_context_create(['http'=>['timeout'=>10,'follow_location'=>0,'header'=>"Cache-Control: no-cache\r\n"]]);
    $body=@file_get_contents($url.'/api.php?action=health',false,$ctx,0,4096);
    $ok=preg_match('~^HTTP/\S+ 200\b~',$http_response_header[0]??'')&&(json_decode($body?:'{}',true)['ok']??false)===true;
    $alert=monitorChange($state,$ok,time());
    if($alert!==null)telegram('sendMessage',['chat_id'=>$chat,'text'=>$alert]);
    if(!file_put_contents($file.'.tmp',json_encode($state,JSON_THROW_ON_ERROR))||!rename($file.'.tmp',$file))throw new RuntimeException('No se pudo guardar el estado del monitor');
    echo $ok?"Maratón disponible\n":"Maratón sin respuesta\n";
}
if(realpath($_SERVER['SCRIPT_FILENAME'])===__FILE__)monitorOnce();
