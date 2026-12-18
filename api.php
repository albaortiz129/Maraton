<?php
declare(strict_types=1);
require_once __DIR__.'/security.php';
require_once __DIR__.'/avatar.php';
require_once __DIR__.'/tmdb.php';
require_once __DIR__.'/admin.php';
ini_set('display_errors','0');
ini_set('log_errors','1');
header_remove('X-Powered-By');
if(($_SERVER['HTTP_SEC_FETCH_SITE']??'')==='cross-site'){
  http_response_code(403);exit;
}
if(($_SERVER['REQUEST_METHOD']??'GET')==='POST'&&(int)($_SERVER['CONTENT_LENGTH']??0)>2097152){
  http_response_code(413);exit;
}
umask(0077);

$configuredDir=trim((string)getenv('MARATON_DATA_DIR'));
$dir=$configuredDir!==''?$configuredDir:__DIR__.DIRECTORY_SEPARATOR.'data';
if(!is_dir($dir))mkdir($dir,0775,true);
$resolvedDir=realpath($dir);
if($resolvedDir===false||!is_writable($resolvedDir))throw new RuntimeException('El directorio de datos no está disponible');
$dir=$resolvedDir;
$healthRequest=($_GET['action']??'')==='health';
if(!$healthRequest){
  $sessionDir=$dir.DIRECTORY_SEPARATOR.'sessions';
  if(!is_dir($sessionDir))mkdir($sessionDir,0700,true);
  if(!is_writable($sessionDir))throw new RuntimeException('El directorio de sesiones no está disponible');
  session_save_path($sessionDir);
  session_name('maraton_session');
  // Keep signed-in devices for 30 days of inactivity, including browser restarts.
  $sessionLifetime=30*24*60*60;
  ini_set('session.gc_maxlifetime',(string)$sessionLifetime);
  ini_set('session.use_strict_mode','1');
  ini_set('session.use_only_cookies','1');
  $https=(!empty($_SERVER['HTTPS'])&&$_SERVER['HTTPS']!=='off')||getenv('MARATON_HTTPS')==='1';
  session_set_cookie_params(['lifetime'=>$sessionLifetime,'httponly'=>true,'samesite'=>'Strict','secure'=>$https,'path'=>'/']);
  session_start();
  if(isset($_SESSION['last_activity'])&&time()-(int)$_SESSION['last_activity']>$sessionLifetime){
    $_SESSION=[];session_regenerate_id(true);
  }
  $_SESSION['last_activity']=time();
  if(!empty($_SESSION['user_id']))setcookie(session_name(),session_id(),['expires'=>time()+$sessionLifetime,'httponly'=>true,'samesite'=>'Strict','secure'=>$https,'path'=>'/']);
}
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header('Permissions-Policy: camera=(), microphone=(), geolocation=()');

$db=new PDO('sqlite:'.$dir.DIRECTORY_SEPARATOR.'maraton.sqlite');
$db->setAttribute(PDO::ATTR_ERRMODE,PDO::ERRMODE_EXCEPTION);
$db->exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON');
$db->exec('CREATE TABLE IF NOT EXISTS retired_account_ids(id INTEGER PRIMARY KEY)');
$db->exec('CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL, created_at TEXT NOT NULL)');
$db->exec('CREATE TABLE IF NOT EXISTS user_data(user_id INTEGER PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
$db->exec('CREATE TABLE IF NOT EXISTS login_attempts(client_key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, window_started INTEGER NOT NULL)');
$db->exec('CREATE TABLE IF NOT EXISTS account_activity(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, last_day TEXT NOT NULL)');
$db->exec('CREATE TABLE IF NOT EXISTS user_profiles(user_id INTEGER PRIMARY KEY, display_name TEXT NOT NULL, bio TEXT NOT NULL DEFAULT "", avatar_color TEXT NOT NULL DEFAULT "#ff2d74", updated_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
$db->exec('CREATE TABLE IF NOT EXISTS saved_shows(user_id INTEGER NOT NULL, show_id INTEGER NOT NULL, tmdb_id INTEGER, payload TEXT NOT NULL, PRIMARY KEY(user_id,show_id), FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
$db->exec('CREATE TABLE IF NOT EXISTS show_tracking(user_id INTEGER NOT NULL, show_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT "watching", is_tracking INTEGER NOT NULL DEFAULT 1, in_watchlist INTEGER NOT NULL DEFAULT 0, rating INTEGER, progress_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY(user_id,show_id), FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
$db->exec('CREATE TABLE IF NOT EXISTS watched_episodes(user_id INTEGER NOT NULL, show_id INTEGER NOT NULL, season INTEGER NOT NULL, episode INTEGER NOT NULL, watched_at TEXT NOT NULL, PRIMARY KEY(user_id,show_id,season,episode), FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
$db->exec('CREATE TABLE IF NOT EXISTS watch_history(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, show_id INTEGER NOT NULL, title TEXT NOT NULL, episode_label TEXT NOT NULL, watched_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
$db->exec('CREATE TABLE IF NOT EXISTS user_settings(user_id INTEGER PRIMARY KEY, tmdb_secret TEXT NOT NULL DEFAULT "", updated_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
$userColumns=array_column($db->query('PRAGMA table_info(users)')->fetchAll(PDO::FETCH_ASSOC),'name');
$profileColumns=array_column($db->query('PRAGMA table_info(user_profiles)')->fetchAll(PDO::FETCH_ASSOC),'name');
if(!in_array('theme',$profileColumns,true))$db->exec('ALTER TABLE user_profiles ADD COLUMN theme TEXT NOT NULL DEFAULT "light"');
if(!in_array('email',$userColumns,true))$db->exec('ALTER TABLE users ADD COLUMN email TEXT');
if(!in_array('suspended',$userColumns,true))$db->exec('ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0');
$db->exec('CREATE TABLE IF NOT EXISTS admin_events(id INTEGER PRIMARY KEY, actor INTEGER NOT NULL, target INTEGER NOT NULL, operation TEXT NOT NULL, created_at TEXT NOT NULL)');
$db->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS watch_totals(
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 minutes INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS watch_minutes(
 user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
 show_id INTEGER, season INTEGER, episode INTEGER, minutes INTEGER NOT NULL,
 PRIMARY KEY(user_id,show_id,season,episode)
);
CREATE TABLE IF NOT EXISTS watch_time_verified(
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS movie_time_checked(
 user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
 show_id INTEGER, tmdb_id INTEGER NOT NULL, PRIMARY KEY(user_id,show_id)
);
CREATE TRIGGER IF NOT EXISTS time_correct AFTER UPDATE OF minutes ON watch_minutes
 WHEN NEW.minutes<>OLD.minutes BEGIN
 UPDATE watch_totals SET minutes=minutes+NEW.minutes-OLD.minutes
 WHERE user_id=NEW.user_id AND EXISTS(SELECT 1 FROM watched_episodes
  WHERE user_id=NEW.user_id AND show_id=NEW.show_id AND season=NEW.season AND episode=NEW.episode);
END;
CREATE TRIGGER IF NOT EXISTS time_mark AFTER INSERT ON watched_episodes BEGIN
 UPDATE watch_totals SET minutes=minutes+COALESCE((SELECT minutes FROM watch_minutes
  WHERE user_id=NEW.user_id AND show_id=NEW.show_id AND season=NEW.season AND episode=NEW.episode),0),
 pending=pending+NOT EXISTS(SELECT 1 FROM watch_minutes WHERE user_id=NEW.user_id AND show_id=NEW.show_id AND season=NEW.season AND episode=NEW.episode)
 WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER IF NOT EXISTS time_unmark AFTER DELETE ON watched_episodes BEGIN
 UPDATE watch_totals SET minutes=minutes-COALESCE((SELECT minutes FROM watch_minutes
  WHERE user_id=OLD.user_id AND show_id=OLD.show_id AND season=OLD.season AND episode=OLD.episode),0),
 pending=pending-(NOT EXISTS(SELECT 1 FROM watch_minutes WHERE user_id=OLD.user_id AND show_id=OLD.show_id AND season=OLD.season AND episode=OLD.episode))
 WHERE user_id=OLD.user_id;
END;
CREATE TRIGGER IF NOT EXISTS time_resolved AFTER INSERT ON watch_minutes BEGIN
 UPDATE watch_totals SET minutes=minutes+NEW.minutes,pending=pending-1
 WHERE user_id=NEW.user_id AND EXISTS(SELECT 1 FROM watched_episodes
  WHERE user_id=NEW.user_id AND show_id=NEW.show_id AND season=NEW.season AND episode=NEW.episode);
END;
SQL);
function prepareWatchTime(PDO $db,int $uid):void {
  $check=$db->prepare('SELECT 1 FROM watch_time_verified WHERE user_id=?');
  $check->execute([$uid]);
  if($check->fetchColumn())return;
  $db->beginTransaction();
  try{
    // Reconcile legacy subtotals once, retaining every watch mark and valid runtime.
    $db->prepare('DELETE FROM watch_minutes WHERE user_id=? AND minutes<=0')->execute([$uid]);
    $db->prepare('INSERT OR REPLACE INTO watch_totals(user_id,minutes,pending)
      SELECT ?,COALESCE(SUM(m.minutes),0),COUNT(*)-COUNT(m.minutes)
      FROM watched_episodes w LEFT JOIN watch_minutes m USING(user_id,show_id,season,episode)
      WHERE w.user_id=?')->execute([$uid,$uid]);
    $db->prepare('INSERT OR IGNORE INTO watch_time_verified VALUES(?)')->execute([$uid]);
    $db->commit();
  }catch(Throwable $e){$db->rollBack();throw $e;}
}
function watchSummary(PDO $db,int $uid,bool $includeMissing=true):array {
  prepareWatchTime($db,$uid);
  $read=$db->prepare('SELECT minutes,pending FROM watch_totals WHERE user_id=?');
  $read->execute([$uid]);$row=$read->fetch(PDO::FETCH_ASSOC);
  $row['missing']=[];
  if($includeMissing&&$row['pending']>0){
    $q=$db->prepare('SELECT w.show_id,w.season,w.episode FROM watched_episodes w LEFT JOIN watch_minutes m USING(user_id,show_id,season,episode) WHERE w.user_id=? AND m.minutes IS NULL ORDER BY w.show_id,w.season,w.episode');
    $q->execute([$uid]);
    while($item=$q->fetch(PDO::FETCH_NUM))$row['missing'][]=$item;
  }
  // Keep the previous total available until each legacy film has been checked.
  $movies=$db->prepare("SELECT w.show_id,w.season,w.episode FROM watched_episodes w
    JOIN saved_shows s USING(user_id,show_id)
    JOIN watch_minutes m USING(user_id,show_id,season,episode)
    LEFT JOIN movie_time_checked c ON c.user_id=w.user_id AND c.show_id=w.show_id AND c.tmdb_id=s.tmdb_id
    WHERE w.user_id=? AND w.season=1 AND w.episode=1 AND s.tmdb_id>0
      AND c.show_id IS NULL AND json_extract(s.payload,'$.contentType')='movie'");
  $movies->execute([$uid]);
  $review=$movies->fetchAll(PDO::FETCH_NUM);
  if($review){
    $row['pending']+=count($review);
    if($includeMissing)$row['missing']=array_merge($review,$row['missing']);
  }
  return $row;
}
if(!in_array('auth_version',$userColumns,true))$db->exec('ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1');
$trackingColumns=array_column($db->query('PRAGMA table_info(show_tracking)')->fetchAll(PDO::FETCH_ASSOC),'name');
if(!in_array('is_tracking',$trackingColumns,true))$db->exec('ALTER TABLE show_tracking ADD COLUMN is_tracking INTEGER NOT NULL DEFAULT 1');
$db->exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users(email COLLATE NOCASE) WHERE email IS NOT NULL AND email <> ""');
$db->exec('CREATE TABLE IF NOT EXISTS action_attempts(client_key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, window_started INTEGER NOT NULL)');
$db->exec('CREATE TABLE IF NOT EXISTS password_reset_tokens(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, used_at INTEGER, created_at INTEGER NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');

function out(array $value,int $code=200,int $upstream=0):never {
  $action=$_GET['action']??'data';
  $uid=(int)($_SESSION['user_id']??0);
  if($uid>0&&$code<300&&($action==='data'||$action==='activity'||($_SERVER['REQUEST_METHOD']==='POST'&&$action!=='watch_time'))){
    try{
      $day=(new DateTimeImmutable('now',new DateTimeZone('Europe/Madrid')))->format('Y-m-d');
      if(($_SESSION['active_day']??'')!==$uid.':'.$day){
        $GLOBALS['db']->prepare('INSERT INTO account_activity VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET last_day=excluded.last_day WHERE last_day<excluded.last_day')->execute([$uid,$day]);
        if(session_status()===PHP_SESSION_ACTIVE)$_SESSION['active_day']=$uid.':'.$day;
      }
    }catch(Throwable $e){error_log('Maraton: actividad no registrada');}
  }
  if(getenv('MARATON_ALERTS')==='1'){
    try {
      global $db;
      $action=$_GET['action']??'data';
      if($code>=200&&$code<300&&$_SERVER['REQUEST_METHOD']==='POST'&&isset($db)){
        confirmRetry($db,$GLOBALS['retryScope']??null);
      }
      $event=match(true){
        $code>=500=>'error',
        $code===403&&in_array($action,['admin_accounts','admin_manage','admin_bugs','resolve_bug','unlock_registration'],true)=>'denied',
        $code===401&&$action==='login'=>'failed',
        $code===429&&$action==='register'=>'limited',
        $code>=300=>null,
        $action==='login'&&($_SESSION['user_id']??0)===1=>'login',
        in_array($action,['register','delete_account','report_bug'],true)=>$action,
        default=>null
      };
      if($event==='error'&&isset($db)&&!$db->inTransaction()){
        recordServiceError($db,is_string($action)?$action:'',$code,(string)($value['error']??''),$upstream);
      }elseif($event&&isset($db)&&!$db->inTransaction()){
        $db->exec('CREATE TABLE IF NOT EXISTS notification_counts(slot INTEGER,kind TEXT,n INTEGER,PRIMARY KEY(slot,kind))');
        $db->prepare('INSERT INTO notification_counts VALUES(?,?,1) ON CONFLICT(slot,kind) DO UPDATE SET n=n+1')->execute([intdiv(time(),900),$event]);
      }
    }catch(Throwable $e){error_log('Maraton: aviso no registrado');}
  }
  http_response_code($code);echo json_encode($value,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);exit;
}
function body():array { if((int)($_SERVER['CONTENT_LENGTH']??0)>2097152)out(['error'=>'La solicitud es demasiado grande'],413);$raw=file_get_contents('php://input',false,null,0,2097153)?:'{}';if(strlen($raw)>2097152)out(['error'=>'La solicitud es demasiado grande'],413);$value=json_decode($raw,true);if(!is_array($value))out(['error'=>'JSON no válido'],400);if(!empty($_SESSION['user_id']))enforceWriteBudget($GLOBALS['db'],userId(),$value);if(getenv('MARATON_ALERTS')==='1'){
    $action=$_GET['action']??'data';
    $GLOBALS['retryScope']=retryScope($action,$action==='register'?0:(int)($_SESSION['user_id']??0),$value);
  }
  return $value;
}
function clientIp():string { return safeClientIp(); }
function userId():int { global $db;if(empty($_SESSION['user_id']))out(['error'=>'Debes iniciar sesión'],401);$uid=(int)$_SESSION['user_id'];$query=$db->prepare('SELECT auth_version FROM users WHERE id=? AND suspended=0');$query->execute([$uid]);$version=$query->fetchColumn();if($version===false)out(['error'=>'Debes iniciar sesión'],401);if((int)($_SESSION['auth_version']??0)!==(int)$version){$_SESSION=[];session_destroy();out(['error'=>'Tu sesión ha caducado'],401);}return $uid; }
function cleanUser(array $user):array { global $db;return ['id'=>(int)$user['id'],'name'=>$user['name'],'username'=>$user['username'],'email'=>(string)($user['email']??''),'isAdmin'=>isAccountAdmin($db,(int)$user['id'])]; }
function csrfToken():string { if(empty($_SESSION['csrf']))$_SESSION['csrf']=bin2hex(random_bytes(32));return $_SESSION['csrf']; }
function requireCsrf():void { $given=(string)($_SERVER['HTTP_X_CSRF_TOKEN']??'');if($given===''||!hash_equals(csrfToken(),$given))out(['error'=>'Solicitud no autorizada'],403); }
function consumeActionLimit(PDO $db,string $key,int $limit,int $window):void { atomicActionLimit($db,$key,$limit,$window); }
function smtpConfigured():bool { foreach(['MARATON_SMTP_HOST','MARATON_SMTP_USER','MARATON_SMTP_PASSWORD','MARATON_SMTP_FROM','MARATON_PUBLIC_URL'] as $name)if(trim((string)getenv($name))==='')return false;return true; }
function smtpRead($socket,array $expected):string { $response='';while(($line=fgets($socket,515))!==false){$response.=$line;if(strlen($line)>=4&&$line[3]===' ')break;}if($response===''||!in_array((int)substr($response,0,3),$expected,true))throw new RuntimeException('SMTP response error');return $response; }
function smtpCommand($socket,string $command,array $expected):void { if(fwrite($socket,$command."\r\n")===false)throw new RuntimeException('SMTP write error');smtpRead($socket,$expected); }
function sendResetMail(string $recipient,string $token):bool { if(!smtpConfigured())return false;$host=trim((string)getenv('MARATON_SMTP_HOST'));$port=(int)(getenv('MARATON_SMTP_PORT')?:465);$user=trim((string)getenv('MARATON_SMTP_USER'));$password=(string)getenv('MARATON_SMTP_PASSWORD');$from=trim((string)getenv('MARATON_SMTP_FROM'));$publicUrl=rtrim(trim((string)getenv('MARATON_PUBLIC_URL')),'/');if(!preg_match('/^[a-zA-Z0-9.-]+$/',$host)||$port<1||$port>65535||!filter_var($from,FILTER_VALIDATE_EMAIL)||!filter_var($recipient,FILTER_VALIDATE_EMAIL)||!preg_match('~^https://[a-zA-Z0-9.-]+$~',$publicUrl))return false;$context=stream_context_create(['ssl'=>['verify_peer'=>true,'verify_peer_name'=>true,'allow_self_signed'=>false,'peer_name'=>$host,'SNI_enabled'=>true]]);$errorNumber=0;$errorMessage='';$socket=@stream_socket_client('ssl://'.$host.':'.$port,$errorNumber,$errorMessage,12,STREAM_CLIENT_CONNECT,$context);if($socket===false)return false;stream_set_timeout($socket,12);try{smtpRead($socket,[220]);smtpCommand($socket,'EHLO '.parse_url($publicUrl,PHP_URL_HOST),[250]);smtpCommand($socket,'AUTH LOGIN',[334]);smtpCommand($socket,base64_encode($user),[334]);smtpCommand($socket,base64_encode($password),[235]);smtpCommand($socket,'MAIL FROM:<'.$from.'>',[250]);smtpCommand($socket,'RCPT TO:<'.$recipient.'>',[250,251]);smtpCommand($socket,'DATA',[354]);$link=$publicUrl.'/?reset='.rawurlencode($token);$body="Hemos recibido una solicitud para cambiar tu contraseña.\r\n\r\nAbre este enlace durante los próximos 30 minutos:\r\n$link\r\n\r\nEl enlace solo se puede utilizar una vez. Si no has solicitado el cambio, ignora este mensaje.";$headers=['From: Maratón <'.$from.'>','To: <'.$recipient.'>','Subject: Restablece tu contraseña de Maratón','Date: '.date(DATE_RFC2822),'Message-ID: <'.bin2hex(random_bytes(16)).'@'.parse_url($publicUrl,PHP_URL_HOST).'>','MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: 8bit'];$message=implode("\r\n",$headers)."\r\n\r\n".$body;$message=preg_replace('/(?m)^\./','..',$message);if(fwrite($socket,$message."\r\n.\r\n")===false)throw new RuntimeException('SMTP body error');smtpRead($socket,[250]);smtpCommand($socket,'QUIT',[221]);fclose($socket);return true;}catch(Throwable $error){fclose($socket);error_log('Password reset email failed: '.$error->getMessage());return false;} }
function serveTmdbImage(string $path):never {
  global $dir;
  userId();
  // Image downloads must not serialize all other requests in this session.
  consumeActionLimit($GLOBALS['db'],'image-user:'.userId(),240,60);
  session_write_close();
  if(!preg_match('~^/t/p/(w500|original)/([a-zA-Z0-9._-]+)$~',$path,$parts))out(['error'=>'Imagen no válida'],422);
  $cacheDir=$dir.DIRECTORY_SEPARATOR.'posters';
  if(!is_dir($cacheDir))mkdir($cacheDir,0700,true);
  $cacheFile=$cacheDir.DIRECTORY_SEPARATOR.hash('sha256',$path).'.image';
  if(!is_file($cacheFile)||filesize($cacheFile)===0){
    $scope=retryScope('image',(int)$_SESSION['user_id'],['path'=>$path]);
    $GLOBALS['retryScope']=$scope;
    $used=0;foreach(glob($cacheDir.DIRECTORY_SEPARATOR.'*.image')?:[] as $cached)$used+=(int)filesize($cached);
    if($used>=536870912)out(['error'=>'Caché de imágenes llena'],507);
    $context=stream_context_create(['http'=>['timeout'=>10,'follow_location'=>0,'header'=>"User-Agent: MaratonLocal/1.0\r\nAccept: image/avif,image/webp,image/png,image/jpeg\r\n"]]);
    $bytes=@file_get_contents('https://image.tmdb.org'.$path,false,$context,0,10485761);
    if($bytes===false||strlen($bytes)>10485760){
      preg_match('~^HTTP/\S+ (\d{3})~',$http_response_header[0]??'',$status);
      $upstream=(int)($status[1]??0);
      out(['error'=>'No se pudo cargar la imagen'],$upstream===404?404:502,$upstream);
    }
    $info=@getimagesizefromstring($bytes);$mime=(string)($info['mime']??'');
    if(!in_array($mime,['image/jpeg','image/png','image/webp','image/avif'],true))out(['error'=>'Formato de imagen no válido'],502);
    $temporary=$cacheFile.'.'.bin2hex(random_bytes(4)).'.tmp';
    if(file_put_contents($temporary,$bytes,LOCK_EX)===false)out(['error'=>'No se pudo guardar la imagen'],500);
    if(!@rename($temporary,$cacheFile)){@unlink($temporary);if(!is_file($cacheFile))out(['error'=>'No se pudo guardar la imagen'],500);}
    if(is_file($cacheFile)&&filesize($cacheFile)>0)confirmRetry($GLOBALS['db'],$scope);
  }
  $info=@getimagesize($cacheFile);$mime=(string)($info['mime']??'application/octet-stream');
  header('Content-Type: '.$mime);
  header('Cache-Control: private, max-age=2592000, immutable');
  header('Content-Length: '.filesize($cacheFile));
  readfile($cacheFile);
  exit;
}
function secretKey():string { global $dir;$environment=trim((string)getenv('MARATON_SECRET_KEY'));if($environment!==''){$key=base64_decode($environment,true);if($key===false||strlen($key)!==32)throw new RuntimeException('MARATON_SECRET_KEY debe ser una clave de 32 bytes en base64');return $key;}$file=$dir.DIRECTORY_SEPARATOR.'.secret-key';$handle=fopen($file,'c+b');
  if(!$handle||!flock($handle,LOCK_EX))throw new RuntimeException('Clave local no disponible');
  try{
    $stored=stream_get_contents($handle);
    if($stored===''){
      $stored=base64_encode(random_bytes(32));
      if(fwrite($handle,$stored)!==strlen($stored)||!fflush($handle))throw new RuntimeException('No se pudo guardar la clave');
    }
    $key=base64_decode((string)$stored,true);
  }finally{fclose($handle);}
  if($key===false||strlen($key)!==32)throw new RuntimeException('Clave local no válida');return $key; }
function encryptToken(string $token):string { if($token==='')return '';$iv=random_bytes(12);$tag='';$cipher=openssl_encrypt($token,'aes-256-gcm',secretKey(),OPENSSL_RAW_DATA,$iv,$tag);if($cipher===false)throw new RuntimeException('No se pudo cifrar el token');return base64_encode($iv.$tag.$cipher); }
function decryptToken(string $value):string { if($value==='')return '';$raw=base64_decode($value,true);if($raw===false||strlen($raw)<29)return '';$plain=openssl_decrypt(substr($raw,28),'aes-256-gcm',secretKey(),OPENSSL_RAW_DATA,substr($raw,0,12),substr($raw,12,16));return $plain===false?'':$plain; }
function validateState(array $state):bool { if(!isset($state['watching'],$state['watchlist'])||!is_array($state['watching'])||!is_array($state['watchlist']))return false;if(count($state['watching'])>5000||count($state['watchlist'])>5000)return false;foreach($state['watching'] as $id=>$count){if(!ctype_digit((string)$id)||(!is_numeric($count)&&!is_array($count)))return false;}foreach($state['watchlist'] as $id){if(!is_int($id)&&!ctype_digit((string)$id))return false;}return true; }
function checkLoginLimit(PDO $db,string $key):void { $now=time();$query=$db->prepare('SELECT attempts,window_started FROM login_attempts WHERE client_key=?');$query->execute([$key]);$row=$query->fetch(PDO::FETCH_ASSOC);if($row&&$now-(int)$row['window_started']<900&&(int)$row['attempts']>=5)out(['error'=>'Demasiados intentos. Espera 15 minutos'],429);if($row&&$now-(int)$row['window_started']>=900){$query=$db->prepare('DELETE FROM login_attempts WHERE client_key=?');$query->execute([$key]);} }
function recordLoginFailure(PDO $db,string $key):void { $now=time();$query=$db->prepare('INSERT INTO login_attempts(client_key,attempts,window_started) VALUES(?,1,?) ON CONFLICT(client_key) DO UPDATE SET attempts=CASE WHEN ?-window_started>=900 THEN 1 ELSE attempts+1 END,window_started=CASE WHEN ?-window_started>=900 THEN ? ELSE window_started END');$query->execute([$key,$now,$now,$now,$now]); }
function saveNormalized(PDO $db,int $uid,array $input):string {
  $state=$input['state'];$catalog=array_values($input['catalog']??[]);$now=gmdate('c');$profile=is_array($state['profile']??null)?$state['profile']:[];$name=trim((string)($state['name']??''));if($name===''){$q=$db->prepare('SELECT name FROM users WHERE id=?');$q->execute([$uid]);$name=(string)$q->fetchColumn();}$bio=mb_substr((string)($profile['bio']??''),0,240);$color=preg_match('/^#[0-9a-f]{6}$/i',(string)($profile['avatarColor']??''))?(string)$profile['avatarColor']:'#ff2d74';
  $db->beginTransaction();try{
    $q=$db->prepare('UPDATE users SET name=? WHERE id=?');$q->execute([$name,$uid]);$q=$db->prepare('INSERT INTO user_profiles(user_id,display_name,bio,avatar_color,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,bio=excluded.bio,avatar_color=excluded.avatar_color,updated_at=excluded.updated_at');$q->execute([$uid,$name,$bio,$color,$now]);
    foreach(['saved_shows','show_tracking','watched_episodes','watch_history'] as $table){$q=$db->prepare("DELETE FROM $table WHERE user_id=?");$q->execute([$uid]);}
    $showInsert=$db->prepare('INSERT INTO saved_shows(user_id,show_id,tmdb_id,payload) VALUES(?,?,?,?)');foreach($catalog as $show){if(!is_array($show)||!isset($show['id']))continue;$encoded=json_encode($show,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);if($encoded!==false)$showInsert->execute([$uid,(int)$show['id'],isset($show['tmdbId'])?(int)$show['tmdbId']:null,$encoded]);}
    $ids=[];foreach(array_keys($state['watching']??[]) as $id)$ids[(int)$id]=true;foreach($state['watchlist']??[] as $id)$ids[(int)$id]=true;foreach(array_keys($state['showStatus']??[]) as $id)$ids[(int)$id]=true;foreach(array_keys($state['ratings']??[]) as $id)$ids[(int)$id]=true;
    $track=$db->prepare('INSERT INTO show_tracking(user_id,show_id,status,is_tracking,in_watchlist,rating,progress_count,updated_at) VALUES(?,?,?,?,?,?,?,?)');foreach(array_keys($ids) as $id){$status=(string)($state['showStatus'][$id]??'watching');if(!in_array($status,['watching','completed','paused','dropped'],true))$status='watching';$rating=isset($state['ratings'][$id])?(int)$state['ratings'][$id]:null;if($rating!==null&&($rating<1||$rating>10))$rating=null;$isTracking=array_key_exists($id,$state['watching'])?1:0;$progress=is_array($state['watching'][$id]??null)?count($state['watching'][$id]):(int)($state['watching'][$id]??0);$track->execute([$uid,$id,$status,$isTracking,in_array($id,$state['watchlist']??[],true)?1:0,$rating,max(0,$progress),$now]);}
    $episodeInsert=$db->prepare('INSERT INTO watched_episodes(user_id,show_id,season,episode,watched_at) VALUES(?,?,?,?,?)');foreach($state['watchedEpisodes']??[] as $id=>$keys){if(!is_array($keys))continue;foreach($keys as $key){if(preg_match('/^(\d+)-(\d+)$/',(string)$key,$m))$episodeInsert->execute([$uid,(int)$id,(int)$m[1],(int)$m[2],$now]);}}
    $historyInsert=$db->prepare('INSERT INTO watch_history(user_id,show_id,title,episode_label,watched_at) VALUES(?,?,?,?,?)');foreach(array_slice(is_array($state['history']??null)?$state['history']:[],0,200) as $item){if(is_array($item))$historyInsert->execute([$uid,(int)($item['showId']??0),mb_substr((string)($item['title']??''),0,200),mb_substr((string)($item['episode']??''),0,80),(string)($item['at']??$now)]);}
    // Preserve stored legacy credentials when saving library data.
    if(!empty($input['tmdbToken'])&&$input['tmdbToken']!=='server'){$q=$db->prepare('INSERT INTO user_settings(user_id,tmdb_secret,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET tmdb_secret=excluded.tmdb_secret,updated_at=excluded.updated_at');$q->execute([$uid,encryptToken((string)$input['tmdbToken']),$now]);}
    $db->commit();return $now;
  }catch(Throwable $error){if($db->inTransaction())$db->rollBack();throw $error;}
}
function loadNormalized(PDO $db,int $uid):?array {
  $q=$db->prepare('SELECT * FROM user_profiles WHERE user_id=?');$q->execute([$uid]);$profile=$q->fetch(PDO::FETCH_ASSOC);if(!$profile)return null;$state=['watching'=>[],'watchlist'=>[],'watched'=>[],'watchedEpisodes'=>[],'showStatus'=>[],'ratings'=>[],'history'=>[],'profile'=>['bio'=>$profile['bio'],'avatarColor'=>$profile['avatar_color'],'theme'=>$profile['theme']??'light','avatarVersion'=>avatarVersion($db,$uid)],'name'=>$profile['display_name']];
  $q=$db->prepare('SELECT * FROM show_tracking WHERE user_id=?');$q->execute([$uid]);foreach($q->fetchAll(PDO::FETCH_ASSOC) as $row){$id=(string)$row['show_id'];if((int)$row['is_tracking']){$state['watching'][$id]=(int)$row['progress_count'];$state['showStatus'][$id]=$row['status'];}if((int)$row['in_watchlist'])$state['watchlist'][]=(int)$row['show_id'];if($row['rating']!==null)$state['ratings'][$id]=(int)$row['rating'];}
  $q=$db->prepare('SELECT show_id,season,episode FROM watched_episodes WHERE user_id=? ORDER BY season,episode');$q->execute([$uid]);foreach($q->fetchAll(PDO::FETCH_ASSOC) as $row)$state['watchedEpisodes'][(string)$row['show_id']][]=$row['season'].'-'.$row['episode'];
  $q=$db->prepare('SELECT show_id,title,episode_label,watched_at FROM watch_history WHERE user_id=? ORDER BY id DESC LIMIT 200');$q->execute([$uid]);foreach($q->fetchAll(PDO::FETCH_ASSOC) as $row)$state['history'][]=['showId'=>(int)$row['show_id'],'title'=>$row['title'],'episode'=>$row['episode_label'],'at'=>$row['watched_at']];
  $catalog=[];$q=$db->prepare('SELECT payload FROM saved_shows WHERE user_id=?');$q->execute([$uid]);foreach($q->fetchAll(PDO::FETCH_COLUMN) as $payload){$show=json_decode($payload,true);if(is_array($show))$catalog[]=$show;}$q=$db->prepare('SELECT tmdb_secret,updated_at FROM user_settings WHERE user_id=?');$q->execute([$uid]);$settings=$q->fetch(PDO::FETCH_ASSOC)?:['tmdb_secret'=>'','updated_at'=>$profile['updated_at']];return ['exists'=>true,'watchTime'=>watchSummary($db,$uid),'state'=>$state,'catalog'=>$catalog,'tmdbAvailable'=>trim((string)getenv('MARATON_TMDB_TOKEN'))!==''||$settings['tmdb_secret']!=='','savedAt'=>$settings['updated_at']];
}

$action=$_GET['action']??'data';
if(!is_string($action))out(['error'=>'Ruta no válida'],400);
if(!in_array($_SERVER['REQUEST_METHOD'],['GET','POST'],true))out(['error'=>'Método no permitido'],405);
if($_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();
  consumeActionLimit($db,'write-ip:'.hash('sha256',clientIp()),180,60);
  if(!empty($_SESSION['user_id']))consumeActionLimit($db,'write-user:'.userId(),120,60);
  if($action==='login'){
    consumeActionLimit($db,'login-ip:'.hash('sha256',clientIp()),30,900);
    consumeActionLimit($db,'login-global',300,900);
  }
}
avatarRoute($db,$action);
if($action==='watch_time'){
  $uid=userId();
  if($_SERVER['REQUEST_METHOD']==='POST'){
    prepareWatchTime($db,$uid);
    $rows=body()['rows']??null;
    if(!is_array($rows)||count($rows)>1000)out(['error'=>'Duraciones no válidas'],422);
    $insert=$db->prepare('INSERT OR IGNORE INTO watch_minutes(user_id,show_id,season,episode,minutes)
      SELECT user_id,show_id,season,episode,? FROM watched_episodes WHERE user_id=? AND show_id=? AND season=? AND episode=?');
    $verify=$db->prepare("INSERT OR IGNORE INTO movie_time_checked(user_id,show_id,tmdb_id)
      SELECT s.user_id,s.show_id,s.tmdb_id FROM saved_shows s JOIN watched_episodes w USING(user_id,show_id)
      WHERE s.user_id=? AND s.show_id=? AND s.tmdb_id=? AND w.season=1 AND w.episode=1
      AND json_extract(s.payload,'$.contentType')='movie'");
    $correct=$db->prepare('UPDATE watch_minutes SET minutes=? WHERE user_id=? AND show_id=? AND season=1 AND episode=1');
    $catalog=$db->prepare("UPDATE saved_shows SET payload=json_set(payload,'$.runtime',?) WHERE user_id=? AND show_id=?");
    $db->beginTransaction();
    try{
      foreach($rows as $item){
        if(!is_array($item)||!array_is_list($item)||!in_array(count($item),[4,5],true)||count(array_filter($item,'is_int'))!==count($item)||$item[3]<=0||$item[3]>14400)continue;
        $insert->execute([$item[3],$uid,$item[0],$item[1],$item[2]]);
        if(isset($item[4])&&$item[4]>0&&$item[1]===1&&$item[2]===1){
          $verify->execute([$uid,$item[0],$item[4]]);
          if($verify->rowCount()){
            $correct->execute([$item[3],$uid,$item[0]]);
            $catalog->execute([$item[3],$uid,$item[0]]);
          }
        }
      }
      $db->commit();
    }catch(Throwable $e){$db->rollBack();out(['error'=>'No se pudieron guardar las duraciones'],500);}
  }
  out(watchSummary($db,$uid,$_SERVER['REQUEST_METHOD']==='GET'));
}
if(in_array($action,['report_bug','admin_bugs','resolve_bug'],true)){
  $uid=userId();
  requireCsrf();
  if($action!=='report_bug'&&!isAccountAdmin($db,$uid))out(['error'=>'Acceso reservado a administración'],403);
  if($_SERVER['REQUEST_METHOD']!==($action==='admin_bugs'?'GET':'POST'))out(['error'=>'Método no permitido'],405);
  $db->exec('CREATE TABLE IF NOT EXISTS bug_reports(
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message TEXT NOT NULL, created_at TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0)');
  if($action==='admin_bugs'){
    $rows=$db->query('SELECT id,user_id,message,created_at FROM bug_reports WHERE resolved=0 ORDER BY id LIMIT 50');
    out(['reports'=>$rows->fetchAll(PDO::FETCH_ASSOC)]);
  }
  $input=body();
  if($action==='resolve_bug'){
    $query=$db->prepare('UPDATE bug_reports SET resolved=1 WHERE id=?');
    $query->execute([(int)($input['id']??0)]);
    out(['ok'=>true]);
  }
  $message=is_string($input['message']??null)?trim($input['message']):'';
  if(mb_strlen($message)<10||mb_strlen($message)>1500)out(['error'=>'Escribe entre 10 y 1500 caracteres.'],422);
  consumeActionLimit($db,'report-bug:'.$uid,5,3600);
  $query=$db->prepare('INSERT INTO bug_reports(user_id,message,created_at) VALUES(?,?,?)');
  $query->execute([$uid,$message,gmdate('c')]);
  out(['ok'=>true]);
}
if($action==='admin_accounts')serveAdminAccounts($db);
if($action==='admin_manage')manageAccount($db);
if($action==='unlock_registration'&&$_SERVER['REQUEST_METHOD']==='POST'){
  if(!isAccountAdmin($db,userId()))out(['error'=>'Acceso reservado a administración'],403);
  requireCsrf();consumeActionLimit($db,'admin-unlock:'.userId(),5,3600);
  $db->exec("DELETE FROM action_attempts WHERE client_key='signup-burst' OR client_key GLOB 'signup-fail:*'");
  out(['ok'=>true]);
}
if($action==='tmdb'&&$_SERVER['REQUEST_METHOD']==='GET')serveTmdb($db);
if($action==='health')out(['ok'=>true]);
if($action==='activity'&&$_SERVER['REQUEST_METHOD']==='POST'){userId();out(['ok'=>true]);}
if($action==='image'&&$_SERVER['REQUEST_METHOD']==='GET')serveTmdbImage((string)($_GET['path']??''));
if($action==='status'){
  $count=(int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn();
  $registrationOpen=$count===0||getenv('MARATON_ALLOW_REGISTRATION')==='1';
  if(empty($_SESSION['user_id']))out(['authenticated'=>false,'hasUsers'=>$count>0,'registrationOpen'=>$registrationOpen,'passwordResetAvailable'=>smtpConfigured(),'csrfToken'=>csrfToken()]);
  $query=$db->prepare('SELECT id,name,username,email,auth_version FROM users WHERE id=? AND suspended=0');$query->execute([$_SESSION['user_id']]);$user=$query->fetch(PDO::FETCH_ASSOC);
  if(!$user){$_SESSION=[];session_regenerate_id(true);out(['authenticated'=>false,'hasUsers'=>$count>0,'registrationOpen'=>$registrationOpen,'passwordResetAvailable'=>smtpConfigured(),'csrfToken'=>csrfToken()],401);}
  // Legacy sessions without a version must sign in again.
  if((int)($_SESSION['auth_version']??0)!==(int)$user['auth_version']){$_SESSION=[];session_regenerate_id(true);out(['authenticated'=>false,'hasUsers'=>$count>0,'registrationOpen'=>$registrationOpen,'passwordResetAvailable'=>smtpConfigured(),'csrfToken'=>csrfToken()],401);}
  out(['authenticated'=>true,'user'=>cleanUser($user),'registrationOpen'=>$registrationOpen,'passwordResetAvailable'=>smtpConfigured(),'csrfToken'=>csrfToken()]);
}
if($action==='register'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$existingUsers=(int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn();if($existingUsers>0&&getenv('MARATON_ALLOW_REGISTRATION')!=='1')out(['error'=>'El registro de nuevas cuentas está cerrado'],403);$input=body();$name=trim((string)($input['name']??''));$username=trim((string)($input['username']??''));$email=mb_strtolower(trim((string)($input['email']??'')));$password=(string)($input['password']??'');
  foreach(['name','username','email','password'] as $field)if(!is_string($input[$field]??null))out(['error'=>'Revisa los campos del registro'],422);
  if(str_contains($password,chr(0)))out(['error'=>'Contraseña no válida'],422);
  if(mb_strlen($name)<2||mb_strlen($name)>80||preg_match('/[<>\x00-\x1F\x7F]/u',$name)||!preg_match('/^[a-zA-Z0-9_.-]{3,30}$/',$username)||strlen($email)>254||!filter_var($email,FILTER_VALIDATE_EMAIL)||strlen($password)<8||strlen($password)>72)out(['error'=>'Revisa el nombre, usuario, correo y contraseña'],422);
  if(($input['contactWebsite']??'')!=='')out(['error'=>'No se pudo validar el formulario'],422);
  $_SESSION['registration_bucket']??=bin2hex(random_bytes(16));
  $bucket='signup-fail:'.$_SESSION['registration_bucket'];
  $check=$db->prepare('SELECT attempts,window_started FROM action_attempts WHERE client_key=?');
  $check->execute([$bucket]);$prior=$check->fetch(PDO::FETCH_ASSOC);$check->closeCursor();
  if($prior){
    $remaining=registrationDelay((int)$prior['attempts'])+(int)$prior['window_started']-time();
    if($remaining>0){header('Retry-After: '.$remaining);out(['error'=>'Espera antes de volver a registrarte','retryAfter'=>$remaining],429);}
  }
  // Short shared burst guard protects hashing even if a bot rotates cookies.
  consumeActionLimit($db,'signup-burst',30,60);
  $hash=password_hash($password,PASSWORD_DEFAULT);
  $db->beginTransaction();
  try{
    // Never reassign a deleted account's sessions, local backup key or admin ID.
    $query=$db->prepare('INSERT INTO users(id,name,username,password,created_at,email,auth_version) VALUES((SELECT MAX(COALESCE((SELECT MAX(id) FROM users),0),COALESCE((SELECT MAX(id) FROM retired_account_ids),0))+1),?,?,?,?,?,1)');
    $query->execute([$name,$username,$hash,gmdate('c'),$email]);
    $newId=(int)$db->lastInsertId();$now=gmdate('c');
    $db->prepare('INSERT INTO user_profiles(user_id,display_name,bio,avatar_color,updated_at) VALUES(?, ?, "", "#ff2d74", ?)')->execute([$newId,$name,$now]);
    $db->prepare('INSERT INTO user_settings(user_id,tmdb_secret,updated_at) VALUES(?,"",?)')->execute([$newId,$now]);
    $db->prepare('DELETE FROM action_attempts WHERE client_key=?')->execute([$bucket]);
    $db->commit();
  }catch(PDOException $error){
    $db->rollBack();
    if(!str_contains($error->getMessage(),'UNIQUE constraint failed: users.'))out(['error'=>'No se pudo crear la cuenta. Inténtalo más tarde'],500);
    $db->prepare('INSERT INTO action_attempts VALUES(?,1,?) ON CONFLICT(client_key) DO UPDATE SET attempts=CASE WHEN window_started<=excluded.window_started-900 THEN 1 ELSE attempts+1 END,window_started=excluded.window_started')->execute([$bucket,time()]);
    out(['error'=>'Ese usuario o correo ya está registrado'],409);
  }
  unset($_SESSION['csrf']);$_SESSION['user_id']=$newId;$_SESSION['auth_version']=1;session_regenerate_id(true);
  out(['ok'=>true,'user'=>['id'=>$newId,'name'=>$name,'username'=>$username,'email'=>$email],'csrfToken'=>csrfToken()]);
}
if($action==='login'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$input=body();$username=trim((string)($input['username']??''));$key=hash('sha256',clientIp().'|'.mb_strtolower($username));checkLoginLimit($db,$key);$query=$db->prepare('SELECT * FROM users WHERE username=? AND suspended=0');$query->execute([$username]);$user=$query->fetch(PDO::FETCH_ASSOC);
  if(!$user||!password_verify((string)($input['password']??''),$user['password'])){recordLoginFailure($db,$key);out(['error'=>'Usuario o contraseña incorrectos'],401);}
  $query=$db->prepare('DELETE FROM login_attempts WHERE client_key=?');$query->execute([$key]);unset($_SESSION['csrf']);$_SESSION['user_id']=(int)$user['id'];$_SESSION['auth_version']=(int)$user['auth_version'];session_regenerate_id(true);out(['ok'=>true,'user'=>cleanUser($user),'csrfToken'=>csrfToken()]);
}
if($action==='password_reset_request'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();consumeActionLimit($db,'reset-ip:'.hash('sha256',clientIp()),5,3600);$input=body();$identifier=mb_strtolower(trim((string)($input['identifier']??'')));if($identifier===''||mb_strlen($identifier)>254)out(['error'=>'Introduce tu usuario o correo'],422);$query=$db->prepare('SELECT id,email,auth_version FROM users WHERE suspended=0 AND (username=? OR email=?) LIMIT 1');$query->execute([$identifier,$identifier]);$user=$query->fetch(PDO::FETCH_ASSOC);if($user&&filter_var((string)$user['email'],FILTER_VALIDATE_EMAIL)&&smtpConfigured()){$targetKey='reset-user:'.hash('sha256',(string)$user['id']);$now=time();$limit=$db->prepare('SELECT attempts,window_started FROM action_attempts WHERE client_key=?');$limit->execute([$targetKey]);$row=$limit->fetch(PDO::FETCH_ASSOC);$allowed=!$row||$now-(int)$row['window_started']>=3600||(int)$row['attempts']<3;if($allowed){$attempt=$db->prepare('INSERT INTO action_attempts(client_key,attempts,window_started) VALUES(?,1,?) ON CONFLICT(client_key) DO UPDATE SET attempts=CASE WHEN ?-window_started>=3600 THEN 1 ELSE attempts+1 END,window_started=CASE WHEN ?-window_started>=3600 THEN ? ELSE window_started END');$attempt->execute([$targetKey,$now,$now,$now,$now]);$token=bin2hex(random_bytes(32));$hash=hash('sha256',$token);$db->beginTransaction();try{$delete=$db->prepare('DELETE FROM password_reset_tokens WHERE user_id=? OR expires_at<?');$delete->execute([(int)$user['id'],$now]);$insert=$db->prepare('INSERT INTO password_reset_tokens(user_id,token_hash,expires_at,created_at) SELECT id,?,?,? FROM users WHERE id=? AND email=? AND auth_version=? AND suspended=0');$insert->execute([$hash,$now+1800,$now,(int)$user['id'],$user['email'],$user['auth_version']]);if($insert->rowCount()!==1)throw new RuntimeException('Cuenta modificada');$db->commit();if(!sendResetMail((string)$user['email'],$token)){$delete=$db->prepare('DELETE FROM password_reset_tokens WHERE token_hash=?');$delete->execute([$hash]);}}catch(Throwable $error){if($db->inTransaction())$db->rollBack();error_log('Password reset token failed: '.$error->getMessage());}}}usleep(random_int(200000,400000));out(['ok'=>true,'message'=>'Si la cuenta existe y tiene correo, recibirás un enlace en unos minutos.']);
}
if($action==='password_reset_confirm'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();consumeActionLimit($db,'reset-confirm:'.hash('sha256',clientIp()),10,3600);$input=body();$token=(string)($input['token']??'');$password=(string)($input['password']??'');if(str_contains($password,chr(0))||!preg_match('/^[a-f0-9]{64}$/',$token)||strlen($password)<8||strlen($password)>72)out(['error'=>'El enlace no es válido o la contraseña es demasiado corta'],422);$hash=hash('sha256',$token);$query=$db->prepare('SELECT id,user_id,expires_at,used_at FROM password_reset_tokens WHERE token_hash=?');$query->execute([$hash]);$reset=$query->fetch(PDO::FETCH_ASSOC);if(!$reset||$reset['used_at']!==null||(int)$reset['expires_at']<time())out(['error'=>'El enlace ha caducado o ya se ha utilizado'],410);$GLOBALS['retryScope']=retryScope('password_reset_confirm',(int)$reset['user_id'],[]);$now=time();$db->beginTransaction();try{$update=$db->prepare('UPDATE users SET password=?,auth_version=auth_version+1 WHERE id=?');$update->execute([password_hash($password,PASSWORD_DEFAULT),(int)$reset['user_id']]);$use=$db->prepare('UPDATE password_reset_tokens SET used_at=? WHERE id=? AND token_hash=? AND used_at IS NULL AND expires_at>?');$use->execute([$now,(int)$reset['id'],$hash,time()]);if($use->rowCount()!==1)throw new RuntimeException('Reset token already used');$delete=$db->prepare('DELETE FROM password_reset_tokens WHERE user_id=? AND id<>?');$delete->execute([(int)$reset['user_id'],(int)$reset['id']]);$db->commit();$_SESSION=[];session_regenerate_id(true);out(['ok'=>true,'message'=>'Contraseña actualizada. Ya puedes iniciar sesión.','csrfToken'=>csrfToken()]);}catch(Throwable $error){if($db->inTransaction())$db->rollBack();out(['error'=>'No se pudo cambiar la contraseña'],500);}
}
if($action==='delete_account'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();consumeActionLimit($db,'delete-account:'.$uid,5,3600);
  $input=body();
  if(($input['confirmation']??null)!=='ELIMINAR'||!is_string($input['password']??null)||strlen($input['password'])>1024)out(['error'=>'Confirma la eliminación con tu contraseña y la palabra ELIMINAR.'],422);
  $q=$db->prepare('SELECT password FROM users WHERE id=?');$q->execute([$uid]);$hash=$q->fetchColumn();$q->closeCursor();
  if(!$hash||!password_verify($input['password'],$hash))out(['error'=>'La contraseña actual no es correcta.'],422);
  try{
    $db->beginTransaction();
    $db->prepare('INSERT INTO retired_account_ids(id) VALUES(?)')->execute([$uid]);
    $delete=$db->prepare('DELETE FROM users WHERE id=? AND password=? AND auth_version=?');
    $delete->execute([$uid,$hash,$_SESSION['auth_version']]);
    if($delete->rowCount()!==1)throw new RuntimeException('Account changed');
    $db->commit();
  }catch(Throwable $e){
    if($db->inTransaction())$db->rollBack();
    out(['error'=>'No se pudo eliminar la cuenta. Vuelve a iniciar sesión.'],409);
  }
}
if(in_array($action,['logout','delete_account'],true)&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$_SESSION=[];if(ini_get('session.use_cookies')){$params=session_get_cookie_params();setcookie(session_name(),'',time()-42000,$params['path'],$params['domain'],$params['secure'],$params['httponly']);}session_destroy();out(['ok'=>true]);
}
if($action==='track'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();$input=body();$id=(int)($input['showId']??0);if($id<=0)out(['error'=>'Serie no válida'],422);$status=(string)($input['status']??'watching');if(!in_array($status,['watching','completed','paused','dropped'],true))$status='watching';$rating=isset($input['rating'])?(int)$input['rating']:null;if($rating!==null&&($rating<1||$rating>10))$rating=null;$isTracking=!empty($input['isTracking'])?1:0;$watchlist=!empty($input['inWatchlist'])?1:0;$show=is_array($input['show']??null)?$input['show']:null;$now=gmdate('c');
  try{$db->beginTransaction();if($show){$encoded=json_encode($show,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);if($encoded===false)throw new RuntimeException('Serie no válida');$q=$db->prepare('INSERT INTO saved_shows(user_id,show_id,tmdb_id,payload) VALUES(?,?,?,?) ON CONFLICT(user_id,show_id) DO UPDATE SET tmdb_id=excluded.tmdb_id,payload=excluded.payload');$q->execute([$uid,$id,isset($show['tmdbId'])?(int)$show['tmdbId']:null,$encoded]);}$q=$db->prepare('INSERT INTO show_tracking(user_id,show_id,status,is_tracking,in_watchlist,rating,progress_count,updated_at) VALUES(?,?,?,?,?,?,0,?) ON CONFLICT(user_id,show_id) DO UPDATE SET status=excluded.status,is_tracking=excluded.is_tracking,in_watchlist=excluded.in_watchlist,rating=excluded.rating,updated_at=excluded.updated_at');$q->execute([$uid,$id,$status,$isTracking,$watchlist,$rating,$now]);$db->commit();trackIncident($db,$uid,$id,$show,true);out(['ok'=>true,'savedAt'=>$now]);}catch(Throwable $error){if($db->inTransaction())$db->rollBack();trackIncident($db,$uid,$id,$show,false);out(['error'=>'No se pudo guardar la serie'],500);}
}
if($action==='show_delete'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();$input=body();$id=(int)($input['showId']??0);if($id<=0)out(['error'=>'Serie no válida'],422);
  $db->beginTransaction();try{$deleted=0;foreach(['watched_episodes','watch_history','show_tracking','saved_shows'] as $table){$q=$db->prepare("DELETE FROM $table WHERE user_id=? AND show_id=?");$q->execute([$uid,$id]);$deleted+=$q->rowCount();}$db->commit();out(['ok'=>true,'deleted'=>$deleted]);}catch(Throwable $error){if($db->inTransaction())$db->rollBack();out(['error'=>'No se pudo eliminar la serie'],500);}
}
if($action==='episode'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();$input=body();$id=(int)($input['showId']??0);$season=(int)($input['season']??0);$episode=(int)($input['episode']??0);$watched=!empty($input['watched']);if($id<=0||$season<=0||$episode<=0)out(['error'=>'Episodio no válido'],422);$show=is_array($input['show']??null)?$input['show']:null;$now=gmdate('c');
  try{$db->beginTransaction();if($show){$encoded=json_encode($show,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);$q=$db->prepare('INSERT INTO saved_shows(user_id,show_id,tmdb_id,payload) VALUES(?,?,?,?) ON CONFLICT(user_id,show_id) DO UPDATE SET tmdb_id=excluded.tmdb_id,payload=excluded.payload');$q->execute([$uid,$id,isset($show['tmdbId'])?(int)$show['tmdbId']:null,$encoded]);}$q=$db->prepare('INSERT INTO show_tracking(user_id,show_id,status,is_tracking,in_watchlist,rating,progress_count,updated_at) VALUES(?,? ,"watching",1,0,NULL,0,?) ON CONFLICT(user_id,show_id) DO UPDATE SET is_tracking=1,updated_at=excluded.updated_at');$q->execute([$uid,$id,$now]);if($watched){$q=$db->prepare('INSERT OR IGNORE INTO watched_episodes(user_id,show_id,season,episode,watched_at) VALUES(?,?,?,?,?)');$q->execute([$uid,$id,$season,$episode,$now]);$title=mb_substr((string)($show['title']??''),0,200);$q=$db->prepare('DELETE FROM watch_history WHERE user_id=? AND show_id=? AND episode_label=?');$q->execute([$uid,$id,"T$season · E$episode"]);$q=$db->prepare('INSERT INTO watch_history(user_id,show_id,title,episode_label,watched_at) VALUES(?,?,?,?,?)');$q->execute([$uid,$id,$title,"T$season · E$episode",$now]);}else{$q=$db->prepare('DELETE FROM watched_episodes WHERE user_id=? AND show_id=? AND season=? AND episode=?');$q->execute([$uid,$id,$season,$episode]);$q=$db->prepare('DELETE FROM watch_history WHERE user_id=? AND show_id=? AND episode_label=?');$q->execute([$uid,$id,"T$season · E$episode"]);}$q=$db->prepare('UPDATE show_tracking SET progress_count=(SELECT COUNT(*) FROM watched_episodes WHERE user_id=? AND show_id=?),updated_at=? WHERE user_id=? AND show_id=?');$q->execute([$uid,$id,$now,$uid,$id]);$db->commit();progressIncident($db,$uid,$id,[[$season,$episode]],$watched,true);out(['ok'=>true,'savedAt'=>$now]);}catch(Throwable $error){if($db->inTransaction())$db->rollBack();progressIncident($db,$uid,$id,[[$season,$episode]],$watched,false,$show);out(['error'=>'No se pudo guardar el episodio'],500);}
}
if($action==='episodes_bulk'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();$input=body();$id=(int)($input['showId']??0);$episodes=$input['episodes']??null;$show=is_array($input['show']??null)?$input['show']:null;if($id<=0||!is_array($episodes)||count($episodes)<1||count($episodes)>5000)out(['error'=>'Lista de episodios no válida'],422);
  $unique=[];foreach($episodes as $key){if(!is_string($key)||!preg_match('/^(\d{1,4})-(\d{1,5})$/',$key,$parts)||(int)$parts[1]<=0||(int)$parts[2]<=0)out(['error'=>'Lista de episodios no válida'],422);$unique[(int)$parts[1].'-'.(int)$parts[2]]=[(int)$parts[1],(int)$parts[2]];}$now=gmdate('c');
  try{$db->beginTransaction();if($show){$encoded=json_encode($show,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);if($encoded===false||strlen($encoded)>524288)throw new RuntimeException('Serie no válida');$q=$db->prepare('INSERT INTO saved_shows(user_id,show_id,tmdb_id,payload) VALUES(?,?,?,?) ON CONFLICT(user_id,show_id) DO UPDATE SET tmdb_id=excluded.tmdb_id,payload=excluded.payload');$q->execute([$uid,$id,isset($show['tmdbId'])?(int)$show['tmdbId']:null,$encoded]);}$q=$db->prepare('INSERT INTO show_tracking(user_id,show_id,status,is_tracking,in_watchlist,rating,progress_count,updated_at) VALUES(?,? ,"watching",1,0,NULL,0,?) ON CONFLICT(user_id,show_id) DO UPDATE SET is_tracking=1,updated_at=excluded.updated_at');$q->execute([$uid,$id,$now]);$insert=$db->prepare('INSERT OR IGNORE INTO watched_episodes(user_id,show_id,season,episode,watched_at) VALUES(?,?,?,?,?)');$deleteHistory=$db->prepare('DELETE FROM watch_history WHERE user_id=? AND show_id=? AND episode_label=?');$insertHistory=$db->prepare('INSERT INTO watch_history(user_id,show_id,title,episode_label,watched_at) VALUES(?,?,?,?,?)');$title=mb_substr((string)($show['title']??''),0,200);foreach($unique as [$season,$episode]){$insert->execute([$uid,$id,$season,$episode,$now]);if($insert->rowCount()===1){$label="T$season · E$episode";$deleteHistory->execute([$uid,$id,$label]);$insertHistory->execute([$uid,$id,$title,$label,$now]);}}$q=$db->prepare('UPDATE show_tracking SET progress_count=(SELECT COUNT(*) FROM watched_episodes WHERE user_id=? AND show_id=?),updated_at=? WHERE user_id=? AND show_id=?');$q->execute([$uid,$id,$now,$uid,$id]);$q=$db->prepare('DELETE FROM watch_history WHERE user_id=? AND id NOT IN (SELECT id FROM watch_history WHERE user_id=? ORDER BY id DESC LIMIT 200)');$q->execute([$uid,$uid]);$db->commit();progressIncident($db,$uid,$id,$unique,true,true);out(['ok'=>true,'marked'=>count($unique),'savedAt'=>$now]);}catch(Throwable $error){if($db->inTransaction())$db->rollBack();progressIncident($db,$uid,$id,$unique,true,false,$show);out(['error'=>'No se pudieron guardar los episodios'],500);}
}
if($action==='change_password'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();consumeActionLimit($db,'change-password:'.$uid,5,3600);$input=body();
  $current=(string)($input['currentPassword']??'');$next=(string)($input['newPassword']??'');
  if(str_contains($next,chr(0))||strlen($current)>1024||strlen($next)<8||strlen($next)>72)out(['error'=>'La nueva contraseña debe tener entre 8 y 72 bytes'],422);
  $query=$db->prepare('SELECT password FROM users WHERE id=?');$query->execute([$uid]);$old=(string)$query->fetchColumn();
  if(!password_verify($current,$old))out(['error'=>'La contraseña actual no es correcta'],422);
  if(password_verify($next,$old))out(['error'=>'Elige una contraseña distinta de la actual'],422);
  $db->beginTransaction();
  try{
    $update=$db->prepare('UPDATE users SET password=?,auth_version=auth_version+1 WHERE id=? AND password=?');$update->execute([password_hash($next,PASSWORD_DEFAULT),$uid,$old]);
    if($update->rowCount()!==1)throw new RuntimeException('Concurrent password change');
    $delete=$db->prepare('DELETE FROM password_reset_tokens WHERE user_id=?');$delete->execute([$uid]);
    $query=$db->prepare('SELECT auth_version FROM users WHERE id=? AND suspended=0');$query->execute([$uid]);$version=(int)$query->fetchColumn();$db->commit();
    session_regenerate_id(true);$_SESSION['auth_version']=$version;unset($_SESSION['csrf']);
    out(['ok'=>true,'csrfToken'=>csrfToken(),'message'=>'Contraseña actualizada. Se han cerrado las demás sesiones.']);
  }catch(Throwable $error){if($db->inTransaction())$db->rollBack();out(['error'=>'No se pudo cambiar la contraseña. Inténtalo de nuevo.'],500);}
}
if($action==='theme'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();
  $uid=userId();
  $theme=body()['theme']??null;
  if(!in_array($theme,['light','dark'],true))out(['error'=>'Tema no válido'],422);
  $q=$db->prepare('UPDATE user_profiles SET theme=? WHERE user_id=?');
  $q->execute([$theme,$uid]);
  out(['ok'=>true,'theme'=>$theme]);
}
if($action==='profile'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();$input=body();$name=trim((string)($input['name']??''));$email=mb_strtolower(trim((string)($input['email']??'')));$bio=trim((string)($input['bio']??''));$color=(string)($input['avatarColor']??'');if(mb_strlen($name)<2||mb_strlen($name)>80||preg_match('/[<>\x00-\x1F\x7F]/u',$name)||($email!==''&&(strlen($email)>254||!filter_var($email,FILTER_VALIDATE_EMAIL)))||mb_strlen($bio)>240||!preg_match('/^#[0-9a-f]{6}$/i',$color))out(['error'=>'Perfil no válido'],422);
  $q=$db->prepare('SELECT email,password FROM users WHERE id=?');$q->execute([$uid]);$account=$q->fetch(PDO::FETCH_ASSOC);$q->closeCursor();
  $changed=$email!==mb_strtolower((string)$account['email']);
  if($changed){
    consumeActionLimit($db,'profile-email:'.$uid,5,900);
    $proof=$input['currentPassword']??null;
    if(!is_string($proof)||strlen($proof)>1024||!password_verify($proof,$account['password']))out(['error'=>'Confirma tu contraseña actual para cambiar el correo'],422);
  }
  $now=gmdate('c');$db->beginTransaction();try{
    $q=$db->prepare('UPDATE users SET name=?,email=? WHERE id=? AND email IS ? AND auth_version=? AND suspended=0');
    $q->execute([$name,$email===''?null:$email,$uid,$account['email'],$_SESSION['auth_version']]);
    if($q->rowCount()!==1)throw new RuntimeException('Perfil cambiado');
    if($changed)$db->prepare('DELETE FROM password_reset_tokens WHERE user_id=?')->execute([$uid]);
    $q=$db->prepare('INSERT INTO user_profiles(user_id,display_name,bio,avatar_color,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,bio=excluded.bio,avatar_color=excluded.avatar_color,updated_at=excluded.updated_at');$q->execute([$uid,$name,$bio,$color,$now]);$db->commit();out(['ok'=>true,'email'=>$email,'savedAt'=>$now]);}catch(PDOException){if($db->inTransaction())$db->rollBack();out(['error'=>'Ese correo ya está asociado a otra cuenta'],409);}catch(Throwable){if($db->inTransaction())$db->rollBack();out(['error'=>'No se pudo guardar el perfil'],500);}
}
if($action==='settings'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();$input=body();$token=(string)($input['tmdbToken']??'');if(strlen($token)>4096)out(['error'=>'Token no válido'],422);$now=gmdate('c');$q=$db->prepare('INSERT INTO user_settings(user_id,tmdb_secret,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET tmdb_secret=excluded.tmdb_secret,updated_at=excluded.updated_at');$q->execute([$uid,encryptToken($token),$now]);out(['ok'=>true,'savedAt'=>$now]);
}
if($action==='history_clear'&&$_SERVER['REQUEST_METHOD']==='POST'){
  requireCsrf();$uid=userId();$q=$db->prepare('DELETE FROM watch_history WHERE user_id=?');$q->execute([$uid]);out(['ok'=>true,'deleted'=>$q->rowCount()]);
}
if($action==='data'){
  $uid=userId();
  if($_SERVER['REQUEST_METHOD']==='GET'){
    $normalized=loadNormalized($db,$uid);if($normalized)out($normalized);
    $query=$db->prepare('SELECT payload FROM user_data WHERE user_id=?');$query->execute([$uid]);$legacy=$query->fetchColumn();if($legacy!==false){$payload=json_decode((string)$legacy,true)?:[];$migration=['state'=>is_array($payload['state']??null)?$payload['state']:['watching'=>[],'watchlist'=>[]],'catalog'=>is_array($payload['catalog']??null)?$payload['catalog']:[],'tmdbToken'=>decryptToken((string)($payload['_tmdbSecret']??''))];saveNormalized($db,$uid,$migration);out(loadNormalized($db,$uid)??['exists'=>false]);}out(['exists'=>false]);
  }
  if($_SERVER['REQUEST_METHOD']==='POST'){
    requireCsrf();$input=body();if(!isset($input['state'])||!is_array($input['state'])||!validateState($input['state']))out(['error'=>'Datos no válidos'],422);if(isset($input['catalog'])&&(!is_array($input['catalog'])||count($input['catalog'])>5000))out(['error'=>'Catálogo no válido'],422);$token=(string)($input['tmdbToken']??'');if(strlen($token)>4096)out(['error'=>'Token no válido'],422);
    $encoded=json_encode($input,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);if($encoded===false||strlen($encoded)>2097152)out(['error'=>'Los datos superan el límite permitido'],413);$now=saveNormalized($db,$uid,$input);out(['ok'=>true,'savedAt'=>$now]);
  }
}
out(['error'=>'Ruta no encontrada'],404);
