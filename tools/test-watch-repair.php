<?php
// Exercise the exact migration and triggers on a disposable, legacy SQLite fixture.
$source=file_get_contents(__DIR__.'/../api.php');
$start=strpos($source,"CREATE TABLE IF NOT EXISTS watch_totals(");
$end=strpos($source,"SQL);",$start);
$db=new PDO('sqlite::memory:');
$db->exec('CREATE TABLE users(id INTEGER PRIMARY KEY);
 CREATE TABLE watched_episodes(user_id INTEGER,show_id INTEGER,season INTEGER,episode INTEGER,PRIMARY KEY(user_id,show_id,season,episode));
 INSERT INTO users VALUES(1);
 INSERT INTO watched_episodes VALUES(1,1,1,1),(1,1,1,2),(1,1,1,3)');
$db->exec(substr($source,$start,$end-$start));
$db->exec('INSERT INTO watch_minutes VALUES(1,1,1,1,21),(1,1,1,2,0),(1,1,1,4,50);
 INSERT INTO watch_totals VALUES(1,999,0)');
$migration=substr($source,strpos($source,'function prepareWatchTime('),strpos($source,'function watchSummary(')-strpos($source,'function prepareWatchTime('));
preg_match_all("~prepare\('([^']+)'\)~",$migration,$queries);
foreach($queries[1] as $sql)$db->prepare($sql)->execute(array_fill(0,substr_count($sql,'?'),1));
if($db->query('SELECT minutes,pending FROM watch_totals')->fetch(PDO::FETCH_NUM)!==[21,2])throw new LogicException('Subtotal');
$db->exec('INSERT INTO watch_minutes VALUES(1,1,1,2,23),(1,1,1,3,44)');
if($db->query('SELECT minutes,pending FROM watch_totals')->fetch(PDO::FETCH_NUM)!==[88,0])throw new LogicException('Repair');
echo "Watch repair OK\n";
