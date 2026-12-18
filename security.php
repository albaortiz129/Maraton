<?php
declare(strict_types=1);

// A rollback can remove the title's first catalog entry. Retain only its label
// and type for the private admin alert, never the rest of the submitted payload.
function rememberIncidentTitle(PDO $db,int $uid,int $id,?array $show):void {
    $db->exec('CREATE TABLE IF NOT EXISTS incident_titles(
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,show_id INTEGER,
        title TEXT,kind TEXT,PRIMARY KEY(user_id,show_id))');
    $q=$db->prepare('SELECT payload FROM saved_shows WHERE user_id=? AND show_id=?');
    $q->execute([$uid,$id]);
    $stored=json_decode((string)$q->fetchColumn(),true);
    $title=$stored['title']??$show['title']??'';
    $title=is_string($title)?mb_substr(trim($title),0,120):'';
    $kind=($stored['contentType']??$show['contentType']??'tv')==='movie'?'movie':'tv';
    $db->prepare('INSERT OR REPLACE INTO incident_titles VALUES(?,?,?,?)')->execute([$uid,$id,$title,$kind]);
}
function trackIncident(PDO $db,int $uid,int $id,?array $show,bool $saved):void {
    $scope=$GLOBALS['retryScope']??null;
    if(!$scope||getenv('MARATON_ALERTS')!=='1'||$db->inTransaction())return;
    try{
        if($saved){
            if($db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='track_incidents'")->fetchColumn())
                $db->prepare('UPDATE track_incidents SET resolved_at=? WHERE scope=? AND user_id=? AND show_id=? AND resolved_at IS NULL')->execute([time(),$scope,$uid,$id]);
            return;
        }
        $db->exec('CREATE TABLE IF NOT EXISTS track_incidents(
            id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
            show_id INTEGER,scope TEXT,failed_at INTEGER,resolved_at INTEGER);
            CREATE UNIQUE INDEX IF NOT EXISTS pending_track ON track_incidents(scope) WHERE resolved_at IS NULL');
        rememberIncidentTitle($db,$uid,$id,$show);
        $db->prepare('INSERT INTO track_incidents(user_id,show_id,scope,failed_at) VALUES(?,?,?,?)
            ON CONFLICT(scope) WHERE resolved_at IS NULL DO UPDATE SET failed_at=excluded.failed_at')->execute([$uid,$id,$scope,time()]);
        $GLOBALS['titleFailureRecorded']=true;
    }catch(Throwable $e){error_log('Maraton: no se pudo registrar la incidencia de título');}
}
// A later write only closes a failed mark if it committed
// the same requested state for that account, title, season and episode.
function progressIncident(PDO $db,int $uid,int $show,array $episodes,bool $watched,bool $saved,?array $metadata=null):void {
    if(getenv('MARATON_ALERTS')!=='1'||$db->inTransaction())return;
    try{
        if($saved){
            if(!$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='progress_incidents'")->fetchColumn())return;
            $q=$db->prepare('SELECT id,season,episode FROM progress_incidents WHERE user_id=? AND show_id=? AND wanted=? AND resolved_at IS NULL');
            $q->execute([$uid,$show,(int)$watched]);
            $pending=$q->fetchAll(PDO::FETCH_ASSOC);
            if(!$pending)return;
            $keys=[];
            foreach($episodes as [$s,$e])$keys["$s-$e"]=true;
            $close=$db->prepare('UPDATE progress_incidents SET resolved_at=? WHERE id=? AND resolved_at IS NULL AND
                wanted=EXISTS(SELECT 1 FROM watched_episodes w WHERE w.user_id=progress_incidents.user_id AND w.show_id=progress_incidents.show_id
                AND w.season=progress_incidents.season AND w.episode=progress_incidents.episode)');
            $db->beginTransaction();
            foreach($pending as $item){
                if(isset($keys[$item['season'].'-'.$item['episode']]))$close->execute([time(),$item['id']]);
            }
        }else{
            $db->exec('CREATE TABLE IF NOT EXISTS progress_incidents(
                id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                show_id INTEGER,season INTEGER,episode INTEGER,wanted INTEGER,failed_at INTEGER,resolved_at INTEGER);
                CREATE UNIQUE INDEX IF NOT EXISTS pending_progress ON progress_incidents(user_id,show_id,season,episode,wanted) WHERE resolved_at IS NULL');
            rememberIncidentTitle($db,$uid,$show,$metadata);
            $add=$db->prepare('INSERT INTO progress_incidents(user_id,show_id,season,episode,wanted,failed_at)
                VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,show_id,season,episode,wanted) WHERE resolved_at IS NULL DO UPDATE SET failed_at=excluded.failed_at');
            $db->beginTransaction();
            foreach($episodes as [$s,$e])$add->execute([$uid,$show,$s,$e,(int)$watched,time()]);
        }
        $db->commit();
    }catch(Throwable $e){
        if($db->inTransaction())$db->rollBack();
        error_log('Maraton: no se pudo registrar la incidencia de progreso');
    }
}

// Match retries without saving names, credentials, URLs or submitted content.
function retryScope(string $action,int $uid,array $input):?string {
    $target=match($action){
        'tmdb','image'=>[$input['path']??null],
        'register'=>[strtolower(trim((string)($input['username']??'')))],
        'change_password','password_reset_confirm'=>['password'],
        'profile'=>array_intersect_key($input,array_flip(['name','email','bio','avatarColor'])),
        'track'=>array_intersect_key($input,array_flip(['showId','status','rating','isTracking','inWatchlist'])),
        'show_delete'=>[$input['showId']??null],
        'admin_manage'=>[$input['id']??null,$input['operation']??null],
        'avatar_upload','avatar'=>[$input['image']??null],
        'watch_time'=>$input['rows']??null,
        'data'=>[$input['state']??null,$input['catalog']??null],
        default=>null
    };
    if(!$target||($uid<=0&&$action!=='register'))return null;
    ksort($target);
    return hash('sha256',serialize([$action,$uid,$target]));
}
function confirmRetry(PDO $db,?string $scope):void {
    if(!$scope||getenv('MARATON_ALERTS')!=='1'||$db->inTransaction())return;
    try{
        if(!$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_pending'")->fetchColumn())return;
        $check=$db->prepare('SELECT 1 FROM service_pending WHERE scope=?');
        $check->execute([$scope]);
        if(!$check->fetchColumn())return;
        $check->closeCursor();
        // The trigger records the confirmation atomically, once per incident.
        $db->prepare('DELETE FROM service_pending WHERE scope=?')->execute([$scope]);
    }catch(Throwable $e){error_log('Maraton: no se pudo confirmar la recuperación');}
}
// Only fixed descriptions may reach Telegram. Never store request or exception text.
function recordServiceError(PDO $db,string $action,int $code,string $message,int $upstream=0):void {
    if($action==='track'&&!empty($GLOBALS['titleFailureRecorded']))return;
    // Cover lookups use the catalog endpoint as well as the image proxy.
    if($action==='tmdb'&&preg_match('~^/(movie|tv)/[0-9]+/images(?:\?|$)~',(string)($_GET['path']??'')))return;
    $reason=match($action){
        'tmdb'=>$code===503?'TMDB: falta configurar el catálogo':'TMDB: consulta del catálogo',
        'image'=>match($message){
            'Caché de imágenes llena'=>'Portadas: caché llena (512 MB)',
            'No se pudo guardar la imagen'=>'Portadas: error al guardar en disco',
            'Formato de imagen no válido'=>'Portadas: formato no válido',
            default=>'Portadas: descarga desde TMDB'
        },
        'avatar','avatar_upload'=>'Foto de perfil: revisar extensión GD y almacenamiento',
        'watch_time'=>'Tiempo visto: no se pudo guardar la duración',
        'episode','episodes_bulk'=>'No se pudo guardar el progreso de capítulos',
        'track'=>'No se pudo guardar el título',
        'show_delete'=>'No se pudo quitar el título',
        'register'=>'No se pudo crear la cuenta',
        'change_password','password_reset_confirm'=>'No se pudo cambiar la contraseña',
        'profile'=>'No se pudo guardar el perfil',
        'admin_manage'=>'No se pudo completar la gestión de cuenta',
        'data'=>'Error al leer o guardar la biblioteca',
        default=>'Error de la aplicación'
    };
    if(in_array($action,['tmdb','image'],true)&&$code===502&&$message!=='Formato de imagen no válido'){
        $reason.=' · '.match($upstream){
            0=>'sin respuesta del proveedor',
            200=>'respuesta no válida o demasiado grande',
            401,403=>'acceso rechazado por TMDB ('.$upstream.')',
            429=>'límite de solicitudes de TMDB',
            default=>'proveedor HTTP '.$upstream
        };
    }
    $db->exec('CREATE TABLE IF NOT EXISTS service_errors(slot INTEGER,code INTEGER,reason TEXT,n INTEGER,last_seen INTEGER,PRIMARY KEY(slot,code,reason))');
    $now=time();
    $db->prepare('INSERT INTO service_errors VALUES(?,?,?,1,?) ON CONFLICT(slot,code,reason)
        DO UPDATE SET n=n+1,last_seen=excluded.last_seen')->execute([intdiv($now,900),$code,$reason,$now]);
    $scope=$GLOBALS['retryScope']??null;
    if(!$scope)return;
    $db->exec("CREATE TABLE IF NOT EXISTS service_pending(scope TEXT PRIMARY KEY,action TEXT,reason TEXT,started INTEGER,last_failed INTEGER);
        CREATE TABLE IF NOT EXISTS service_recovered(id INTEGER PRIMARY KEY AUTOINCREMENT,action TEXT,reason TEXT,started INTEGER,confirmed INTEGER);
        CREATE TRIGGER IF NOT EXISTS service_confirm AFTER DELETE ON service_pending
        WHEN OLD.last_failed>=CAST(strftime('%s','now') AS INTEGER)-604800 BEGIN
        INSERT INTO service_recovered(action,reason,started,confirmed) VALUES(OLD.action,OLD.reason,OLD.started,CAST(strftime('%s','now') AS INTEGER)); END;");
    $db->prepare('INSERT INTO service_pending VALUES(?,?,?,?,?) ON CONFLICT(scope) DO UPDATE SET last_failed=excluded.last_failed,reason=excluded.reason')
       ->execute([$scope,$action,$reason,$now,$now]);
}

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
