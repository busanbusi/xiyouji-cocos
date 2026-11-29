#!/usr/bin/env bash
# 游戏配置管理平台 · 一键自检
# 用法：bash tools/config-server/check.sh
PORT="${1:-7460}"
echo "── 配置平台自检（端口 $PORT）──"

if ! command -v node >/dev/null 2>&1; then echo "✗ 找不到 node"; exit 1; fi

node - "$PORT" <<'NODE'
const http=require('http');
const port=Number(process.argv[2]||7460);
const checks=[
  ['/',                     '管理页面', 200],
  ['/api/health',           '健康检查', 200],
  ['/api/catalog',          '配置清单', 200],
  ['/api/config/extractSiege','配置读取',200],
  ['/assets/resources/art/minions/anim/yaobing/walk_00.png','序列帧图片',200]
];
let fail=0,done=0;
const timer=setTimeout(()=>{console.log('✗ 请求超时');process.exit(2);},10000);
for(const [path,label,want] of checks){
  http.get({host:'127.0.0.1',port,path},res=>{
    let n=0;res.on('data',d=>n+=d.length);res.on('end',()=>{
      const ok=res.statusCode===want;
      console.log(`${ok?'✓':'✗'} ${label.padEnd(8)} HTTP ${res.statusCode} · ${n}B  ${path}`);
      if(!ok)fail++;
      if(++done===checks.length)finish();
    });
  }).on('error',e=>{
    console.log(`✗ ${label.padEnd(8)} 连接失败：${e.message}`);
    fail++;if(++done===checks.length)finish();
  });
}
function finish(){
  clearTimeout(timer);
  console.log('');
  if(fail===0){
    console.log('✓ 全部正常：打开 http://localhost:'+port+'/');
  }else{
    console.log('✗ 有 '+fail+' 项异常。处理步骤：');
    console.log('   1) bash tools/config-server/stop.sh   （停掉旧进程）');
    console.log('   2) bash tools/config-server/start.sh  （重新启动）');
    console.log('   3) 再跑一次本自检');
    process.exitCode=1;
  }
}
NODE
