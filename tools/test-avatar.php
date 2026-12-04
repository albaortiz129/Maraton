<?php
declare(strict_types=1);
require __DIR__.'/../avatar.php';
function out(array $value,int $code=200):never {throw new RuntimeException((string)$code);}
$im=imagecreatetruecolor(400,200);ob_start();imagepng($im);$png=ob_get_clean();imagedestroy($im);
$jpeg=normalizedAvatar(base64_encode($png));$info=getimagesizefromstring($jpeg);
if($info[0]!==256||$info[1]!==256||$info[2]!==IMAGETYPE_JPEG)throw new LogicException('Normalization failed');
foreach(['<svg onload="alert(1)"></svg>','<?php echo 1;','broken'] as $bad){try{normalizedAvatar(base64_encode($bad));throw new LogicException('Invalid image accepted');}catch(RuntimeException $e){if($e->getMessage()!=='422')throw $e;}}
$db=new PDO('sqlite::memory:');$db->exec('CREATE TABLE user_avatars(user_id INTEGER PRIMARY KEY,image BLOB,version TEXT)');
$q=$db->prepare('INSERT INTO user_avatars VALUES(?,?,?)');$q->execute([1,$jpeg,'version-one']);
if(avatarVersion($db,1)!=='version-one'||avatarVersion($db,2)!=='')throw new LogicException('Account isolation failed');
echo "Avatar normalization, invalid files and account isolation OK\n";
