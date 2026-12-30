#!/usr/bin/env bash
set -u
cd /c/Users/25798/Desktop/warehouse-sim
E=output/evidence-11
echo "start $(date -Iseconds) HEAD=$(git rev-parse --short HEAD)" > $E/progress.log
for i in 1 2 3; do
  R=$E/round$i
  mkdir -p $R
  echo "[round$i] start $(date -Iseconds)" >> $E/progress.log
  npm test > $R/npm-test-原始日志.txt 2>&1; echo "npm_test_exit=$?" >> $R/退出码.txt
  node $E/regress-isolated.mjs > $R/隔离实例-控制台输出.txt 2>&1; echo "regress_exit=$?" >> $R/退出码.txt
  mv $E/隔离实例-结果.json $E/隔离实例-结果摘要.md $E/隔离实例-原始输出.txt $R/ 2>/dev/null
  mv $E/dom $R/dom 2>/dev/null
  node $E/ui-check-rc2.mjs > $R/看板交互-控制台输出.txt 2>&1; echo "ui_exit=$?" >> $R/退出码.txt
  mv $E/看板交互-结果.json $E/看板交互-结果摘要.md $E/看板交互-原始输出.txt $R/ 2>/dev/null
  mv $E/看板交互-*.png $R/ 2>/dev/null
  node $E/real-service-run.mjs > $R/真实服务-控制台输出.txt 2>&1; echo "real_exit=$?" >> $R/退出码.txt
  mv $E/真实服务-实跑记录.txt $E/真实服务-实跑记录.json $E/真实服务-*.png $R/ 2>/dev/null
  node scripts/measure-baseline.js > $R/基准-run.txt 2>&1; echo "bench_exit=$?" >> $R/退出码.txt
  node scripts/compare-algorithms.js > $R/对比-run.txt 2>&1; echo "compare_exit=$?" >> $R/退出码.txt
  node scripts/demo-multistop.js > $R/demo-多站点-BFS.txt 2>&1; echo "demo_bfs_exit=$?" >> $R/退出码.txt
  node scripts/demo-multistop.js --astar > $R/demo-多站点-ASTAR.txt 2>&1; echo "demo_astar_exit=$?" >> $R/退出码.txt
  node scripts/demo-multistop.js --obstacle=4,0 > $R/demo-多站点-障碍.txt 2>&1; echo "demo_obs_exit=$?" >> $R/退出码.txt
  echo "[round$i] done $(date -Iseconds)" >> $E/progress.log
  rm -rf $E/tmp-chrome $E/tmp-chrome-shot 2>/dev/null
done
echo "ALL DONE $(date -Iseconds)" >> $E/progress.log
