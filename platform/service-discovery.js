(function(root){
 const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase().replace(/\s+/g,' ').trim();
 const matches=(text,query)=>{
   const target=normalize(text).replace(/([\u1100-\u11ff])\s+(?=[\u1100-\u11ff])/g,'$1');
   return normalize(query).split(' ').filter(Boolean).every(term=>target.includes(term));
 };
 const recovery=(visible,all,hidden)=>visible?'':hidden?'pending':all?'all':'clear';
 // One row may be relevant to several goals. Order is the suggested first step.
 const goals={
   moveIn:['move','clean','network','interior','ac','repair'],
   holiday:['trip','airport','stay','wellness','jet'],
   hosting:['supply','clean','ac','interior','repair','commerce'],
   gifts:['gift','supply']
 };
 const aliases={
   move:'용달 포장이사 원룸이사 이삿짐',clean:'입주청소 이사청소 대청소',
   network:'와이파이 공유기 wifi',interior:'리모델링 집꾸미기 도배',
   ac:'에어컨세척 냉방기',airport:'공항픽업 공항택시 픽업 샌딩',
   stay:'호텔예약 숙박예약',trip:'여행일정 해외여행 자유여행 항공편',
   supply:'단체주문 대량구매 대량주문 업소용 펜션 모텔 납품 견적 답례품 bulk',
   gift:'호텔수건 호텔타월 집들이선물 기념일 답례품 타올',wellness:'힐링 휴식'
 };
 function goalKeys(id){
   return Object.prototype.hasOwnProperty.call(goals,id)?goals[id]:[];
 }
 const intentTerms={
   moveIn:['이사 준비','이사 입주','입주 준비','moving in','move in'],
   holiday:['여행 준비','여행 계획','plan a trip','trip planning'],
   hosting:['숙소 운영','호텔 운영','펜션 운영','run a stay','hotel management'],
   gifts:['선물 답례','선물 찾기','답례품','gifts']
 };
 function intent(query,labels={}){
   const compact=s=>normalize(s).replace(/[\s·]+/g,'');
   const key=compact(query);
   if(!key)return '';
   return Object.keys(goals).find(id=>[...intentTerms[id],labels[id]].some(label=>compact(label)===key))||'';
 }
 function order(items,goal,locale,byName){
   const keys=goalKeys(goal);
   return items.slice().sort((a,b)=>byName ?
     a.label.localeCompare(b.label,locale)||a.index-b.index :
     Number(a.pending)-Number(b.pending)||keys.indexOf(a.id)-keys.indexOf(b.id)||a.index-b.index);
 }
 const api={normalize,matches,recovery,goals,goalKeys,aliases,intent,order};root.KorualDiscovery=api;
 if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
