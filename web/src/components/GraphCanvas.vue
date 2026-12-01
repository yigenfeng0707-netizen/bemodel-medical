<template>
  <div ref="el" :style="{ height: height, width: width || '100%' }" />
</template>

<script setup>
import { ref, onMounted, onUnmounted, watch } from 'vue';
import * as echarts from 'echarts';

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

function render() {
  if (!chart || !el.value) return;
  const compact = props.compact;
  chart.resize();
  chart.setOption({
    tooltip: {
      formatter: props.tooltipFormatter || undefined,
      confine: true,
    },
    legend: props.categories.length ? { data: props.categories.map(c => c.name), bottom: 0 } : undefined,
    animationDuration: 400,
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
}
onMounted(() => {
  chart = echarts.init(el.value);
  chart.on('click', (p) => { if (p.dataType === 'node') emit('node-click', p.data); });
  ro = new ResizeObserver(() => chart && chart.resize());
  ro.observe(el.value);
  render();
});
watch(() => [props.nodes, props.edges, props.layout, props.compact], render, { deep: true });
onUnmounted(() => { ro && ro.disconnect(); chart && chart.dispose(); });
defineExpose({ resize: () => chart && chart.resize() });
</script>
