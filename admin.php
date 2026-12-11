<?php
declare(strict_types=1);
function isAccountAdmin(int $uid):bool {
    $configured=trim((string)getenv('MARATON_ADMIN_USER_ID'));
    return preg_match('/^[1-9][0-9]*$/D',$configured)===1&&(string)$uid===$configured;
}
function csvSafeCell(string $value):string {
    // Prevent spreadsheet formula execution, including leading whitespace.
    return preg_match('/^[\s\x00-\x1f]*[=+@-]/u',$value)||preg_match('/^[\t\r\n]/',$value)?"'".$value:$value;
}
function serveAdminAccounts(PDO $db):never {
    $uid=userId();
    if(!isAccountAdmin($uid))out(['error'=>'Acceso reservado a administración'],403);
    if($_SERVER['REQUEST_METHOD']!=='GET')out(['error'=>'Método no permitido'],405);
    requireCsrf();consumeActionLimit($db,'admin-accounts:'.$uid,30,60);
    if(($_GET['format']??'')==='csv'){
        header('Content-Type: text/csv; charset=utf-8');
        header('Content-Disposition: attachment; filename="maraton-cuentas.csv"');
        $stream=fopen('php://output','wb');fwrite($stream,"\xEF\xBB\xBF");
        fputcsv($stream,['ID','Nombre','Usuario','Correo','Fecha de registro'],';','"','');
        $q=$db->query('SELECT id,name,username,COALESCE(email,\'\') AS email,created_at FROM users ORDER BY id');
        while($row=$q->fetch(PDO::FETCH_NUM))fputcsv($stream,array_map(fn($cell)=>csvSafeCell((string)$cell),$row),';','"','');
        fclose($stream);exit;
    }
    $page=max(1,min(100000,(int)($_GET['page']??1)));$limit=50;
    $total=(int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn();
    $q=$db->prepare('SELECT id,name,username,COALESCE(email,\'\') AS email,created_at FROM users ORDER BY id LIMIT ? OFFSET ?');
    $q->bindValue(1,$limit,PDO::PARAM_INT);$q->bindValue(2,($page-1)*$limit,PDO::PARAM_INT);$q->execute();
    out(['users'=>$q->fetchAll(PDO::FETCH_ASSOC),'total'=>$total,'page'=>$page,'pages'=>max(1,(int)ceil($total/$limit))]);
}
