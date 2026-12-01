/**
 * 三端响应式回归扫描（生产验收 / CI 可用）
 *
 * 覆盖：全部 18 条路由 × 手机 390 / 平板 820 / 电脑 1440 三档视口。
 * 检查项（任一不通过即退出码 1）：
 *   1. 页面级横向溢出（documentElement.scrollWidth - clientWidth）
 *   2. 越界元素：超出视口且不在任何横向滚动容器内的元素
 *      （Element Plus 的 el-tabs 等组件自带 transform 滚动，需排除，否则误报）
 *   3. 未注册组件：按需引入漏注册时 Vue 会渲染成 <el-xxx> 原生标签
 *   4. 页面空白：主区域无有效内容
 *   5. 控制台错误 / 页面异常
 *
 * 前置：前端 dev server 已启动（默认 http://127.0.0.1:5173）
 * 用法：npm run test:responsive        （BASE_URL 可覆盖）
 * 依赖：playwright（本地或全局安装均可；缺失时给出明确提示）
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5173';
const OUT_DIR = process.env.OUT_DIR || path.resolve('test/responsive/report');
const ROUTES = [
  '/login', '/architecture', '/ontology', '/datasource', '/glossary', '/knowledge',
  '/trace', '/link', '/flow', '/clinical', '/gov', '/ask', '/cs', '/value',
  '/lab', '/simulation', '/evolve', '/drift',
];
const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1440, height: 900 },
];

function loadPlaywright() {
  const candidates = ['playwright', 'playwright-core'];
  const globalPaths = [
    path.join(process.env.APPDATA || '', 'npm/node_modules/playwright'),
    '/usr/lib/node_modules/playwright',
  ];
  for (const c of candidates) {
    try { return require(c); } catch { /* 继续找 */ }
  }
  for (const p of globalPaths) {
    try { return require(p); } catch { /* 继续找 */ }
  }
  console.error(
    '[responsive] 未找到 playwright。请先安装：\n' +
    '  npm i -D playwright && npx playwright install chromium\n' +
    '（或全局安装 playwright，本脚本会自动探测）',
  );
  process.exit(2);
}

const probe = () => {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const inScroller = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
      if (p.classList?.contains('el-table__body-wrapper')) return true;
      if (p.classList?.contains('el-tabs__nav-scroll')) return true; // EP 自管 transform 滚动
    }
    return false;
  };
  const raw = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (r.right <= vw + 1 && r.left >= -1) continue;
    if (inScroller(el)) continue;
    if (getComputedStyle(el).position === 'fixed') continue;
    raw.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 60), right: Math.round(r.right), left: Math.round(r.left), w: Math.round(r.width) });
  }
  const culprits = raw.filter(c => !raw.some(o => o !== c && o.right <= c.right && o.left >= c.left && (o.w - c.w) > 4));
  const main = document.querySelector('.el-main');
  return {
    overflowX: de.scrollWidth - de.clientWidth,
    mainOverflowX: main ? main.scrollWidth - main.clientWidth : null,
    culprits: culprits.slice(0, 4),
    unresolved: [...new Set([...document.querySelectorAll('*')].filter(el => el.tagName.toLowerCase().startsWith('el-')).map(el => el.tagName.toLowerCase()))],
    empty: !document.querySelector('.page, .ask-page, .login-card, .login-bg'),
    cards: document.querySelectorAll('.data-card').length,
    tables: document.querySelectorAll('.el-table').length,
    aside: document.querySelector('.el-aside') ? Math.round(document.querySelector('.el-aside').getBoundingClientRect().width) : null,
  };
};

const { chromium } = loadPlaywright();

const browser = await chromium.launch().catch(async (e) => {
  // 沙箱/无浏览器环境：给出可操作的提示
  console.error('[responsive] 启动 Chromium 失败：' + e.message);
  process.exit(2);
});

const report = {};
let failures = 0;
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e).slice(0, 160)));

  await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded' });
  await page.fill('input[placeholder="邮箱 / 用户名"]', 'admin');
  await page.fill('input[type="password"]', 'admin123');
  await page.click('button:has-text("登 录")');
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1200);

  const rec = {};
  for (const r of ROUTES) {
    const before = errors.length;
    await page.goto(BASE_URL + r, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => errors.push('NAV_TIMEOUT ' + r));
    // /cs 首屏会自动触发工单 AI 诊断（跨库 + LLM），需更长等待
    await page.waitForTimeout(r === '/cs' ? 8000 : 2500);
    const m = await page.evaluate(probe);
    m.newErrors = errors.slice(before);
    rec[r] = m;
    const bad = m.overflowX > 0 || m.culprits.length > 0 || m.empty || m.unresolved.length > 0 || m.newErrors.length > 0;
    if (bad) {
      failures++;
      console.error(`[responsive] ${vp.name} ${r} → 溢出=${m.overflowX} 越界=${JSON.stringify(m.culprits)} 未注册组件=${JSON.stringify(m.unresolved)} 空白=${m.empty} 错误=${JSON.stringify(m.newErrors)}`);
    }
    if (vp.name === 'mobile') {
      await page.screenshot({ path: path.join(OUT_DIR, `手机390-${r.replace(/\//g, '') || 'home'}.png`) }).catch(() => {});
    }
  }
  report[vp.name] = rec;
  await ctx.close();
}

await browser.close();
fs.writeFileSync(path.join(OUT_DIR, 'route-sweep-report.json'), JSON.stringify(report, null, 2));
console.log(`[responsive] 检查 ${ROUTES.length} 路由 × ${VIEWPORTS.length} 档视口，失败 ${failures} 项；报告：${OUT_DIR}`);
process.exit(failures > 0 ? 1 : 0);
