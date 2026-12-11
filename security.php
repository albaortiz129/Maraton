<?php
declare(strict_types=1);

// Additive guards only: existing user data is never removed to enforce quotas.
function enforceWriteBudget(PDO $db, int $uid, array $input): void {
    $action=(string)($_GET['action']??'');
    if(!in_array($action,['track','episode','episodes_bulk'],true))return;
    $id=(int)($input['showId']??0);
    $q=$db->prepare('SELECT COUNT(*),COALESCE(SUM(length(CAST(payload AS BLOB))),0) FROM saved_shows WHERE user_id=?');
    $q->execute([$uid]);[$count,$bytes]=$q->fetch(PDO::FETCH_NUM);
    $q=$db->prepare('SELECT length(CAST(payload AS BLOB)) FROM saved_shows WHERE user_id=? AND show_id=?');
    $q->execute([$uid,$id]);$old=$q->fetchColumn();
    $show=$input['show']??null;
    if($show!==null){
        if(!is_array($show)||(int)($show['id']??0)!==$id)out(['error'=>'Título no válido'],422);
        $encoded=json_encode($show,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);$size=$encoded===false?PHP_INT_MAX:strlen($encoded);
        if($size>524288||($old===false&&(int)$count>=5000)||($size>(int)$old&&(int)$bytes-(int)$old+$size>33554432))out(['error'=>'Límite de almacenamiento de la cuenta alcanzado; tus datos se conservan'],413);
    }
    $q=$db->prepare('SELECT COUNT(*) FROM show_tracking WHERE user_id=?');$q->execute([$uid]);
    if((int)$q->fetchColumn()>=5000){
        $q=$db->prepare('SELECT 1 FROM show_tracking WHERE user_id=? AND show_id=?');$q->execute([$uid,$id]);
        if(!$q->fetchColumn())out(['error'=>'Límite de títulos alcanzado; tus datos se conservan'],413);
    }
    $q=$db->prepare('SELECT COUNT(*) FROM watched_episodes WHERE user_id=?');$q->execute([$uid]);
    if((int)$q->fetchColumn()>=500000&&($action==='episodes_bulk'||($action==='episode'&&!empty($input['watched']))))out(['error'=>'Límite de episodios alcanzado; tus datos se conservan'],413);
}

function registrationDelay(int $failures):int {
    return match(true){$failures>=10=>900,$failures>=7=>120,$failures>=5=>30,$failures>=3=>10,default=>0};
}

function safeClientIp(): string {
    $remote=(string)($_SERVER['REMOTE_ADDR']??'local');
    $trusted=array_filter(array_map('trim',explode(',',(string)getenv('MARATON_TRUSTED_PROXIES'))));
    if(getenv('MARATON_TRUST_PROXY')!=='1'||!in_array($remote,$trusted,true))return $remote;
    // The configured proxy must overwrite this header, not append untrusted input.
    $forwarded=trim((string)($_SERVER['HTTP_X_FORWARDED_FOR']??''));
    return filter_var($forwarded,FILTER_VALIDATE_IP)!==false?$forwarded:$remote;
}

function atomicActionLimit(PDO $db,string $key,int $limit,int $window):void {
    $now=time();
    $q=$db->prepare('DELETE FROM action_attempts WHERE window_started<?');$q->execute([$now-86400]);
    $q=$db->prepare('INSERT INTO action_attempts(client_key,attempts,window_started) VALUES(?,1,?) ON CONFLICT(client_key) DO UPDATE SET attempts=CASE WHEN window_started<=? THEN 1 ELSE attempts+1 END,window_started=CASE WHEN window_started<=? THEN excluded.window_started ELSE window_started END WHERE window_started<=? OR attempts<?');
    $q->execute([$key,$now,$now-$window,$now-$window,$now-$window,$limit]);
    if($q->rowCount()===0){
        $read=$db->prepare('SELECT window_started FROM action_attempts WHERE client_key=?');
        $read->execute([$key]);
        $seconds=max(1,(int)$read->fetchColumn()+$window-time());
        header('Retry-After: '.$seconds);
        $wait=$seconds>=60?intdiv($seconds,60).' min '.($seconds%60).' s':$seconds.' s';
        out(['error'=>'Demasiadas solicitudes. Vuelve a intentarlo en '.$wait.'.','retryAfter'=>$seconds],429);
    }
}
