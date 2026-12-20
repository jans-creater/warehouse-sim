const $ = id => document.getElementById(id);
const sample = [[0,107,0],[107,12,1],[12,71,0],[71,108,2],[0,107,0],[108,11,1],
  [11,96,0],[96,119,1],[119,48,2],[48,59,1],[59,0,2],[12,71,0]];
const col=p=>p%12, row=p=>Math.floor(p/12), coord=p=>'('+row(p)+','+col(p)+')';
const x=p=>48+48*col(p), y=p=>48+48*row(p);
const shelf=p=>[1,2,4,5,7,8,10].includes(col(p)) && [1,2,3,6,7,8].includes(row(p));
const distance=(a,b)=>Math.abs(col(a)-col(b))+Math.abs(row(a)-row(b));

// 两种算法共用四邻域和前驱表，A* 按实际距离加曼哈顿距离选点。
function plan(a,b){
  const open=[a], cost={[a]:0}, parent={};
  const score=p=>cost[p]+distance(p,b);
  while(open.length){
    if(astar) open.sort((u,v)=>score(u)-score(v)||distance(u,b)-distance(v,b));
    let p=open.shift();
    if(p===b){
      const result=[p];
      while(p!==a) result.unshift(p=parent[p]);
      return result;
    }
    for(const n of [p-12,p+1,p+12,p-1]){
      if(n<0||n>=120||distance(n,p)!==1||shelf(n)||cost[n]<=cost[p]+1) continue;
      parent[n]=p;
      cost[n]=cost[p]+1;
      if(!open.includes(n)) open.push(n);
    }
  }
  return [];
}
let queue=[], active, car=0, path=[], step=0, completed=0, failures=0, astar=false;
let timer=null, remaining, statusText='待命';
function route(t){
  const pickup=plan(car,t.a), delivery=plan(t.a,t.b);
  return pickup.length&&delivery.length?pickup.concat(delivery.slice(1)):[];
}
function loadSample(){
  if(active||timer) return;
  if((completed||failures)&&queue.length&&!confirm('重新载入将清空本批进度，是否继续？')) return;
  const seen=new Set();
  queue=sample.map(([a,b,k],i)=>({a,b,k,id:'T-'+String(i+1).padStart(3,'0')}))
    .filter(t=>{
      const key=t.a+'-'+t.b;
      if(seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((u,v)=>u.k-v.k).slice(0,50);
  completed=failures=car=step=0;
  statusText='待命';
  $('msg').textContent='已载入 12 条示例，跳过 2 条重复任务，10 条入队。地图预览首条路线，坐标按（行，列）显示。';
  render();
}
function stop(label,message){
  clearInterval(timer);
  timer=null;
  statusText=label;
  $('msg').textContent=message;
  render();
}
function tick(){
  if(!active){
    active=queue.shift();
    path=route(active);
    step=0;
    statusText='路径规划';
    if(path.length) return render();
  }else if(step<path.length-1){
    car=path[++step];
    statusText='执行中';
    return render();
  }
  const result=active.id+(path.length?' 已完成':' 路径不可达');
  if(path.length) completed++; else failures++;
  active=null;
  remaining--;
  if(!queue.length||!remaining) return stop('已停止',result+(remaining===0?' · 指定轮数已执行完毕':isFinite(remaining)?' · 队列已空，剩余 '+remaining+' 轮未执行':' · 队列已空'));
  statusText='调度中';
  $('msg').textContent=result+(isFinite(remaining)?' · 剩余 '+remaining+' 轮':' · 连续运行');
  render();
}
function start(n){
  if(timer||(!active&&!queue.length)) return;
  remaining=n;
  $('msg').textContent=isFinite(n)?'自动执行 '+n+' 轮，队列清空时提前停止。':'连续运行，直至队列清空或手动停止。';
  timer=setInterval(tick,250);
  tick();
}
$('run').onclick=()=>timer?stop('手动中断','已保留当前位置和进度，点击开始继续。'):start(Infinity);
$('auto').onclick=()=>{
  const n=$('rounds').valueAsNumber;
  if(!Number.isInteger(n)||n<1||n>50) return $('msg').textContent='执行轮数请输入 1 至 50 的整数。';
  start(n);
};
$('load').onclick=loadSample;
$('algo').onclick=()=>{
  astar=!astar;
  $('msg').textContent=(astar?'A* · 曼哈顿距离启发式':'BFS · 广度优先搜索')+(active?'，从下一条任务生效。':'，已更新路线预览。');
  render();
};
const grid=Array.from({length:120},(_,p)=>{
  const a=x(p),b=y(p);
  return `<g transform="translate(${a} ${b})"><title>${coord(p)}</title>
  <rect x="-24" y="-24" width="48" height="48" fill="#f6f9fd" stroke="#dbe4ef"/>
  ${shelf(p)?'<rect x="-20" y="-21" width="40" height="42" rx="5" fill="#8296af"/><rect x="-20" y="-21" width="40" height="38" rx="5" fill="#afc0d4"/><path d="M-14 -11H14 M-14 0H14 M-14 11H14" stroke="#889fb9" stroke-width="4"/>':''}
  <g text-anchor="middle" fill="#73859c" font-size="14">${p<12?'<text y="-31">'+p+'</text>':''}${!col(p)?'<text x="-37" y="5">'+row(p)+'</text>':''}</g></g>`;
}).join('');
function draw(t,p){
  const at=n=>'translate('+x(n)+' '+y(n)+')';
  $('map').innerHTML=grid+(t?`
    <polyline points="${p.map(n=>x(n)+','+y(n)).join(' ')}" fill="none" stroke="#3776ef" stroke-width="5" stroke-dasharray="9 6"/>
    <circle transform="${at(t.a)}" r="21" fill="#ccf6eb" stroke="#039982" stroke-width="4"/>
    <path transform="${at(t.b)}" d="M0 -19L19 0 0 19 -19 0Z" fill="#ee9033" stroke="white" stroke-width="3"/>`:'')+`
    <g transform="${at(car)}"><rect x="-17" y="-15" width="34" height="30" rx="9" fill="#153f98"/>
    <rect x="-14" y="-17" width="28" height="32" rx="7" fill="#2464e7" stroke="white" stroke-width="2"/>
    <rect x="-10" y="-10" width="20" height="10" rx="4" fill="#112f69"/>
    <path d="M-6 -5h3 M3 -5h3 M-6 8H6" stroke="white" stroke-width="3"/></g>`;
}
function render(){
  const t=active||queue[0], p=active?path:t?route(t):[];
  const count=active&&p.length?step+1:0, percent=p.length?Math.round(count/p.length*100):0;
  const values={caption:active?'当前任务':t?'下一任务':'当前任务',task:t?.id||'—',
    route:t?coord(t.a)+' → '+coord(t.b):'暂无任务',state:statusText,
    pos:'小车位置　'+coord(car),steps:'路径点　'+count+' / '+p.length,
    progress:percent+'%',done:completed,left:queue.length+Number(!!active),fail:failures,
    size:queue.length+' / 50',algo:(astar?'A*':'BFS')+'　⇄',run:timer?'■　停止':active?'▶　继续':'▶　开始'};
  for(const [key,value] of Object.entries(values)) $(key).textContent=value;
  $('state').style.background=statusText==='手动中断'?'#ffe3be':'';
  $('bar').value=percent;
  $('load').disabled=!!timer||!!active;
  $('run').disabled=!t;
  $('auto').disabled=!!timer||!t;
  $('rounds').disabled=!!timer;
  $('rows').innerHTML=queue.map(q=>`<tr><td>${q.id}</td><td>${coord(q.a)}</td><td>${coord(q.b)}</td><td><span class="tag ${['high','normal','low'][q.k]}">${'高中低'[q.k]}</span></td></tr>`).join('')||'<tr><td colspan="4">暂无排队任务</td></tr>';
  draw(t,p.slice(active?step:0));
}
function clock(){ $('clock').textContent=new Date().toTimeString().slice(0,8); }
clock();
setInterval(clock,1000);
loadSample();

