// 断点判断（R4-2）：与 Element Plus 栅格语义一致的 <768 / 768-991 / >=992
import { describe, it, expect, beforeEach } from 'vitest';
import { useBreakpoint } from '../../src/composables/useBreakpoint.js';

function setWidth(w) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
  window.dispatchEvent(new Event('resize'));
}

describe('useBreakpoint 断点判断', () => {
  beforeEach(() => setWidth(1440));

  it('手机档（<768）：isMobile 且 isCompact', () => {
    setWidth(390);
    const bp = useBreakpoint();
    expect(bp.isMobile.value).toBe(true);
    expect(bp.isTablet.value).toBe(false);
    expect(bp.isDesktop.value).toBe(false);
    expect(bp.isCompact.value).toBe(true);
  });

  it('平板档（768-991）：isTablet 且 isCompact', () => {
    setWidth(820);
    const bp = useBreakpoint();
    expect(bp.isMobile.value).toBe(false);
    expect(bp.isTablet.value).toBe(true);
    expect(bp.isDesktop.value).toBe(false);
    expect(bp.isCompact.value).toBe(true);
  });

  it('电脑档（>=992）：isDesktop 且非 compact；1200+ 仍为电脑布局', () => {
    for (const w of [992, 1200, 1440]) {
      setWidth(w);
      const bp = useBreakpoint();
      expect(bp.isDesktop.value).toBe(true);
      expect(bp.isCompact.value).toBe(false);
    }
  });

  it('resize 事件驱动响应式更新（同一 ref 全局共享）', () => {
    const bp = useBreakpoint();
    setWidth(390);
    expect(bp.isMobile.value).toBe(true);
    setWidth(1440);
    expect(bp.isMobile.value).toBe(false);
    expect(bp.width.value).toBe(1440);
  });
});
