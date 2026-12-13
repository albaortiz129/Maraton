<?php
declare(strict_types=1);
function isAccountAdmin(PDO $db,int $uid):bool {
    $configured=trim((string)getenv('MARATON_ADMIN_USER_ID'));
    // The deployment setting can disable access, but cannot delegate ownership.
    if($configured!=='1'||$uid!==1)return false;
    return (bool)$db->query("SELECT 1 FROM users WHERE id=1 AND username='mooncat' COLLATE NOCASE AND suspended=0")->fetchColumn();
}
function csvSafeCell(string $value):string {
    // Prevent spreadsheet formula execution, including leading whitespace.
    return preg_match('/^[\s\x00-\x1f]*[=+@-]/u',$value)||preg_match('/^[\t\r\n]/',$value)?"'".$value:$value;
}
function manageAccount(PDO $db):never {
    $admin=userId();
    if(!isAccountAdmin($db,$admin))out(['error'=>'Acceso reservado a administración'],403);
    if($_SERVER['REQUEST_METHOD']!=='POST')out(['error'=>'Método no permitido'],405);
    requireCsrf();
    consumeActionLimit($db,'admin-manage:'.$admin,10,900);
    $input=body();
    $id=$input['id']??null;$operation=$input['operation']??null;
    if(!is_int($id)||$id<1||$id===$admin||!in_array($operation,['remove','revoke','suspend','restore'],true))
        out(['error'=>'Acción no permitida'],422);
    $name=$input['confirmation']??null;$password=$input['password']??null;
    if(!is_string($name)||!is_string($password)||strlen($password)>1024)
        out(['error'=>'Revisa la confirmación'],422);
    $q=$db->prepare('SELECT password FROM users WHERE id=? AND auth_version=?');
    $q->execute([$admin,$_SESSION['auth_version']]);$hash=$q->fetchColumn();$q->closeCursor();
    if(!$hash||!password_verify($password,$hash))out(['error'=>'La contraseña de administración no es correcta'],422);
    try{
        $db->beginTransaction();
        $sql=$operation==='remove'?'DELETE FROM users':'UPDATE users SET auth_version=auth_version+1';
        if($operation==='suspend')$sql.=',suspended=1';
        if($operation==='restore')$sql.=',suspended=0';
        $guard=match($operation){'suspend'=>' AND suspended=0','restore'=>' AND suspended=1',default=>''};
        $q=$db->prepare($sql.' WHERE id=? AND username COLLATE BINARY=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND auth_version=?)'.$guard);
        $q->execute([$id,$name,$admin,$_SESSION['auth_version']]);
        if($q->rowCount()!==1){$db->rollBack();out(['error'=>'Comprueba el usuario exacto y actualiza la lista.'],409);}
        if($operation==='remove')$db->prepare('INSERT INTO retired_account_ids(id) VALUES(?)')->execute([$id]);
        $db->prepare('INSERT INTO admin_events(actor,target,operation,created_at) VALUES(?,?,?,?)')->execute([$admin,$id,$operation,gmdate('c')]);
        $db->commit();
    }catch(Throwable $e){
        if($db->inTransaction())$db->rollBack();
        out(['error'=>'No se pudo completar la acción.'],500);
    }
    out(['ok'=>true]);
}
function serveAdminAccounts(PDO $db):never {
    $uid=userId();
    if(!isAccountAdmin($db,$uid))out(['error'=>'Acceso reservado a administración'],403);
    if($_SERVER['REQUEST_METHOD']!=='GET')out(['error'=>'Método no permitido'],405);
    requireCsrf();consumeActionLimit($db,'admin-accounts:'.$uid,30,60);
    $search=mb_substr(trim((string)($_GET['q']??'')),0,100);
    $recent=($_GET['recent']??'')==='1';
    $where=' WHERE 1=1';$params=[];
    if($search!==''){$where.=' AND (instr(lower(username),lower(?))>0 OR instr(lower(name),lower(?))>0 OR instr(lower(COALESCE(email,\'\')),lower(?))>0)';$params=[$search,$search,$search];}
    $access=$_GET['access']??'';
    if($access==='suspended')$where.=' AND suspended=1';
    if($access==='enabled')$where.=' AND suspended=0';
    if($recent){$where.=' AND created_at>=?';$params[]=gmdate('c',time()-30*86400);}
    $order=($_GET['sort']??'')==='oldest'?'ASC':'DESC';
    if(($_GET['format']??'')==='csv'){
        header('Content-Type: text/csv; charset=utf-8');
        header('Content-Disposition: attachment; filename="maraton-cuentas.csv"');
        $stream=fopen('php://output','wb');fwrite($stream,"\xEF\xBB\xBF");
        fputcsv($stream,['ID','Nombre','Usuario','Correo','Fecha de registro','Suspendida (1 = sí)'],';','"','');
        $q=$db->prepare('SELECT id,name,username,COALESCE(email,\'\') AS email,created_at,suspended FROM users'.$where.' ORDER BY id '.$order);$q->execute($params);
        while($row=$q->fetch(PDO::FETCH_NUM))fputcsv($stream,array_map(fn($cell)=>csvSafeCell((string)$cell),$row),';','"','');
        fclose($stream);exit;
    }
    $page=max(1,min(100000,(int)($_GET['page']??1)));$limit=50;
    $count=$db->prepare('SELECT COUNT(*) FROM users'.$where);$count->execute($params);$total=(int)$count->fetchColumn();
    $summary=$db->query("SELECT COUNT(*) AS accounts,SUM(CASE WHEN email IS NOT NULL AND email<>'' THEN 1 ELSE 0 END) AS withEmail FROM users")->fetch(PDO::FETCH_ASSOC);
    $new=$db->prepare('SELECT COUNT(*) FROM users WHERE created_at>=?');$new->execute([gmdate('c',time()-30*86400)]);$summary['last30Days']=(int)$new->fetchColumn();
    $summary['suspended']=(int)$db->query('SELECT COUNT(*) FROM users WHERE suspended=1')->fetchColumn();
    $summary['events']=$db->query('SELECT actor,target,operation,created_at FROM admin_events ORDER BY id DESC LIMIT 20')->fetchAll(PDO::FETCH_ASSOC);
    $summary['blockedSessions']=0;
    $blocks=$db->query("SELECT attempts,window_started FROM action_attempts WHERE client_key GLOB 'signup-fail:*' AND window_started>strftime('%s','now')-900");
    foreach($blocks as $block)if((int)$block['window_started']+registrationDelay((int)$block['attempts'])>time())$summary['blockedSessions']++;
    $summary['burstSeconds']=max(0,(int)$db->query("SELECT window_started FROM action_attempts WHERE client_key='signup-burst' AND attempts>=30")->fetchColumn()+60-time());
    $pages=max(1,(int)ceil($total/$limit));$page=min($page,$pages);
    $q=$db->prepare('SELECT id,name,username,COALESCE(email,\'\') AS email,created_at,suspended FROM users'.$where.' ORDER BY id '.$order.' LIMIT ? OFFSET ?');
    foreach($params as $i=>$value)$q->bindValue($i+1,$value);
    $q->bindValue(count($params)+1,$limit,PDO::PARAM_INT);$q->bindValue(count($params)+2,($page-1)*$limit,PDO::PARAM_INT);$q->execute();
    out(['users'=>$q->fetchAll(PDO::FETCH_ASSOC),'summary'=>$summary,'total'=>$total,'page'=>$page,'pages'=>$pages]);
}
