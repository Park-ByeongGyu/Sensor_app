const sp=span;
// 진행률 바 한 줄 갱신 (다시 만들지 않아 움직임이 끊기지 않음)
function bar(box,i,p){let r=box.children[i];if(!r){r=document.createElement('div');r.innerHTML='<span></span><div class="t" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><span class="r"></span>';box.append(r)}
 const known=p.done||p.all>0,v=p.done?100:p.all?Math.floor(p.now/p.all*100):0,t=r.children[1];r.className='ph'+(p.done?' done':known?'':' idle');
 r.children[0].textContent=p.name;t.setAttribute('aria-label',p.name);if(known)t.setAttribute('aria-valuenow',v);else t.removeAttribute('aria-valuenow');t.firstChild.style.width=known?v+'%':'';
 r.children[2].textContent=p.done?sp(p.sec):(p.all?`${v}% (${p.now.toLocaleString()}/${p.all.toLocaleString()}${p.unit||''}), `:'')+`${sp(p.sec)} 지남`+(p.left!=null?`, 약 ${sp(Math.max(1,p.left))} 남음`:'')}

const $=i=>document.getElementById(i);let data=null,pool=null,last=null,frame=null,gset=null;
const err=m=>{$('err').hidden=!m;$('err').textContent=m||''},nf=x=>x.toLocaleString();
const say=(t,k='')=>{const d=document.createElement('div');d.textContent=t;d.className=k;$('log').append(d);$('log').scrollTop=1e9;lines.push(t)};let lines=[];
if(location.protocol==='file:')err('이 파일을 직접 열면 작동하지 않습니다. 인터넷 주소(GitHub Pages 링크)로 여세요.');
else if(typeof DecompressionStream==='undefined')err('브라우저가 오래되어 쓸 수 없습니다. 최신 크롬이나 엣지로 여세요.');
$('b1').onclick=()=>$('f1').click();$('b2').onclick=()=>$('f2').click();
const chosen=async e=>{const L=[...e.target.files];e.target.value='';if(!L.length)return;err('');try{data=await collect(L);const n=data.items.length;$('info').textContent=n?`${data.root}: 파일 ${nf(n)}개를 찾았습니다.`+(data.xls?` 옛 엑셀(.xls) ${nf(data.xls)}개는 읽지 못해 뺍니다.`:''):'엑셀이나 CSV 파일이 없습니다.'+(data.xls?' 옛 엑셀(.xls)은 .xlsx로 저장해서 넣으세요.':'');$('go').disabled=$('gonly').disabled=!n}catch(x){err(x.message)}};
$('f1').onchange=$('f2').onchange=chosen;
const num=(id,label,def)=>{const s=$(id).value.trim();if(!s)return def;const v=+s;if(!Number.isFinite(v))throw Error(`'${label}'에 숫자를 넣으세요: ${s}`);return v};
async function start(zip){err('');let opt;try{
 opt={zip,doFill:zip&&$('o1').checked,gap:zip&&$('o2').checked,decimals:num('dec','소수점 자리수',2),doMin:num('min','고장 기준값',0),doMax:num('max','비정상 상한값',null),extra:$('ext').value.split(/[,\s]+/).filter(Boolean).map(x=>{if(!Number.isFinite(+x))throw Error('추가로 고장으로 볼 숫자를 확인하세요: '+x);return+x}),doCol:$('col').value.trim(),cap:+$('cap').value};
 if(!Number.isInteger(opt.decimals)||opt.decimals<0||opt.decimals>6)throw Error('소수점 자리수는 0~6 사이로 넣으세요.')}catch(e){return err(e.message)}
 const T0=performance.now(),ph=[];let cur=null;const now=()=>(performance.now()-T0)/1e3;
 const ui={phase(name,all){if(cur){cur.done=true;cur.sec=now()-cur.t}cur={name,all,now:0,t:now(),sec:0,done:false};ph.push(cur)},tick(n,all){cur.now=n;if(all!=null)cur.all=all},say};
 const paint=()=>{ph.forEach((p,i)=>{if(!p.done){p.sec=now()-p.t;p.left=p.all&&p.sec>2&&p.now>=Math.max(1,p.all*.02)?p.sec/p.now*(p.all-p.now):null}bar($('bars'),i,p)});$('st').textContent=`실행 중, 전체 ${span(now())} 지남`};
 $('bars').replaceChildren();$('log').replaceChildren();lines=[];last=gset=null;$('res').hidden=true;$('lg').hidden=false;$('go').disabled=$('gonly').disabled=$('b1').disabled=$('b2').disabled=true;$('stop').hidden=false;const tm=setInterval(paint,300);let ok=false;
 try{pool=new Pool(Math.max(1,Math.min(8,navigator.hardwareConcurrency||4)));const r=await process(data,opt,ui,pool);ui.phase('마무리',0);
  for(const [f,m] of r.failed)say(`처리 못 함 ${f}: ${m}`,'warn');
  if(zip){const d=new Date(),z=n=>String(n).padStart(2,'0');r.title=`${r.root}_처리결과_${d.getFullYear()}${z(d.getMonth()+1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
   say(`설정: DO 채우기 ${opt.doFill?'켬':'끔'}, 빈 파일 채우기 ${opt.gap?'켬':'끔'}, 소수점 ${opt.decimals}, DO 고장 기준 ${opt.doMin} 이하, 상한 ${opt.doMax??'없음'}, 추가 고장 숫자 ${opt.extra.join(' ')||'없음'}, 학습 ${nf(opt.cap)}행까지`);
   const lg=await C.pack(new TextEncoder().encode('\ufeff'+lines.join('\r\n')));r.zip=makeZipSafe([...r.files,{name:'실행기록.txt',...lg}],r.title);r.files=null}
  last=r;ok=true}catch(e){err(e.message)}
 clearInterval(tm);if(cur){cur.done=true;cur.sec=now()-cur.t}paint();$('st').textContent=ok?`전체 ${span(now())} 걸림`:'';pool?.kill('중지했습니다.');pool=null;$('go').disabled=$('gonly').disabled=$('b1').disabled=$('b2').disabled=false;$('stop').hidden=true;
 if(ok)zip?show():openGraph()}
const makeZipSafe=(f,t)=>C.makeZip(f.map(x=>({...x,name:t+'/'+x.name})));
$('go').onclick=()=>start(true);$('gonly').onclick=()=>start(false);$('stop').onclick=()=>pool?.kill('중지했습니다.');
function show(){const f=last.rows,n=k=>f.reduce((a,x)=>a+x[k],0),F=Object.entries(last.faults);$('res').hidden=false;
 $('sum').textContent=`파일 ${nf(f.length)}개, ${nf(n('rows'))}행. DO를 채운 행 ${nf(n('do'))}개, 새로 생성한 행 ${nf(n('gen'))}개.`+(F.length?` 고장값으로 뺀 센서: ${F.map(([k,v])=>`${k} ${nf(v)}행`).join(', ')}.`:'')+(last.failed.length?` 처리하지 못한 파일 ${nf(last.failed.length)}개는 실행 기록에 있습니다.`:'');
 $('met').replaceChildren();if(last.metrics){const m=last.metrics,p=document.createElement('p'),w=m.r2<=0||m.mae>=m.base;p.className=w?'msg est':'sub';p.style.marginTop='14px';p.textContent=`DO 예측 검증: 평균오차 ${m.mae}, 평균값으로만 채웠을 때 ${m.base}, R² ${m.r2}.`+(w?' 예측이 단순 평균보다 나을 게 없으니 이 DO값은 그대로 쓰지 마세요.':'');$('met').append(p)}
 $('tb').replaceChildren(...f.slice(0,500).map(x=>{const r=document.createElement('tr');[x.name,nf(x.rows),nf(x.do),nf(x.gen),nf(x.bad)].forEach((v,i)=>{const t=document.createElement('td');t.textContent=v;if(i>1&&v!=='0')t.className='e';r.append(t)});return r}));if(f.length>500){const r=document.createElement('tr'),t=document.createElement('td');t.colSpan=5;t.textContent=`앞의 500개만 보여 줍니다. 전체 ${nf(f.length)}개는 zip에 들어 있습니다.`;r.append(t);$('tb').append(r)}}
$('dl').onclick=()=>{const a=document.createElement('a'),u=URL.createObjectURL(last.zip);a.href=u;a.download=last.title+'.zip';a.click();setTimeout(()=>URL.revokeObjectURL(u),6e4)};
$('gr').onclick=()=>openGraph();
window.graphApi=async b=>{await new Promise(r=>setTimeout(r));gset||=C.groups(last.tables);if(!gset.size)throw Error('그래프로 그릴 데이터가 없습니다. 시간 컬럼과 숫자 컬럼이 있어야 합니다.');const g=gset.has(b.group)?b.group:gset.keys().next().value;
 return{...C.analyze(gset.get(g),b),path:last.title||last.root,groups:[...gset.keys()],group:g,skipped:last.tables.filter(t=>!t.time||!Object.keys(t.cols).length).map(t=>t.rel)}};
function openGraph(){frame?.remove();frame=document.createElement('iframe');frame.title='그래프';frame.src='graph.html';document.body.append(frame);document.querySelector('main').inert=true}
window.closeGraph=()=>{frame?.remove();frame=null;document.querySelector('main').inert=false};
addEventListener('beforeunload',e=>{if(pool||last?.zip)e.preventDefault()});
