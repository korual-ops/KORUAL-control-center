(function(root){
 const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase().replace(/\s+/g,' ').trim();
 const matches=(text,query)=>{
   const target=normalize(text).replace(/([\u1100-\u11ff])\s+(?=[\u1100-\u11ff])/g,'$1');
   return normalize(query).split(' ').filter(Boolean).every(term=>target.includes(term));
 };
 const recovery=(visible,all,hidden)=>visible?'':hidden?'pending':all?'all':'clear';
 const api={normalize,matches,recovery};root.KorualDiscovery=api;
 if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
