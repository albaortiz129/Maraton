<?php
declare(strict_types=1);
require __DIR__.'/../security.php';
function out(array $value,int $code=200):never { throw new RuntimeException((string)$code); }
function check(bool $ok,string $label):void { if(!$ok)throw new RuntimeException($label); }
$db=new PDO('sqlite::memory:');
$db->setAttribute(PDO::ATTR_ERRMODE,PDO::ERRMODE_EXCEPTION);
$db->exec('CREATE TABLE action_attempts(client_key TEXT PRIMARY KEY, attempts INTEGER, window_started INTEGER)');
atomicActionLimit($db,'test',2,60);atomicActionLimit($db,'test',2,60);
try { atomicActionLimit($db,'test',2,60);throw new LogicException('Limit bypassed'); } catch(RuntimeException $e){ check($e->getMessage()==='429','rate limit'); }
$db->exec('UPDATE action_attempts SET window_started=0');atomicActionLimit($db,'test',2,60);
$_SERVER['REMOTE_ADDR']='192.0.2.1';$_SERVER['HTTP_X_FORWARDED_FOR']='198.51.100.2';
putenv('MARATON_TRUST_PROXY=1');putenv('MARATON_TRUSTED_PROXIES=192.0.2.3');
check(safeClientIp()==='192.0.2.1','untrusted proxy');
putenv('MARATON_TRUSTED_PROXIES=192.0.2.1');check(safeClientIp()==='198.51.100.2','trusted proxy');
$_SERVER['HTTP_X_FORWARDED_FOR']='198.51.100.2, 198.51.100.3';check(safeClientIp()==='192.0.2.1','ambiguous header');
$db->exec('CREATE TABLE saved_shows(user_id INTEGER,show_id INTEGER,payload TEXT); CREATE TABLE show_tracking(user_id INTEGER,show_id INTEGER); CREATE TABLE watched_episodes(user_id INTEGER)');
$db->exec("INSERT INTO saved_shows VALUES(1,1,'{\"id\":1}')");
$_GET['action']='track';
enforceWriteBudget($db,1,['showId'=>1,'show'=>['id'=>1,'title'=>'Existing']]);
try { enforceWriteBudget($db,1,['showId'=>2,'show'=>['id'=>2,'title'=>str_repeat('x',524289)]]);throw new LogicException('Oversized title accepted'); } catch(RuntimeException $e){check($e->getMessage()==='413','payload limit');}
check((int)$db->query('SELECT COUNT(*) FROM saved_shows')->fetchColumn()===1,'existing data preserved');
echo "Security guards OK; existing records preserved.\n";
