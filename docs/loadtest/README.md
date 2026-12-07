# R5-4 压测基线（2026-12-07）

## 结论

1. **压测发现并修复了一个真 bug**：登录接口的 bcrypt 校验原来在主线程执行（`bcrypt.compareSync`），单次 cost 12 是一个 200–900ms 的连续 CPU 块，会把 Node 事件循环完全堵住。实测并发登录期间整个服务（包括只读接口）近乎瘫痪。
2. **bcryptjs 的异步 API 也救不了**：微基准证明其异步实现只在整块计算之间 `setImmediate` 让出，单个 compare 仍是连续 CPU 块，50 并发下事件循环最大连续阻塞 10.1 秒。
3. **最终方案：worker 线程池**（`server/src/bcryptPool.js` + `bcryptWorker.js`，纯 JS 无原生依赖）。bcrypt 计算全部挪到 worker 池，多核并行，事件循环零阻塞。
4. 修复后基线（并发 50 持续 30 秒）：**登录 p95 1.4s / 错误率 0%**，列表接口 p95 0.83s / 错误率 0%；登录风暴下列表接口照常服务（78 rps）。

## A/B 对照（同机、同栈、同参数，唯一变量是 bcrypt 执行方式）

环境：Windows 宿主 node v24.18.1（12 逻辑核）+ 本机 PostgreSQL 15（localhost），server 与压测客户端同机回环，登录/全局限流经环境变量调高，autocannon，POST JSON。数据文件：`ab-head-sync.json`（修复前）、`ab-fixed-workerpool.json`（修复后）。

| 场景（各 30 秒） | 修复前（HEAD，compareSync） | 修复后（worker 池） | 改善 |
|---|---|---|---|
| 登录 c10（合理负载） | 平均 1916ms，p95 3061ms，**5 rps** | 平均 188ms，p95 262ms，**53 rps** | 延迟 -90%，吞吐 ×10.6 |
| 登录 c50（过载） | 30s 仅完成 108 个，平均 10552ms，**p95 14476ms**，3.6 rps | 完成 1318 个，平均 1122ms，**p95 1369ms**，44 rps，0 超时 | 吞吐 ×12，p95 -90% |
| **列表接口（登录 c50 风暴同时）** | 30s 仅完成 40 个，平均 6170ms，p95 11362ms，**1.34 rps（服务瘫痪）** | 完成 2330 个，平均 129ms，p95 247ms，**78 rps** | **吞吐 ×58，延迟 -98%** |
| 列表接口 c50 单独（对照） | 平均 474ms，p95 531ms，105 rps | 平均 478ms，p95 833ms，104 rps | 持平（证明差异来自 bcrypt 而非环境漂移） |

微基准（`bcrypt-eventloop-bench.json`）：50 个并发验证，同步版事件循环 42.7s 全程无 tick；异步版仍有 10.1s 连续阻塞；worker 池版 maxGap 46ms，总耗时 40.4s → 4.3s（12 核并行），期间还照常服务了 123 个"读请求"。

## 容量结论（应用自身上限）

- **登录**：单实例上限 ≈ **45–53 rps**（受 bcrypt cost 12 的 CPU 成本约束，12 核 worker 池）。50 并发过载时延迟升至 ~1.1s 平均、p95 1.4s，但无超时无错误——行为可预期。
- **列表接口（已认证）**：单实例 ≈ **104 rps / p95 0.83s**（本机回环、本地 PG 的理想值；生产跨境链路再叠加 RTT）。
- **修复前的真实风险**：不是"登录慢"，而是**一个登录请求就能让全服务停 200–900ms**，登录风暴下读接口吞吐只剩 1.3 rps——现在已消除。
- 本机数字不代表生产跨境链路（Neon 新加坡 RTT 约 200–300ms/查询），只说明应用自身上限。

## 修复内容

- `server/src/bcryptPool.js`：worker 线程池（大小 = 核数-1，上限 8），任务队列 + 空闲 worker 分发，worker 崩溃自动补位；`unref` 时序注意：必须在注册 `message` 监听器之后调用，否则 worker 阻止进程退出（测试进程挂起的根因）。
- `server/src/bcryptWorker.js`：worker 入口，线程内用同步 bcrypt（线程内同步无碍）。
- `server/src/auth.js`：login/register/seedUsers 改走池；`userAdmin.js` 保持 hashSync（启动脚本一次性执行，无并发）。

## 数据文件

| 文件 | 说明 |
|---|---|
| `ab-head-sync.json` | 修复前（HEAD sync 版）A/B 对照，四场景 |
| `ab-fixed-workerpool.json` | 修复后（worker 池）A/B 对照，四场景 |
| `bcrypt-eventloop-bench.json` | 事件循环阻塞微基准：sync vs async vs worker 池 |
| `login-c1.json` / `login-c50.json` | 2026-12-07 早间容器初测（sync 版，历史参考；c50 平均 10.3s 即本次发现的问题） |
| `arch-overview.json` | 同上，列表接口初测（当时版本免认证，现需 token，仅参考） |

## 复现

```bash
# server（连本机 PG，限流调高，播演示账号）
cd server && JWT_SECRET=x APP_SECRET_KEY=x NODE_ENV=production PORT=18080 HOST=127.0.0.1 \
  PG_HOST=127.0.0.1 PG_PORT=5432 PG_USER=bemodel PG_PASSWORD=bemodel PG_PLATFORM_DB=bemodel_platform \
  SEED_DEMO_USERS=true LOGIN_RATELIMIT_MAX=1000000 GLOBAL_RATELIMIT_MAX=1000000 EMBEDDING_TIMEOUT_MS=1000 \
  node src/index.js

# 压测（autocannon；脚本见 .tmp-verify/loadtest-mixed.mjs，先登录拿 token 再压四个场景）
npx autocannon -c 50 -d 30 -m POST -H "Content-Type: application/json" \
  -b '{"username":"admin","password":"admin123"}' http://127.0.0.1:18080/api/auth/login
```
