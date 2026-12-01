<template>
  <div class="side-menu" :class="{ collapsed }">
    <div class="logo">
      <div class="logo-badge">Bm</div>
      <div v-if="!collapsed" class="logo-text">
        <div class="logo-title">BeModel</div>
        <div class="logo-sub">医疗本体平台</div>
      </div>
    </div>
    <el-menu
      :default-active="$route.path"
      router
      :collapse="collapsed"
      :collapse-transition="false"
      background-color="#1a2332"
      text-color="#8fa3b8"
      active-text-color="#ffffff"
      class="menu"
    >
      <el-menu-item index="/architecture"><el-icon><Platform /></el-icon><template #title>架构全貌</template></el-menu-item>
      <div class="menu-group">核心功能</div>
      <el-menu-item index="/ontology"><el-icon><Collection /></el-icon><template #title>本体管理</template></el-menu-item>
      <el-menu-item index="/datasource"><el-icon><Connection /></el-icon><template #title>数据源绑定</template></el-menu-item>
      <el-menu-item index="/glossary"><el-icon><Notebook /></el-icon><template #title>统一口径</template></el-menu-item>
      <el-menu-item index="/knowledge"><el-icon><Reading /></el-icon><template #title>知识库</template></el-menu-item>
      <el-menu-item index="/ask"><el-icon><ChatDotRound /></el-icon><template #title>智能问数</template></el-menu-item>
      <el-menu-item index="/link"><el-icon><Share /></el-icon><template #title>链路追溯</template></el-menu-item>
      <el-menu-item index="/trace"><el-icon><Connection /></el-icon><template #title>证据链</template></el-menu-item>
      <el-menu-item index="/gov"><el-icon><Stamp /></el-icon><template #title>数据治理</template></el-menu-item>
      <div class="menu-group">应用场景</div>
      <el-menu-item index="/flow"><el-icon><Tickets /></el-icon><template #title>医嘱闭环</template></el-menu-item>
      <el-menu-item index="/clinical"><el-icon><FirstAidKit /></el-icon><template #title>临床决策</template></el-menu-item>
      <el-menu-item index="/cs"><el-icon><Service /></el-icon><template #title>AI客服</template></el-menu-item>
      <el-menu-item index="/value"><el-icon><DataAnalysis /></el-icon><template #title>价值实证</template></el-menu-item>
      <el-menu-item index="/lab"><el-icon><DataAnalysis /></el-icon><template #title>AI查询比对</template></el-menu-item>
      <div class="menu-group">本体演化</div>
      <el-menu-item index="/evolve">
        <el-icon><Opportunity /></el-icon>
        <template #title>
          概念缺口
          <el-badge v-if="missCount" :value="missCount" class="menu-badge" />
        </template>
      </el-menu-item>
      <el-menu-item index="/drift"><el-icon><Aim /></el-icon><template #title>语义漂移</template></el-menu-item>
    </el-menu>
    <div v-if="!collapsed" class="sidebar-footer">v0.1.0 · 复现版<br />© 2026 BeModel Team</div>
  </div>
</template>

<script setup>
import { Platform, Collection, Connection, Notebook, Reading, ChatDotRound, Share, Stamp, Tickets, FirstAidKit, Service, DataAnalysis, Opportunity, Aim } from '@element-plus/icons-vue';

defineProps({
  /** 平板窄屏下的图标栏模式 */
  collapsed: { type: Boolean, default: false },
  missCount: { type: Number, default: 0 },
});
</script>

<style scoped>
.side-menu { display: flex; flex-direction: column; height: 100%; background: var(--sidebar-bg); }
.logo { display: flex; align-items: center; gap: 10px; padding: 18px 16px 14px; color: #fff; }
.side-menu.collapsed .logo { padding: 18px 0 14px; justify-content: center; }
.logo-badge { flex: none; width: 36px; height: 36px; border-radius: 10px; background: linear-gradient(135deg, #2d8a7e, #3ba396); display: flex; align-items: center; justify-content: center; font-weight: 700; }
.logo-title { font-weight: 700; font-size: 15px; }
.logo-sub { font-size: 11px; color: #8fa3b8; }
.menu { border-right: none; flex: 1; overflow-y: auto; overflow-x: hidden; }
.side-menu.collapsed .menu-group { display: none; }
.menu-group { padding: 12px 20px 4px; font-size: 11px; color: #5a6b7d; letter-spacing: 2px; }
.menu-badge { margin-left: 8px; }
.sidebar-footer { padding: 12px 16px; font-size: 11px; color: #5a6b7d; line-height: 1.8; }
</style>
