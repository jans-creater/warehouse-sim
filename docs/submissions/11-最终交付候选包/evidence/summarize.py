# -*- coding: utf-8 -*-
"""汇总 output/evidence-11/roundN 的关键实测指标（只读解析原始输出）。"""
import os, re, sys, json

BASE = os.path.dirname(os.path.abspath(__file__))

def read(p):
    return open(p, encoding="utf-8", errors="replace").read()

def summarize(rnd):
    d = os.path.join(BASE, rnd)
    r = {"round": rnd, "files": 0}
    for f in os.listdir(d):
        r["files"] += 1
    # npm test
    s = read(os.path.join(d, "npm-test-原始日志.txt"))
    r["npm_pass"] = int(re.search(r"# pass (\d+)", s).group(1))
    r["npm_fail"] = int(re.search(r"# fail (\d+)", s).group(1))
    r["npm_ms"] = float(re.search(r"# duration_ms ([\d.]+)", s).group(1))
    # 隔离实例回归
    s = read(os.path.join(d, "隔离实例-结果摘要.md"))
    rows = [l for l in s.splitlines() if re.match(r"\| (TC|DB|DOC)-", l)]
    r["iso_total"] = len(rows)
    r["iso_pass"] = len([l for l in rows if "| 通过 |" in l])
    # 看板交互
    s = read(os.path.join(d, "看板交互-结果摘要.md"))
    rows = [l for l in s.splitlines() if l.startswith("| UI-")]
    r["ui_total"] = len(rows)
    r["ui_pass"] = len([l for l in rows if "| 通过 |" in l])
    # 真实服务
    s = read(os.path.join(d, "真实服务-实跑记录.txt"))
    m = re.search(r"实测墙钟 ([\d.]+) s；最终 tick=(\d+)、stopReason=(\w+)、state=(\w+)、completedCount=(\d+)、queueSize=(\d+)", s)
    r["real_wall"] = float(m.group(1)); r["real_tick"] = int(m.group(2)); r["real_stop"] = m.group(3)
    r["real_done"] = int(m.group(5)); r["real_q"] = int(m.group(6))
    m = re.search(r'stats=(\{[^}]+\})', s)
    st = json.loads(m.group(1))
    r["stats"] = st
    m = re.search(r"共 (\d+) 条，seq (\d+)→(\d+)，类型计数 (\{[^}]+\})", s)
    r["events"] = {"n": int(m.group(1)), "seq": m.group(2) + "→" + m.group(3), "types": json.loads(m.group(4))}
    m = re.search(r"服务就绪耗时 (\d+) ms", s)
    r["real_ready_ms"] = int(m.group(1))
    m = re.search(r"开始时间（本地）: ([^｜]+)", s)
    r["real_start"] = m.group(1).strip()
    # 基准
    s = read(os.path.join(d, "基准-run.txt"))
    m = re.search(r"\| 单次均值 \(ms\) \| — \| ([\d.]+) \| — \| ([\d.]+) \|", s)
    r["plan_avg"] = float(m.group(1)); r["tick_avg"] = float(m.group(2))
    m = re.search(r"plan\(\) 单次均值范围 ([\d.]+) ~ ([\d.]+) ms，tick\(\) 单次均值范围 ([\d.]+) ~ ([\d.]+) ms", s)
    r["plan_range"] = [float(m.group(1)), float(m.group(2))]
    r["tick_range"] = [float(m.group(3)), float(m.group(4))]
    r["ins_event"] = float(re.search(r"insertEvent \| \*\*5 轮单次均值\*\* \| — \| ([\d.]+)", s).group(1))
    r["ins_record"] = float(re.search(r"insertRecord \| \*\*5 轮单次均值\*\* \| — \| ([\d.]+)", s).group(1))
    # 对比
    s = read(os.path.join(d, "对比-run.txt"))
    m = re.search(r"\| 路径总长（步 / 次，3 次一致） \| (\d+) \| (\d+) \|", s)
    r["path_bfs"] = int(m.group(1)); r["path_astar"] = int(m.group(2))
    m = re.search(r"\| 平均 explored（每任务，3 次合计平均） \| ([\d.]+) \| ([\d.]+) \| A\* 少 ([\d.]+)%", s)
    r["exp_bfs"] = float(m.group(1)); r["exp_astar"] = float(m.group(2)); r["exp_save"] = float(m.group(3))
    m = re.search(r"\| 平均 costMs（ms / 任务） \| ([\d.]+) \| ([\d.]+) \| A\* 为 BFS 的 ([\d.]+) 倍", s)
    r["cost_bfs"] = float(m.group(1)); r["cost_astar"] = float(m.group(2)); r["cost_ratio"] = float(m.group(3))
    m = re.search(r"成功率（3 次 × 50 任务） \| (\d+/\d+)（[\d.]+%） \| (\d+/\d+)（[\d.]+%）", s)
    r["succ"] = m.group(1) + " / " + m.group(2)
    # demo
    s = read(os.path.join(d, "demo-多站点-BFS.txt"))
    m = re.search(r"合计 (\d+) tick；完成 (\d+) / 失败 (\d+)", s)
    r["demo_bfs"] = {"tick": int(m.group(1)), "done": int(m.group(2)), "fail": int(m.group(3)),
                     "items": re.findall(r"(M-00\d)\s+DONE\s+ticks=\s*(\d+)\s+pathPoints=\s*(\d+)", s)}
    s = read(os.path.join(d, "demo-多站点-ASTAR.txt"))
    m = re.search(r"合计 (\d+) tick；完成 (\d+) / 失败 (\d+)", s)
    r["demo_astar"] = {"tick": int(m.group(1)), "done": int(m.group(2)), "fail": int(m.group(3))}
    s = read(os.path.join(d, "demo-多站点-障碍.txt"))
    m = re.search(r"合计 (\d+) tick；完成 (\d+) / 失败 (\d+)", s)
    r["demo_obs"] = {"tick": int(m.group(1)), "done": int(m.group(2)), "fail": int(m.group(3))}
    # 退出码
    s = read(os.path.join(d, "退出码.txt"))
    r["exit_ok"] = all(l.strip().endswith("=0") for l in s.splitlines() if l.strip())
    return r

if __name__ == "__main__":
    rounds = sys.argv[1:] or [x for x in sorted(os.listdir(BASE)) if re.fullmatch(r"round\d", x)]
    out = []
    for rnd in rounds:
        try:
            out.append(summarize(rnd))
        except Exception as e:
            print(rnd, "ERROR", repr(e), file=sys.stderr)
    print(json.dumps(out, ensure_ascii=False, indent=1))
