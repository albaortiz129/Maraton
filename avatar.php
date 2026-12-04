<?php
declare(strict_types=1);
// Only decoded pixels are stored; filenames, metadata and original bytes are discarded.
function avatarVersion(PDO $db,int $uid):string {
    if(!$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_avatars'")->fetchColumn())return '';
    $q=$db->prepare('SELECT version FROM user_avatars WHERE user_id=?');$q->execute([$uid]);return (string)($q->fetchColumn()?:'');
}
function normalizedAvatar(string $encoded):string {
    if(strlen($encoded)>1400000)out(['error'=>'La foto es demasiado grande'],413);
    $bytes=base64_decode($encoded,true);
    if($bytes===false||strlen($bytes)>1048576)out(['error'=>'Imagen no válida o demasiado grande'],422);
    $info=@getimagesizefromstring($bytes);
    if(!$info||!in_array($info[2],[IMAGETYPE_JPEG,IMAGETYPE_PNG],true)||$info[0]>2048||$info[1]>2048)out(['error'=>'Usa una imagen JPG o PNG de hasta 2048 × 2048 píxeles'],422);
    if(!function_exists('imagecreatefromstring'))out(['error'=>'El servidor necesita la extensión GD para guardar fotos'],503);
    $source=@imagecreatefromstring($bytes);
    if(!$source)out(['error'=>'No se pudo leer la imagen'],422);
    $target=imagecreatetruecolor(256,256);$white=imagecolorallocate($target,255,255,255);imagefill($target,0,0,$white);
    $side=min($info[0],$info[1]);
    imagecopyresampled($target,$source,0,0,(int)(($info[0]-$side)/2),(int)(($info[1]-$side)/2),256,256,$side,$side);
    ob_start();imagejpeg($target,null,85);$result=(string)ob_get_clean();imagedestroy($source);imagedestroy($target);
    return $result;
}
function avatarRoute(PDO $db,string $action):void {
    if(!in_array($action,['avatar','avatar_upload','avatar_remove'],true))return;
    $uid=userId();
    $db->exec('CREATE TABLE IF NOT EXISTS user_avatars(user_id INTEGER PRIMARY KEY,image BLOB NOT NULL,version TEXT NOT NULL,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)');
    if($action==='avatar'&&$_SERVER['REQUEST_METHOD']==='GET'){
        $q=$db->prepare('SELECT image FROM user_avatars WHERE user_id=?');$q->execute([$uid]);$image=$q->fetchColumn();
        if($image===false)out(['error'=>'Sin foto'],404);
        header('Content-Type: image/jpeg');header('Cache-Control: private, no-store');echo $image;exit;
    }
    if($_SERVER['REQUEST_METHOD']!=='POST')out(['error'=>'Método no permitido'],405);
    requireCsrf();consumeActionLimit($db,'avatar:'.$uid,20,3600);
    if($action==='avatar_remove'){$q=$db->prepare('DELETE FROM user_avatars WHERE user_id=?');$q->execute([$uid]);out(['ok'=>true,'avatarVersion'=>'']);}
    $input=body();$image=normalizedAvatar((string)($input['image']??''));$version=bin2hex(random_bytes(8));
    $q=$db->prepare('INSERT INTO user_avatars(user_id,image,version) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET image=excluded.image,version=excluded.version');
    $q->bindValue(1,$uid,PDO::PARAM_INT);$q->bindValue(2,$image,PDO::PARAM_LOB);$q->bindValue(3,$version);$q->execute();out(['ok'=>true,'avatarVersion'=>$version]);
}
