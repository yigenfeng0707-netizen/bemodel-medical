import { computed, ref } from 'vue';

/**
 * 断点约定（与 Element Plus 栅格语义一致）：
 *   手机  < 768
 *   平板  768 ~ 991
 *   电脑  >= 992（>=1200 视为宽屏，沿用电脑布局）
 */
export const BP = { mobile: 768, tablet: 992 };

const width = ref(typeof window === 'undefined' ? 1440 : window.innerWidth);

function sync() { width.value = window.innerWidth; }

if (typeof window !== 'undefined') {
  window.addEventListener('resize', sync, { passive: true });
  window.addEventListener('orientationchange', sync);
}

export function useBreakpoint() {
  return {
    width,
    isMobile: computed(() => width.value < BP.mobile),
    isTablet: computed(() => width.value >= BP.mobile && width.value < BP.tablet),
    isDesktop: computed(() => width.value >= BP.tablet),
    /** 手机或平板：用于需要堆叠而非并排的场景 */
    isCompact: computed(() => width.value < BP.tablet),
  };
}
