<template>
  <div class="data-cards">
    <div
      v-for="(row, i) in data"
      :key="rowKeyOf(row, i)"
      class="data-card"
      :class="{ clickable }"
      :role="clickable ? 'button' : undefined"
      :tabindex="clickable ? 0 : undefined"
      @click="onCardClick(row)"
      @keydown.enter.prevent="onCardClick(row)"
      @keydown.space.prevent="onCardClick(row)"
    >
      <div class="dc-head">
        <div class="dc-title">
          <slot name="title" :row="row">{{ row[titleKey] }}</slot>
        </div>
        <div class="dc-tags"><slot name="tags" :row="row" /></div>
      </div>
      <div class="dc-body">
        <div v-for="f in fields" :key="f.label" class="dc-item">
          <span class="dc-label">{{ f.label }}</span>
          <span class="dc-value">
            <slot :name="f.name" :row="row">{{ f.value ? f.value(row) : row[f.prop] }}</slot>
          </span>
        </div>
      </div>
      <div v-if="$slots.actions" class="dc-actions">
        <slot name="actions" :row="row" />
      </div>
    </div>
    <el-empty v-if="!data.length" :description="emptyText" :image-size="60" />
  </div>
</template>

<script setup>
const props = defineProps({
  data: { type: Array, default: () => [] },
  /** [{ label, prop | value(row) | name(插槽名) }] */
  fields: { type: Array, default: () => [] },
  titleKey: { type: String, default: '' },
  keyField: { type: String, default: 'id' },
  emptyText: { type: String, default: '暂无数据' },
  clickable: { type: Boolean, default: false },
});
const emit = defineEmits(['row-click']);

function rowKeyOf(row, i) {
  return row?.[props.keyField] ?? row?.id ?? i;
}
function onCardClick(row) {
  emit('row-click', row);
}
</script>

<style scoped>
.data-cards { display: flex; flex-direction: column; gap: 10px; }
.data-card { border: 1px solid #eef2f5; border-radius: 10px; padding: 10px 12px; background: #fff; }
.data-card.clickable { cursor: pointer; }
.data-card.clickable:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.dc-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.dc-title { font-size: 14px; font-weight: 600; word-break: break-all; }
.dc-tags { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; flex: none; }
.dc-body { margin-top: 8px; display: flex; flex-direction: column; gap: 5px; }
.dc-item { display: flex; gap: 8px; align-items: baseline; font-size: 13px; }
.dc-label { color: var(--text-3); flex: none; min-width: 62px; font-size: 12px; }
.dc-value { color: var(--text-1); word-break: break-all; }
.dc-actions { margin-top: 10px; display: flex; gap: 6px; flex-wrap: wrap; }
</style>
