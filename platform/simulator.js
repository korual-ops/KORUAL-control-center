function calculate(v) {
  const matched=Math.floor(v.leads*v.match/100);
  const booked=Math.floor(matched*v.convert/100);
  const completed=booked-Math.floor(booked*v.cancel/100);
  const gmv=completed*v.price;
  const revenue=Math.round(gmv*v.fee/100);
  const variable=completed*v.cost;
  return {matched,booked,completed,gmv,revenue,variable,profit:revenue-variable-v.fixed};
}
const presets={
life:{leads:1000,match:80,convert:25,cancel:10,price:300000,fee:10,cost:5000,fixed:1000000},
travel:{leads:2000,match:70,convert:15,cancel:8,price:650000,fee:5,cost:4000,fixed:1500000},
commerce:{leads:1500,match:90,convert:20,cancel:5,price:35000,fee:100,cost:20000,fixed:500000}
};
const fields=[
['leads','월 요청 수',0,10000,100,'건'],['match','매칭 성공률',0,100,1,'%'],['convert','매칭 후 예약·구매 전환율',0,100,1,'%'],['cancel','예약·구매 취소율',0,100,1,'%'],['price','거래당 결제금액',0,2000000,5000,'원'],['fee','플랫폼 매출 인식 비율',0,100,1,'%'],['cost','완료 거래당 변동비',0,100000,1000,'원'],['fixed','월 고정비',0,10000000,50000,'원']];
const $=id=>document.getElementById(id), number=n=>n.toLocaleString('ko-KR'), won=n=>number(n)+'원';
let values={...presets.life}, stage=0, timer=null;
const names=['요청','매칭','예약·구매','완료','정산'];
const notes=['고객 요청을 접수하는 단계입니다.','조건에 맞는 후보를 확보한 단계입니다.','후보 중 예약·구매로 전환된 건수를 계산합니다.','취소를 제외한 완료 거래를 계산합니다.','플랫폼 매출과 입력한 비용을 정산합니다.'];
function buildFields(){
  $('fields').replaceChildren();
  for(const [key,label,min,max,step,unit] of fields){
    const wrap=document.createElement('div');wrap.className='field';
    const l=document.createElement('label');l.htmlFor='input-'+key;l.append(document.createTextNode(label));
    const out=document.createElement('output');out.id='output-'+key;out.htmlFor='input-'+key;l.append(out);
    const input=document.createElement('input');input.id='input-'+key;input.type='range';input.min=min;input.max=max;input.step=step;input.value=values[key];
    input.addEventListener('input',()=>{values[key]=Number(input.value);stop();stage=0;render()});
    wrap.append(l,input);$('fields').append(wrap);
  }
}
function stop(){if(timer!==null){clearInterval(timer);timer=null}}
function advance(){if(stage<5){stage++;render()}if(stage===5){stop();render()}}
function render(){
  const r=calculate(values);
  for(const [key,,,,,unit] of fields)$('output-'+key).textContent=number(values[key])+unit;
  const amounts=[number(values.leads)+'건',number(r.matched)+'건',number(r.booked)+'건',number(r.completed)+'건',won(r.revenue)];
  $('diagram').replaceChildren();
  names.forEach((name,i)=>{
    const node=document.createElement('div');node.className='node'+(stage>i+1?' done':stage===i+1?' active':'');
    const orb=document.createElement('div');orb.className='orb';orb.textContent=stage>i+1?'✓':String(i+1).padStart(2,'0');
    const b=document.createElement('b');b.textContent=name;const s=document.createElement('small');s.textContent=stage>i?amounts[i]:'대기';
    node.append(orb,b,s);$('diagram').append(node);
  });
  $('stageLabel').textContent=stage===0?'대기 / 0':names[stage-1]+' / '+stage;
  $('stageText').textContent=stage===0?'운영 조건을 설정하고 시뮬레이션을 시작하세요.':notes[stage-1];
  $('progress').style.width=(stage*20)+'%';$('progress').parentElement.setAttribute('aria-valuenow',String(stage));
  $('next').disabled=stage===5||timer!==null;$('run').disabled=stage===5||timer!==null;
  $('completed').textContent=number(r.completed)+'건';$('gmv').textContent=won(r.gmv);$('revenue').textContent=won(r.revenue);$('profit').textContent=won(r.profit);
  $('profit').className=r.profit<0?'loss':'gain';
  $('formula').textContent='매출 '+won(r.revenue)+' − 변동비 '+won(r.variable)+' − 고정비 '+won(values.fixed)+' = '+won(r.profit)+' (가정 기반 예상치)';
  $('events').replaceChildren();
  if(stage===0){const li=document.createElement('li');li.textContent='아직 실행된 단계가 없습니다.';$('events').append(li)}
  else for(let i=0;i<stage;i++){const li=document.createElement('li'),b=document.createElement('b');b.textContent=String(i+1).padStart(2,'0');li.append(b,document.createTextNode(names[i]+' · '+amounts[i]));$('events').append(li)}
}
$('scenario').addEventListener('change',()=>{stop();stage=0;values={...presets[$('scenario').value]};buildFields();render()});
$('next').addEventListener('click',advance);
$('run').addEventListener('click',()=>{if(timer!==null||stage===5)return;timer=setInterval(advance,700);advance()});
$('reset').addEventListener('click',()=>{stop();stage=0;values={...presets[$('scenario').value]};buildFields();render()});
buildFields();render();
