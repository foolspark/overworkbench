// 沙箱裡開（沒有 allow-same-origin）讀 localStorage 會丟例外，記不住選擇就算了、不能讓整支 JS 停掉
const store={get:k=>{try{return localStorage.getItem(k)}catch(e){return null}},set:(k,v)=>{try{localStorage.setItem(k,v)}catch(e){}}};
const root=document.documentElement;root.dataset.theme=store.get('cc-report-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
function toggleTheme(){root.dataset.theme=root.dataset.theme==='dark'?'light':'dark';store.set('cc-report-theme',root.dataset.theme)}
const $=(q,e=document)=>e.querySelector(q),$$=(q,e=document)=>[...e.querySelectorAll(q)];
const F={verdict:'all',kind:'all',type:'all',slice:null,ac:null,q:''};
const VL={pass:'符合',manual:'待實測',na:'不適用',todo:'開發中',fail:'不符合'};
// 判定一律以卡片的 v-* class 為準（手改卡片時只需改 class 與判定文字）
const vOf=c=>(c.className.match(/\bv-(pass|manual|na|todo|fail)\b/)||[])[1]||'';
const val=(c,f)=>f==='verdict'?vOf(c):c.dataset[f];
const norm=t=>t.replace(/\s/g,'').toLowerCase();
// 網址 hash、搜尋字、卡片文字都可能帶 HTML 字元，組進 innerHTML 前一律跳脫
const esc=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
function match(c,ex){const q=norm(F.q);
  if(ex!=='slice'&&F.slice&&c.dataset.slice!==F.slice)return false;
  for(const f of ['verdict','kind','type'])if(ex!==f&&F[f]!=='all'&&val(c,f)!==F[f])return false;
  if(q&&!norm(c.textContent).includes(q))return false;return true}
function showTab(t){$$('.tab').forEach(b=>b.classList.toggle('on',b.dataset.tab===t));$$('.page').forEach(p=>p.classList.toggle('on',p.id==='p-'+t));}
function setHash(h){history.replaceState(null,'',h?'#'+h:location.pathname)}
function apply(){
  const cards=$$('.card.ac');let n=0;const vis={};
  cards.forEach(c=>{const k=F.ac?c.id===F.ac:match(c,null);c.style.display=k?'':'none';if(k){n++;vis[c.dataset.slice]=1}});
  $$('h3.sh').forEach(h=>h.style.display=vis[h.dataset.slice]?'':'none');
  // 篩選鈕的數字＝在其他篩選條件不變下、選這顆會剩幾條
  $$('[data-f]').forEach(b=>{const f=b.dataset.f,v=b.dataset.v;
    const k=cards.filter(c=>match(c,f)&&(v==='all'||val(c,f)===v)).length;
    b.textContent=b.dataset.l+' '+k;b.classList.toggle('zero',!k);b.classList.toggle('on',F[f]===v)});
  $$('.acl').forEach(a=>a.classList.toggle('sel',a.dataset.ac===F.ac));
  $$('.sl').forEach(a=>a.classList.toggle('sel',!F.ac&&a.closest('.sg').dataset.slice===F.slice));
  $('.all').classList.toggle('sel',!F.ac&&!F.slice);
  const parts=[];
  if(F.ac){const c=document.getElementById(F.ac);parts.push('單看 <b>'+esc(F.ac)+'</b>（'+esc(c.dataset.slice)+'）');}
  else{if(F.slice)parts.push('切片 <b>'+esc(F.slice)+'</b> '+esc($('.sg[data-slice="'+F.slice+'"] .sl').title||''));
    if(F.verdict!=='all')parts.push('判定：'+esc(VL[F.verdict]));
    if(F.kind!=='all')parts.push('方式：'+esc($('[data-f=kind][data-v="'+F.kind+'"]').dataset.l));
    if(F.type!=='all')parts.push('類型：'+esc(F.type));if(F.q.trim())parts.push('搜尋「'+esc(F.q)+'」');}
  const clr='<button class="btn" onclick="clearAll()">清除篩選</button>';
  $('#crumb').innerHTML='目前顯示 '+n+' 條'+(parts.length?'｜'+parts.join('｜')+clr:'｜全部驗收條件');
  $('#none').innerHTML='沒有符合條件的驗收條件（多個篩選是同時套用的）'+clr;$('#none').style.display=n?'none':'block';
  $('#cnt-acs').textContent=n;
}
function clearAll(){Object.assign(F,{verdict:'all',kind:'all',type:'all',slice:null,ac:null,q:''});$('#q').value='';apply();setHash('tab=acs')}
function goVerdict(v){clearAll();F.verdict=v;showTab('acs');apply();scrollTo({top:0})}
function openSlice(s){showTab('acs');F.slice=s;F.ac=null;const g=$('.sg[data-slice="'+s+'"]');if(g){g.open=true;g.scrollIntoView({block:'nearest'})}apply();scrollTo({top:0})}
function openAc(id){const c=document.getElementById(id);if(!c||!c.classList.contains('ac'))return false;showTab('acs');F.ac=id;
  const g=$('.sg[data-slice="'+c.dataset.slice+'"]');g.open=true;$('.acl[data-ac="'+id+'"]').scrollIntoView({block:'nearest'});apply();scrollTo({top:0});c.classList.remove('flash');void c.offsetWidth;c.classList.add('flash');return true}
// 首頁：有成果摘要就先看它，沒有（舊報告、還沒收尾）照舊看總覽
const home=()=>showTab(document.getElementById('p-brief')?'brief':'overview')
function route(){const h=decodeURIComponent(location.hash.slice(1));if(!h)return home();
  const p=Object.fromEntries(h.split('&').map(x=>x.split('=')));
  if(p.ac)return openAc(p.ac);if(p.slice)return openSlice(p.slice);
  if(p.verdict)return goVerdict(p.verdict);
  if(p.tab){showTab(p.tab);if(p.tab==='acs')apply();return}
  if(/^AC[\d.]+$/.test(h)&&openAc(h))return;home()}
function readMode(b){const on=!document.body.classList.contains('read');document.body.classList.toggle('read',on);$$('#p-acs details.x').forEach(d=>d.open=on);b.classList.toggle('on',on)}
function zoom(src){const lb=$('#lb');lb.querySelector('img').src=src;lb.style.display='flex'}
// 側欄圓點、切片標記、總覽色塊、待辦數字都從卡片判定重算，避免和卡片不同步
function syncStatus(){
  const card=id=>document.getElementById(id);
  $$('.acl').forEach(a=>{const c=card(a.dataset.ac);if(c)a.querySelector('.dot').className='dot d-'+vOf(c)});
  $$('.sg').forEach(g=>{const cs=$$('.card.ac[data-slice="'+g.dataset.slice+'"]');
    g.querySelector('.badges').innerHTML=['manual','fail','todo','na'].map(v=>{const k=cs.filter(c=>vOf(c)===v).length;
      return k?'<span class="mini v-'+v+'">'+VL[v]+' '+k+'</span>':''}).join('')});
  $$('.tile').forEach(t=>{let warn=false;t.querySelectorAll('.bar i').forEach(i=>{const id=i.title.split(' ')[0],c=card(id);if(!c)return;
    const v=vOf(c);i.className='d-'+v;i.title=id+' '+VL[v];if(v==='manual'||v==='fail')warn=true});t.classList.toggle('warn',warn)});
  const all=$$('.card.ac'),cnt=v=>all.filter(c=>vOf(c)===v).length,pend=cnt('manual')+cnt('fail'),tn=$('.tab[data-tab=todo] .n');
  tn.textContent=pend;tn.classList.toggle('hot',pend>0);
  const sp=$('#st-pend');if(sp){sp.className='st '+(pend?'wait':'ok');sp.textContent=pend?'剩 '+pend+' 條待實測':'✔ 實測題全部通過'}
  $$('[data-cnt]').forEach(e=>{const [a,b]=e.dataset.cnt.split('-');
    e.textContent=b?all.filter(c=>c.dataset.kind===(a==='auto'?'auto':'manual')&&vOf(c)===b).length:a==='closed'?cnt('pass')+cnt('na'):cnt(a)});
  $$('ul.dev li[data-sl]').forEach(li=>{const sl=li.dataset.sl.split(' '),vs=all.filter(c=>sl.includes(c.dataset.slice)).map(vOf);
    const v=vs.includes('fail')?'fail':vs.includes('manual')?'manual':vs.includes('todo')?'todo':vs.length&&vs.every(x=>x==='na')?'na':'pass';
    li.querySelector('.dot').className='dot d-'+v;const st=li.querySelector('.dst');st.className='dst '+v;st.textContent=VL[v]});
  // 切片標籤一律顯示「S5 切片名」，實測題對照表的切片與狀態從卡片取
  const sname={};$$('h3.sh').forEach(h=>{const t=h.querySelector('a').textContent.split('　');sname[h.dataset.slice]=t[1]||''});
  $$('.card.ac .tag').forEach(t=>{if(/^S\d+$/.test(t.textContent)){t.title='切片 '+t.textContent;t.textContent+=' '+sname[t.textContent]}});
  $$('table.qt tr[data-ac]').forEach(r=>{const c=card(r.dataset.ac);if(!c)return;const v=vOf(c),sl=c.dataset.slice;
    r.querySelector('.qsl').innerHTML='<a href="#slice='+esc(encodeURIComponent(sl))+'">'+esc(sl+' '+sname[sl])+'</a>';
    r.querySelector('.qst').innerHTML='<span class="dst '+v+'">'+VL[v]+'</span>';r.classList.toggle('open',v==='manual'||v==='fail');
    r.onclick=e=>{if(e.target.tagName!=='A'){setHash('ac='+r.dataset.ac);openAc(r.dataset.ac)}}});
  $$('[data-qf]').forEach(b=>b.onclick=()=>{$$('[data-qf]').forEach(x=>x.classList.toggle('on',x===b));
    $$('table.qt tr:not(:first-child)').forEach(r=>r.style.display=b.dataset.qf==='all'||r.classList.contains('open')?'':'none')});
  const PV=[['已結案',null],['不符合','fail'],['待實測','manual'],['不適用','na'],['開發中','todo'],['符合','pass']];
  $$('#p-overview .pill').forEach(p=>{const m=PV.find(([k])=>p.textContent.includes(k));if(m&&m[1]){p.classList.add('go');p.title='點擊只看「'+VL[m[1]]+'」';p.onclick=()=>{setHash('verdict='+m[1]);goVerdict(m[1])}}});
}
addEventListener('hashchange',route);
addEventListener('DOMContentLoaded',()=>{
  const fixH=()=>root.style.setProperty('--hh',($('header').offsetHeight+10)+'px');fixH();addEventListener('resize',fixH);
  $$('.card.ac details').forEach(d=>d.classList.add('x'));
  $$('[data-f]').forEach(b=>b.dataset.l=b.textContent.replace(/\s*\d+$/,''));
  syncStatus();
  $$('.tab').forEach(b=>b.onclick=()=>{showTab(b.dataset.tab);setHash('tab='+b.dataset.tab);if(b.dataset.tab==='acs')apply()});
  $$('[data-f]').forEach(b=>b.onclick=()=>{F[b.dataset.f]=b.dataset.v;F.ac=null;apply()});
  $('#q').oninput=e=>{F.q=e.target.value;F.ac=null;if(F.q)showTab('acs');apply()};
  $('#q').onkeydown=e=>{if(e.key==='Escape'){e.target.value='';F.q='';apply()}};
  $('.all').onclick=e=>{e.preventDefault();clearAll()};
  $$('.sl').forEach(a=>a.onclick=e=>{e.preventDefault();e.stopPropagation();const s=a.closest('.sg').dataset.slice;setHash('slice='+s);openSlice(s)});
  $$('.acl').forEach(a=>a.onclick=e=>{e.preventDefault();setHash('ac='+a.dataset.ac);openAc(a.dataset.ac)});
  $('#expAll').onclick=()=>$$('.sg').forEach(d=>d.open=true);$('#colAll').onclick=()=>$$('.sg').forEach(d=>d.open=false);
  $('#expBad').onclick=()=>$$('.sg').forEach(d=>d.open=!!d.querySelector('.mini'));
  $$('[data-ap]').forEach(b=>{if(b.tagName==='BUTTON')b.onclick=()=>{$$('button[data-ap]').forEach(x=>x.classList.toggle('on',x===b));
    $$('section.ap').forEach(s=>s.style.display=(b.dataset.ap==='all'||s.dataset.ap===b.dataset.ap)?'':'none')}});
  $$('.sg').forEach(d=>d.open=!!d.querySelector('.mini'));
  apply();route();
});
