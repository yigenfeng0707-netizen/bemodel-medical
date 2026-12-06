<template>
  <div ref="el" :style="{ height: height, width: width || '100%' }" />
</template>

<script setup>
import { ref, onMounted, onUnmounted, watch } from 'vue';
// 生产级：按需引入 ECharts（只保留关系图所需），避免整包 ~1MB 打进首屏
import * as echarts from 'echarts/core';
import { GraphChart } from 'echarts/charts';
import { TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([GraphChart, TooltipComponent, LegendComponent, CanvasRenderer]);

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  edges: { type: Array, default: () => [] },
  categories: { type: Array, default: () => [] },
  layout: { type: String, default: 'force' },
  height: { type: String, default: '480px' },
  width: { type: String, default: '' },
  tooltipFormatter: { type: Function, default: null },
  /** 小屏紧凑模式：隐藏边标签、缩小字号与节点 */
  compact: { type: Boolean, default: false },
});
const emit = defineEmits(['node-click']);
const el = ref(null);
let chart = null;
let ro = null;
// 自愈重试余额：数据非空时 setOption 成功必会同步创建 canvas 层，若仍未创建则下一帧重试
let healRetries = 0;

// 尊重系统「减少动态效果」偏好：关闭力导向布局动画
const reduceMotion = typeof window !== 'undefined'
  && window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function render() {
  if (!chart || !el.value) return;
  const compact = props.compact;
  chart.resize();
  chart.setOption({
    tooltip: {
      formatter: props.tooltipFormatter || undefined,
      // R4-4（echarts 5.6.0 中危 XSS 缓解）：提示框用 canvas 富文本渲染，不生成 DOM，
      // 消除「数据值拼进 HTML 提示框」的注入面；换行用 \n（richText 不解析 <br/> 等标签）。
      // 6.x 升级另开一轮回归。
      renderMode: 'richText',
      confine: true,
    },
    legend: props.categories.length ? { data: props.categories.map(c => c.name), bottom: 0 } : undefined,
    animationDuration: reduceMotion ? 0 : 400,
    series: [{
      type: 'graph', layout: props.layout, roam: true, scaleLimit: { min: 0.3, max: 3 },
      categories: props.categories,
      data: props.nodes.map(n => (compact && n.symbolSize ? { ...n, symbolSize: Math.max(10, Math.round(n.symbolSize * 0.75)) } : n)),
      links: props.edges.map(e => (compact && e.label ? { ...e, label: { ...e.label, show: false } } : e)),
      edgeSymbol: ['none', 'arrow'], edgeSymbolSize: 7,
      label: { show: true, position: 'right', fontSize: compact ? 9 : 11, color: '#1a2332' },
      emphasis: { focus: 'adjacency', lineStyle: { width: 3 } },
      force: props.layout === 'force' ? { repulsion: compact ? 120 : 220, edgeLength: compact ? [40, 100] : [60, 140], gravity: 0.08 } : undefined,
    }],
  }, true);
  // 线上偶发空白自愈：数据非空时 canvas 层仍未创建（首帧绘制竞态/0 尺寸初始化）→
  // 下一帧强制 resize 后重设，最多 3 次；空数据时 zrender 本就不建层，属正常状态不重试
  const hasData = props.nodes.length > 0 || props.edges.length > 0;
  if (hasData && !el.value.querySelector('canvas')) {
    if (healRetries > 0) {
      healRetries--;
      requestAnimationFrame(() => { if (chart) { chart.resize(); render(); } });
    }
  } else if (hasData) {
    healRetries = 3;
  }
}

function initChart() {
  if (chart || !el.value) return;
  chart = echarts.init(el.value);
  chart.on('click', (p) => { if (p.dataType === 'node') emit('node-click', p.data); });
  healRetries = 3;
  render();
}

// iframe/后台标签页期间 requestAnimationFrame 被节流可能吞掉首帧：回到可见时强制重排重绘
function onVisibilityChange() {
  if (!document.hidden && chart) chart.resize();
}

onMounted(() => {
  // 容器尚无尺寸（隐藏容器/未完成布局）时推迟 init，等 ResizeObserver 报告有效尺寸再初始化，
  // 避免 0×0 首帧后不重绘的空白画布
  if (el.value.clientWidth > 0 && el.value.clientHeight > 0) initChart();
  ro = new ResizeObserver(() => {
    if (!el.value) return;
    if (chart) chart.resize();
    else if (el.value.clientWidth > 0 && el.value.clientHeight > 0) initChart();
  });
  ro.observe(el.value);
  document.addEventListener('visibilitychange', onVisibilityChange);
});
watch(() => [props.nodes, props.edges, props.layout, props.compact], render, { deep: true });
onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  ro && ro.disconnect();
  chart && chart.dispose();
});
defineExpose({ resize: () => chart && chart.resize() });
</script>
