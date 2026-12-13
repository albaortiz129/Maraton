<?php
require __DIR__.'/../admin.php';
function out(array $value,int $code=200):never{throw new RuntimeException((string)$code);}
function userId():int{return 2;}
$db=new PDO('sqlite::memory:');
$db->exec("CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT, suspended INTEGER DEFAULT 0);
 INSERT INTO users(id,username) VALUES(1,'mooncat'),(2,'other')");
putenv('MARATON_ADMIN_USER_ID');
if(isAccountAdmin($db,1))throw new LogicException('Default access');
putenv('MARATON_ADMIN_USER_ID=1');
if(!isAccountAdmin($db,1)||isAccountAdmin($db,2))throw new LogicException('Admin isolation');
$db->exec("UPDATE users SET suspended=1 WHERE id=1");
if(isAccountAdmin($db,1))throw new LogicException('Suspended owner');
$db->exec("UPDATE users SET suspended=0,username='other' WHERE id=1; UPDATE users SET username='mooncat' WHERE id=2");
if(isAccountAdmin($db,1)||isAccountAdmin($db,2))throw new LogicException('Reused identity');
putenv('MARATON_ADMIN_USER_ID=2');
if(isAccountAdmin($db,2))throw new LogicException('Reassigned owner');
putenv('MARATON_ADMIN_USER_ID=1');
try{serveAdminAccounts(new PDO('sqlite::memory:'));throw new LogicException('Unauthorized access');}catch(RuntimeException $e){if($e->getMessage()!=='403')throw $e;}
foreach(['=1+1','+CMD','-1','@SUM(A1)','  =1',"\t=1"] as $value){if(!str_starts_with(csvSafeCell($value),"'"))throw new LogicException('Formula injection');}
if(csvSafeCell('Alba')!=='Alba')throw new LogicException('Normal value modified');
echo "Admin access denied by default, account isolation and CSV safety OK\n";
