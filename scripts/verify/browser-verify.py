# -*- coding: utf-8 -*-
"""线上复验 · 真实浏览器层：CDP 驱动本机 Edge/Chrome，经魔搭 wrapper 的 iframe 登录并访问懒加载路由。

用法（仓库根目录）：BEMODEL_DEMO_PASSWORD=<只读演示账号口令> python scripts/verify/browser-verify.py [default|gzip|all]
  default：浏览器默认 Accept-Encoding（含 br）
  gzip   ：强制 Accept-Encoding: gzip, deflate —— 修复前这条路径返回非标准的 Content-Encoding: gz，
           浏览器不认该编码名，主 JS 不会被执行（只协商 gzip 的客户端会白屏）
  可选环境变量：MS_SHOW_URL（默认当前线上实例）、BEMODEL_CDP（默认 http://localhost:9222）
截图落盘到 .tmp-verify/shots/（已 gitignore）。
连接纪律：不调用 browser.close()（CDP 清理可能卡死），只关自己建的 context。
"""
import io
import json
import os
import sys
import time
from collections import Counter
from urllib.parse import urlparse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
from playwright.sync_api import sync_playwright

# 调试口可由环境变量 BEMODEL_CDP 指定：默认 9222 上若是别人（其它任务）的实例且 CDP 会话僵死，就另起独立实例，不去杀它
CDP_URL = os.environ.get('BEMODEL_CDP', 'http://localhost:9222')
START = os.environ.get('MS_SHOW_URL', 'https://gsym236998-bemodel-medical.ms.show/')
ROUTES = ['/architecture', '/ontology', '/datasource', '/knowledge']
SHOT_DIR = '.tmp-verify/shots'


def wait_until(cond, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.5)
    return cond()


def app_frame(page, timeout_s=90):
    """应用要么直接在顶层，要么在 wrapper 的跨域 iframe 里；返回 (Frame, 是否经 iframe)"""
    end = time.time() + timeout_s
    while time.time() < end:
        loc = page.locator('iframe[src*="ms.show"]')
        if loc.count():
            frame = loc.first.element_handle().content_frame()
            if frame:
                return frame, True
        if 'ms.show' in (page.url or ''):
            return page.main_frame, False
        page.wait_for_timeout(1000)
    raise SystemExit('未找到应用 frame（既无 ms.show iframe，顶层也不在 ms.show）')


def run(browser, name, gzip_only, pwd):
    headers = {'Accept-Encoding': 'gzip, deflate'} if gzip_only else {}
    ctx = browser.new_context(viewport={'width': 1366, 'height': 860}, extra_http_headers=headers)
    page = ctx.new_page()
    assets, errors = [], []
    page.on('response', lambda r: assets.append((r.url, r.status, r.headers.get('content-encoding'))) if '/assets/' in r.url else None)
    # 业务接口的路径 / 状态 / 耗时：页面表格为空时用来区分「还没加载完」与「请求失败」
    api = []
    def on_api(r):
        if '/api/' not in r.url:
            return
        t = r.request.timing
        start = t.get('requestStart') or t.get('startTime') or 0
        api.append((urlparse(r.url).path, r.status, round((t.get('responseEnd') or 0) - start)))
    page.on('response', on_api)
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)[:200]))
    page.on('console', lambda m: errors.append('console.error: ' + m.text[:200]) if m.type == 'error' else None)
    # 失败请求与非 2xx 响应记下 URL：区分应用自身资源与第三方资源
    page.on('requestfailed', lambda r: errors.append('requestfailed: %s %s' % (r.url[:140], (r.failure or '')[:80])))
    page.on('response', lambda r: errors.append('http %s: %s' % (r.status, r.url[:140])) if r.status >= 400 else None)

    page.goto(START, wait_until='domcontentloaded', timeout=60000)
    app, via_iframe = app_frame(page)
    app.get_by_placeholder('邮箱 / 用户名').wait_for(state='visible', timeout=60000)
    page.wait_for_timeout(1500)
    page.screenshot(path=f'{SHOT_DIR}/{name}-login.png')

    app.get_by_placeholder('邮箱 / 用户名').fill('demo')
    app.get_by_placeholder('密码', exact=True).fill(pwd)
    app.get_by_role('button', name='登 录').click()
    wait_until(lambda: '/login' not in app.url, 30)
    page.wait_for_timeout(3500)

    routes = []
    for route in ROUTES:
        item = app.locator(f'.el-menu-item[index="{route}"]')
        if item.count():
            item.first.click()
        else:
            app.evaluate("() => location.assign(%s)" % json.dumps(route))
        wait_until(lambda: urlparse(app.url).path == route, 20)
        api.clear()
        t0 = time.time()
        samples = []  # (距进入路由的毫秒, 表格行数)：看数据是何时出来的
        for _ in range(4):
            page.wait_for_timeout(2000)
            samples.append((round((time.time() - t0) * 1000), app.locator('.el-table__row').count()))
        page.wait_for_timeout(1500)
        text = app.inner_text('body')
        page.screenshot(path=f'{SHOT_DIR}/{name}{route.replace("/", "-")}.png')
        routes.append({
            'route': route, 'url_path': urlparse(app.url).path, 'text_len': len(text),
            'table_rows': app.locator('.el-table__row').count(), 'cards': app.locator('.el-card').count(),
            'row_samples': samples, 'api': api[:12],
            'snippet': ' '.join(text.split())[:160],
        })

    js_css = [(u, s, ce) for (u, s, ce) in assets if u.split('?')[0].endswith(('.js', '.css'))]
    summary = {
        'scenario': name, 'accept_encoding': headers.get('Accept-Encoding', 'browser default'),
        'top_url': page.url[:110], 'via_iframe': via_iframe,
        'asset_requests': len(js_css),
        'asset_status': dict(Counter(s for (_, s, _) in js_css)),
        'asset_content_encoding': dict(Counter(ce or 'identity' for (_, _, ce) in js_css)),
        'errors': errors,
        'routes': routes,
    }
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    try:
        ctx.close()
    except Exception as e:  # 关 context 失败不影响结论
        print('ctx.close 异常（忽略）:', str(e)[:120])
    return summary


def main():
    which = sys.argv[1] if len(sys.argv) > 1 else 'all'
    pwd = os.environ.get('BEMODEL_DEMO_PASSWORD')
    if not pwd:
        raise SystemExit('未设置 BEMODEL_DEMO_PASSWORD（只读演示账号口令）')
    os.makedirs(SHOT_DIR, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        if which in ('default', 'all'):
            run(browser, 'default', False, pwd)
        if which in ('gzip', 'all'):
            run(browser, 'gzip', True, pwd)


if __name__ == '__main__':
    main()
