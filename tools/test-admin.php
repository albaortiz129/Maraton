<?php
require __DIR__.'/../admin.php';
function out(array $value,int $code=200):never{throw new RuntimeException((string)$code);}
function userId():int{return 2;}
putenv('MARATON_ADMIN_USER_ID');
if(isAccountAdmin(1))throw new LogicException('Default access');
putenv('MARATON_ADMIN_USER_ID=1');
if(!isAccountAdmin(1)||isAccountAdmin(2))throw new LogicException('Admin isolation');
try{serveAdminAccounts(new PDO('sqlite::memory:'));throw new LogicException('Unauthorized access');}catch(RuntimeException $e){if($e->getMessage()!=='403')throw $e;}
foreach(['=1+1','+CMD','-1','@SUM(A1)','  =1',"\t=1"] as $value){if(!str_starts_with(csvSafeCell($value),"'"))throw new LogicException('Formula injection');}
if(csvSafeCell('Alba')!=='Alba')throw new LogicException('Normal value modified');
echo "Admin access denied by default, account isolation and CSV safety OK\n";
