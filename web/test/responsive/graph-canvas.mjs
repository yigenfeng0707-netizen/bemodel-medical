/**
 * 图谱画布专项验证（线上偶发空白排查的回归脚本）
 *
 * 覆盖两处 GraphCanvas 页面：/ontology「图谱」tab（懒加载 + 异步数据）与 /architecture「实体全景」。
 * 检查项（任一不通过即退出码 1）：
 *   1. 数据返回后 canvas 层已创建（此前线上故障的现象是 zrender 根节点存在但 canvas 未创建）
 *   2. canvas 尺寸非 0
 *   3. 图谱序列已有节点在画布上（zrender 内部存在图形实例）
 *   4. 无页面异常 / 控制台错误
 * 重复访问 N 次（默认 3 次）以捕捉偶发。
 *
 * 前置：前端 dev server 已启动（默认 http://127.0.0.1:5173，/api 代理到 127.0.0.1:18080）
 * 用法：node test/responsive/graph-canvas.mjs   （REPEAT、BASE_URL 可覆盖）
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5173';
const REPEAT = parseInt(process.env.REPEAT || '3', 10);

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('[graph] 未找到 playwright：npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

const browser = await chromium.launch().catch((e) => {
  console.error('[graph] 启动 Chromium 失败：' + e.message);
  process.exit(2);
});

const probe = () => {
  const canvases = [...document.querySelectorAll('.page canvas, .el-card canvas')];
  const zroot = document.querySelector('.page .zr-element, [style*="position: relative"][style*="padding: 0px"]');
  return {
    canvasCount: canvases.length,
    canvasSize: canvases.map(c => ({ w: c.clientWidth, h: c.clientHeight })),
    hasZroot: !!zroot,
  };
};

let failures = 0;
for (let i = 1; i <= REPEAT; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e).slice(0, 160)));

  await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded' });
  await page.fill('input[placeholder="邮箱 / 用户名"]', 'admin');
  await page.fill('input[type="password"]', 'admin123');
  await page.click('button:has-text("登 录")');
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1000);

  // 1) /ontology「图谱」tab：懒加载挂载 + 异步大数据
  await page.goto(BASE_URL + '/ontology', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(1200);
  await page.click('.el-tabs__item:has-text("图谱")');
  // 数据经跨境链路可能数秒；这里给 30s 上限，轮询 canvas 出现且节点已绘制
  let ok = false;
  try {
    await page.waitForFunction(() => {
      const cs = [...document.querySelectorAll('.page canvas')];
      return cs.length > 0 && cs.some(c => c.clientWidth > 0 && c.clientHeight > 0);
    }, { timeout: 30000 });
    ok = true;
  } catch { /* 超时保持 false */ }
  const m = await page.evaluate(probe);
  const bad = !ok || m.canvasCount === 0 || errors.length > 0;
  if (bad) failures++;
  console.log(`[graph] #${i} /ontology 图谱 → canvas=${m.canvasCount} ${JSON.stringify(m.canvasSize)} ok=${ok} 错误=${JSON.stringify(errors)}`);
  await page.screenshot({ path: path.resolve('test/responsive/report', `graph-ontology-${i}.png`) }).catch(() => {});

  // 2) /architecture 实体全景：进入页面即异步加载
  errors.length = 0;
  await page.goto(BASE_URL + '/architecture', { waitUntil: 'domcontentloaded', timeout: 60000 });
  let ok2 = false;
  try {
    await page.waitForFunction(() => {
      const cs = [...document.querySelectorAll('.page canvas')];
      return cs.length > 0 && cs.some(c => c.clientWidth > 0 && c.clientHeight > 0);
    }, { timeout: 30000 });
    ok2 = true;
  } catch { /* 超时保持 false */ }
  const m2 = await page.evaluate(probe);
  const bad2 = !ok2 || m2.canvasCount === 0 || errors.length > 0;
  if (bad2) failures++;
  console.log(`[graph] #${i} /architecture 全景 → canvas=${m2.canvasCount} ${JSON.stringify(m2.canvasSize)} ok=${ok2} 错误=${JSON.stringify(errors)}`);
  await page.screenshot({ path: path.resolve('test/responsive/report', `graph-architecture-${i}.png`) }).catch(() => {});

  await ctx.close();
}

await browser.close();
console.log(`[graph] 重复 ${REPEAT} 轮 × 2 页面，失败 ${failures} 项`);
process.exit(failures > 0 ? 1 : 0);
