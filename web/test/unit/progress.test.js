// 全局加载态（R4-1）：在途计数驱动顶部进度条
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { startRequest, endRequest, resetProgress } from '../../src/api/progress.js';

describe('progress 全局加载态', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    resetProgress();
  });

  it('startRequest 创建顶部进度条并显示', () => {
    startRequest();
    const bar = document.body.querySelector('div[aria-hidden="true"]');
    expect(bar).toBeTruthy();
    expect(bar.style.opacity).toBe('1');
    expect(parseFloat(bar.style.width)).toBeGreaterThan(0);
  });

  it('并发请求计数：最后一个结束才收尾（width 100%，随后淡出归零）', () => {
    vi.useFakeTimers();
    startRequest();
    startRequest();
    endRequest();
    const bar = document.body.querySelector('div[aria-hidden="true"]');
    expect(bar.style.width).not.toBe('100%'); // 仍有 1 个在途
    endRequest();
    expect(bar.style.width).toBe('100%');
    expect(bar.style.opacity).toBe('0');
    vi.advanceTimersByTime(400);
    expect(bar.style.width).toBe('0%'); // 淡出后复位，下次请求从头增长
    vi.useRealTimers();
  });

  it('重复 start 不叠加条元素（单例）', () => {
    startRequest(); startRequest(); startRequest();
    endRequest(); endRequest(); endRequest();
    expect(document.body.querySelectorAll('div[aria-hidden="true"]').length).toBe(1);
  });
});
