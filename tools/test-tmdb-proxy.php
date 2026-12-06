<?php
require __DIR__.'/../tmdb.php';
function out(array $value,int $code=200):never{throw new RuntimeException((string)$code);}
foreach(['/search/tv?query=anime&language=es-ES','/tv/123/season/1?language=es-ES','/movie/45/watch/providers','/trending/all/week','/tv/12/images?include_image_language=es,en,null'] as $path){if(!str_contains(tmdbPath($path),'include_adult=false'))throw new LogicException('Missing safety filter');}
foreach(['https://evil.example/','//evil.example/','/account/1','/tv/12?api_key=secret','/tv/12?query[]=bad','/tv/../account'] as $path){try{tmdbPath($path);throw new LogicException('Unsafe path accepted');}catch(RuntimeException $e){if($e->getMessage()!=='422')throw $e;}}
echo "TMDB route allowlist and parameters OK\n";
