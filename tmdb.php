<?php
declare(strict_types=1);
function tmdbPath(string $input):string {
    if(strlen($input)>1500)out(['error'=>'Consulta demasiado larga'],422);
    $parts=parse_url($input);$path=$parts['path']??'';
    if(!$parts||isset($parts['host'])||isset($parts['scheme'])||!preg_match('~^/(?:search/(?:movie|tv)|trending/all/week|configuration|(?:movie|tv)/[1-9][0-9]*(?:/(?:images|recommendations|watch/providers|season/[0-9]+))?)$~D',$path))out(['error'=>'Consulta no permitida'],422);
    parse_str($parts['query']??'',$query);$allowed=[];
    foreach($query as $key=>$value){if(!in_array($key,['query','language','include_adult','page','include_image_language'],true)||!is_string($value)||strlen($value)>300)out(['error'=>'Parámetros no válidos'],422);$allowed[$key]=$value;}
    $allowed['include_adult']='false';ksort($allowed);return $path.'?'.http_build_query($allowed);
}
function serveTmdb(PDO $db):never {
    $uid=userId();consumeActionLimit($db,'tmdb-user:'.$uid,180,60);
    $path=tmdbPath((string)($_GET['path']??''));$token=trim((string)getenv('MARATON_TMDB_TOKEN'));
    // Keep existing accounts working during migration; never expose their token.
    if($token===''){$q=$db->prepare('SELECT tmdb_secret FROM user_settings WHERE user_id=?');$q->execute([$uid]);$token=decryptToken((string)($q->fetchColumn()?:''));}
    if($token===''||preg_match('/[\r\n]/',$token))out(['error'=>'El administrador debe configurar el catálogo en el servidor'],503);
    $db->exec('CREATE TABLE IF NOT EXISTS tmdb_cache(cache_key TEXT PRIMARY KEY,payload TEXT NOT NULL,expires INTEGER NOT NULL)');
    $key=hash('sha256',$path);$q=$db->prepare('SELECT payload FROM tmdb_cache WHERE cache_key=? AND expires>?');$q->execute([$key,time()]);$cached=$q->fetchColumn();
    if($cached!==false){echo $cached;exit;}
    consumeActionLimit($db,'tmdb-upstream',600,60);session_write_close();
    $context=stream_context_create(['http'=>['timeout'=>12,'follow_location'=>0,'ignore_errors'=>true,'header'=>"Authorization: Bearer $token\r\nAccept: application/json\r\n"]]);
    $raw=@file_get_contents('https://api.themoviedb.org/3'.$path,false,$context,0,2097153);
    if($raw===false||strlen($raw)>2097152||!preg_match('~^HTTP/\S+ 200\b~',$http_response_header[0]??'')||!is_array(json_decode($raw,true)))out(['error'=>'No se pudo consultar el catálogo. Inténtalo más tarde'],502);
    $q=$db->prepare('DELETE FROM tmdb_cache WHERE expires<?');$q->execute([time()]);
    $used=(int)$db->query('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) FROM tmdb_cache')->fetchColumn();
    if($used+strlen($raw)<=33554432){$q=$db->prepare('INSERT OR REPLACE INTO tmdb_cache VALUES(?,?,?)');$q->execute([$key,$raw,time()+900]);}
    echo $raw;exit;
}
