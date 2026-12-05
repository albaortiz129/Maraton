const fs = require('fs');
const vm = require('vm');

const source = fs.readFileSync('app.js', 'utf8');
const start = source.indexOf('const cleanSearchText');
const end = source.indexOf('async function searchTmdb');

if (start < 0 || end < 0 || end <= start) {
  throw new Error('No se encontraron las funciones de búsqueda.');
}

const context = {};
vm.runInNewContext(`${source.slice(start, end)};result=fallbackSearchQueries('Cuatro manos, dos sonatas')`, context);

if (!Array.from(context.result).includes('Four Hands, Two Sonatas')) {
  throw new Error('La búsqueda española no incluye el título internacional.');
}

const searchEnd = source.indexOf('function manualSearchAction');
const calls = [];
const searchContext = {
  SHOWS: [{id:123, name:'Hotaru no Yomeiri',poster:'https://image.tmdb.org/t/p/w500/cached.jpg'}],
  tmdb: async path => {
    calls.push(path);
    if(path.includes('Hotaru%20no%20Yomeiri'))return {results:[{id:123,name:'Hotaru no Yomeiri'}]};
    if (path.includes('Four%20Hands%2C%20Two%20Sonatas')) {
      return { results: [{ id: 99, media_type: 'tv', name: 'Cuatro manos, dos sonatas' }] };
    }
    return { results: Array.from({ length: 10 }, (_, index) => ({ id: index + 1, media_type: 'movie' })) };
  },
  fromTmdb: item => item,
  enrichMissingPosters: async items => items,
  storeShows: () => {}
};

vm.runInNewContext(source.slice(start, searchEnd), searchContext);

(async () => {
  const results = await searchContext.searchTmdb('Cuatro manos, dos sonatas');
  if (!calls.some(path => path.includes('Four%20Hands%2C%20Two%20Sonatas'))) {
    throw new Error('El alias internacional no se consultó.');
  }
  if (results[0]?.id !== 99) {
    throw new Error('El resultado del alias internacional no tiene prioridad.');
  }
  const anime=await searchContext.searchTmdb('la boda de las luciernagas');
  if(!anime.some(item=>item.id===123))throw new Error('No se consultó el título original del anime');
  if(!anime.find(item=>item.id===123)?.poster)throw new Error('Se perdió la portada conocida');
  if(!calls.some(path=>path.startsWith('/search/movie?'))||!calls.some(path=>path.startsWith('/search/tv?')))throw new Error('No se consultan ambos catálogos');
  searchContext.tmdb=async path=>{if(path.startsWith('/search/tv?'))throw new Error('Temporary failure');return {results:[{id:456,title:'Película encontrada'}]}};
  const partial=await searchContext.searchTmdb('Película encontrada');
  if(!partial.some(item=>item.id===456))throw new Error('Un fallo parcial no debe borrar todos los resultados');
  console.log('search_alias_tests=ok');
})().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
