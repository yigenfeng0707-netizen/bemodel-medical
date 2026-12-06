// 全局加载态（R4-1）：顶部进度条，按请求在途计数驱动。
// 在 axios 拦截器里统一挂接，不需要逐页改；页面自身的局部 loading 不受影响。
// 无依赖：直接操作一个固定定位的条形 DOM，CSS 过渡做动画。

let bar = null;
let inFlight = 0;
let hideTimer = null;
let progress = 0;

function ensureBar() {
  if (bar || typeof document === 'undefined') return bar;
  bar = document.createElement('div');
  bar.setAttribute('aria-hidden', 'true');
  bar.style.cssText = [
    'position:fixed', 'top:0', 'left:0', 'height:3px', 'width:0%',
    'z-index:9999', 'pointer-events:none',
    'background:linear-gradient(90deg,#409eff,#67c23a)',
    'transition:width .2s ease, opacity .3s ease', 'opacity:0',
  ].join(';');
  document.body.appendChild(bar);
  return bar;
}

function render() {
  const el = ensureBar();
  if (!el) return;
  // 在途越多越接近满（渐近 95%，完成时由 finish 推到 100%）
  progress = Math.min(95, progress + (95 - progress) * 0.25 + 4);
  el.style.width = `${progress}%`;
  el.style.opacity = '1';
}

function finish() {
  const el = ensureBar();
  if (!el) return;
  progress = 100;
  el.style.width = '100%';
  el.style.opacity = '0';
  hideTimer = setTimeout(() => { progress = 0; if (bar) bar.style.width = '0%'; }, 350);
}

/** 请求开始：在途计数 +1 并推进进度条 */
export function startRequest() {
  if (typeof document === 'undefined') return;
  clearTimeout(hideTimer);
  inFlight += 1;
  render();
}

/** 请求结束（成功或失败都算）：计数 -1，归零时收尾 */
export function endRequest() {
  if (typeof document === 'undefined') return;
  inFlight = Math.max(0, inFlight - 1);
  if (inFlight === 0) finish();
}

/** 测试与重置用：清计数并移除条元素（下次 startRequest 重新创建） */
export function resetProgress() {
  inFlight = 0; progress = 0;
  if (bar) { bar.remove(); bar = null; }
  clearTimeout(hideTimer);
}
