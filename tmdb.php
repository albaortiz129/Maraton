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
// Never forward the TMDB authorization header or follow arbitrary redirects.
function runtimeJson(string $url,?string &$location=null):array {
    $context=stream_context_create(['http'=>['timeout'=>5,'follow_location'=>0,'ignore_errors'=>true,
        'header'=>"User-Agent: Maraton/1.0 (https://github.com/albaortiz129/Maraton)\r\nAccept: application/json\r\n"]]);
    $raw=@file_get_contents($url,false,$context,0,4194305);
    foreach($http_response_header??[] as $header){
        if(preg_match('~^Location: (?:https?://api\.tvmaze\.com)?/shows/([1-9]\d*)$~iD',$header,$match))$location=$match[1];
    }
    if(!$raw||strlen($raw)>4194304||!preg_match('~^HTTP/\S+ 200\b~',$http_response_header[0]??''))return [];
    $data=json_decode($raw,true);
    return is_array($data)?$data:[];
}
function filmMinutes(array $statements):?int {
    foreach(['preferred','normal'] as $rank){
        $times=[];
        foreach($statements as $statement){
            if(($statement['rank']??'')!==$rank)continue;
            $value=$statement['mainsnak']['datavalue']['value']??[];
            $factor=match(basename($value['unit']??'')){'Q7727'=>1,'Q11574'=>1/60,'Q25235'=>60,default=>0};
            $minutes=(int)round((float)($value['amount']??0)*$factor);
            if($minutes>0)$times[$minutes]=true;
        }
        if($times)return count($times)===1?array_key_first($times):null;
    }
    return null;
}
function alternateTimes(string $type,array $ids):array {
    if($type==='movie'){
        $id=$ids['wikidata_id']??'';
        if(!preg_match('/^Q[1-9]\d*$/D',$id))return [];
        $data=runtimeJson("https://www.wikidata.org/wiki/Special:EntityData/$id.json");
        return ['runtime'=>filmMinutes($data['entities'][$id]['claims']['P2047']??[])];
    }
    $imdb=$ids['imdb_id']??'';
    if(!preg_match('/^tt\d+$/D',$imdb))return [];
    $show=runtimeJson("https://api.tvmaze.com/lookup/shows?imdb=$imdb",$id);
    $id=$id??$show['id']??'';
    if(!preg_match('/^[1-9]\d*$/D',(string)$id))return [];
    $times=[];
    foreach(runtimeJson("https://api.tvmaze.com/shows/$id/episodes") as $ep){
        if(!empty($ep['runtime'])&&isset($ep['season'],$ep['number']))$times[$ep['season'].'-'.$ep['number']]=[$ep['runtime'],$ep['airdate']??null];
    }
    return ['episodes'=>$times];
}
function serveTmdb(PDO $db):never {
    $uid=userId();consumeActionLimit($db,'tmdb-user:'.$uid,180,60);
    $input=(string)($_GET['path']??'');
    $alternate=preg_match('~^/(movie|tv)/([1-9]\d{0,9})/durations$~D',$input,$match);
    $path=$alternate?"/$match[1]/$match[2]/external_ids":tmdbPath($input);
    $token=trim((string)getenv('MARATON_TMDB_TOKEN'));
    $scope=retryScope('tmdb',$uid,['path'=>$path]);
    $GLOBALS['retryScope']=$scope;
    // Keep existing accounts working during migration; never expose their token.
    if($token===''){$q=$db->prepare('SELECT tmdb_secret FROM user_settings WHERE user_id=?');$q->execute([$uid]);$token=decryptToken((string)($q->fetchColumn()?:''));}
    if($token===''||preg_match('/[\r\n]/',$token))out(['error'=>'El administrador debe configurar el catálogo en el servidor'],503);
    $db->exec('CREATE TABLE IF NOT EXISTS tmdb_cache(cache_key TEXT PRIMARY KEY,payload TEXT NOT NULL,expires INTEGER NOT NULL)');
    $key=hash('sha256',$path);$q=$db->prepare('SELECT payload FROM tmdb_cache WHERE cache_key=? AND expires>?');$q->execute([$key,time()]);$cached=$q->fetchColumn();
    if($cached!==false){echo $cached;exit;}
    if($alternate)consumeActionLimit($db,'runtime-upstream',45,60);
    consumeActionLimit($db,'tmdb-upstream',600,60);session_write_close();
    $context=stream_context_create(['http'=>['timeout'=>12,'follow_location'=>0,'ignore_errors'=>true,'header'=>"Authorization: Bearer $token\r\nAccept: application/json\r\n"]]);
    $raw=@file_get_contents('https://api.themoviedb.org/3'.$path,false,$context,0,2097153);
    preg_match('~^HTTP/\S+ (\d{3})~',$http_response_header[0]??'',$status);
    $upstream=(int)($status[1]??0);
    if($upstream===404)out(['error'=>'No se encontró el recurso en TMDB'],404);
    if($raw===false||strlen($raw)>2097152||$upstream!==200||!is_array(json_decode($raw,true)))out(['error'=>'No se pudo consultar el catálogo. Inténtalo más tarde'],502,$upstream);
    if($alternate)$raw=json_encode(alternateTimes($match[1],json_decode($raw,true)));
    $q=$db->prepare('DELETE FROM tmdb_cache WHERE expires<?');$q->execute([time()]);
    $used=(int)$db->query('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) FROM tmdb_cache')->fetchColumn();
    if($used+strlen($raw)<=33554432){$q=$db->prepare('INSERT OR REPLACE INTO tmdb_cache VALUES(?,?,?)');$q->execute([$key,$raw,time()+900]);}
    confirmRetry($db,$scope);
    echo $raw;exit;
}
