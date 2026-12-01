<template>
  <el-container class="app-shell">
    <!-- 平板/电脑：常驻侧栏（平板自动收成图标栏） -->
    <el-aside v-if="!isMobile" :width="isTablet ? '64px' : '240px'" class="sidebar">
      <SideMenu :collapsed="isTablet" :miss-count="missCount" />
    </el-aside>

    <!-- 手机：抽屉式导航 -->
    <el-drawer v-model="menuOpen" direction="ltr" size="78%" :with-header="false" class="nav-drawer" aria-label="主导航">
      <SideMenu :miss-count="missCount" />
    </el-drawer>

    <el-container>
      <el-header class="topbar">
        <div class="topbar-left">
          <el-button v-if="isMobile" class="menu-btn" :icon="Menu" text aria-label="打开主导航菜单" @click="menuOpen = true" />
          <div class="topbar-title">
            <span class="page-title">{{ $route.meta.title }}</span>
            <span v-if="!isMobile" class="crumb">BeModel / {{ $route.meta.title }}</span>
            <span v-if="!isMobile && $route.meta.subtitle" class="subtitle">{{ $route.meta.subtitle }}</span>
          </div>
        </div>
        <div class="topbar-right">
          <span v-if="isDesktop" class="status-wrap"><span class="status-dot" />系统运行正常</span>
          <el-badge :value="unread || ''" :hidden="!unread" class="bell">
            <el-button :icon="Bell" text aria-label="巡检告警通知" @click="noticeOpen = true; loadNotices()" />
          </el-badge>
          <el-tag v-if="llmHealth && !isMobile" size="small" :type="llmHealth[0]?.healthy ? 'success' : 'info'" effect="plain">
            AI: {{ llmHealth[0]?.model }}{{ llmHealth.length > 1 ? (llmHealth[1]?.healthy ? '（备正常）' : '（备异常）') : '' }}
          </el-tag>
          <el-dropdown @command="onUserCmd">
            <span class="user-chip" role="button" tabindex="0" :aria-label="`当前用户 ${userStore.user?.displayName || ''}`">
              <span class="bm-avatar">{{ (userStore.user?.displayName || 'U').slice(0, 1) }}</span>
              <span v-if="!isMobile">{{ userStore.user?.displayName }}</span>
              <el-tag v-if="!isMobile" size="small" :type="userStore.roleTagType">{{ userStore.roleText }}</el-tag>
            </span>
            <template #dropdown><el-dropdown-menu><el-dropdown-item command="logout">退出登录</el-dropdown-item></el-dropdown-menu></template>
          </el-dropdown>
        </div>
      </el-header>
      <el-main class="main"><router-view /></el-main>
    </el-container>
  </el-container>

  <el-drawer v-model="noticeOpen" title="巡检告警" :size="isMobile ? '100%' : '480px'">
    <div class="mb12">
      <el-button size="small" type="primary" @click="runInspectNow">立即巡检</el-button>
      <el-button size="small" @click="readAll">全部已读</el-button>
    </div>
    <el-empty v-if="!notices.length" description="暂无告警" />
    <div v-for="n in notices" :key="n.id" class="notice-item" @click="readOne(n)">
      <div class="notice-title">
        <el-tag v-if="n.metric_code?.startsWith('RECON:')" size="small" type="warning">对账差异</el-tag>
        <el-tag v-else size="small" type="danger">指标告警</el-tag>
        {{ n.metric_name || n.metric_code }}
        <el-tag size="small" :type="n.status === '未读' ? 'danger' : 'info'">{{ n.status }}</el-tag>
      </div>
      <div class="notice-msg">{{ n.message }}</div>
      <div class="notice-time">{{ n.created_at }}</div>
    </div>
  </el-drawer>
</template>

<script setup>
import { ref, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { Bell, Menu } from '@element-plus/icons-vue';
import { useUserStore } from '../store/user';
import { noticeUnreadCount, noticeList, noticeRead, noticeReadAll, inspectRun, llmRoutes, listMisses } from '../api';
import { useBreakpoint } from '../composables/useBreakpoint';
import SideMenu from './SideMenu.vue';

const router = useRouter();
const userStore = useUserStore();
const { isMobile, isTablet, isDesktop } = useBreakpoint();
const unread = ref(0);
const missCount = ref(0);
const llmHealth = ref(null);
const noticeOpen = ref(false);
const menuOpen = ref(false);
const notices = ref([]);
let timer = null;

async function refresh() {
  try {
    const u = await noticeUnreadCount();
    unread.value = u.count;
    const m = await listMisses();
    missCount.value = m.pendingCount;
    llmHealth.value = await llmRoutes();
  } catch { /* silent */ }
}
async function loadNotices() {
  notices.value = (await noticeList({ pageSize: 50 })).list;
}
async function readOne(n) { if (n.status === '未读') { await noticeRead(n.id); await loadNotices(); await refresh(); } }
async function readAll() { await noticeReadAll(); await loadNotices(); await refresh(); }
async function runInspectNow() { const r = await inspectRun(); ElMessage.success(`巡检完成：评估 ${r.evaluated} 项，告警 ${r.alarmed} 项，新增通知 ${r.noticesCreated}`); await loadNotices(); await refresh(); }
async function onUserCmd(cmd) { if (cmd === 'logout') { await userStore.logout(); router.push('/login'); } }

onMounted(() => { refresh(); timer = setInterval(refresh, 60000); });
onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.sidebar { background: var(--sidebar-bg); display: flex; flex-direction: column; overflow: hidden; }
.topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  border-bottom: 1px solid #eef2f5;
  /* 高度交给 CSS：min-height 保持视觉一致，padding-top 给刘海屏状态栏让位 */
  height: auto;
  min-height: var(--topbar-height);
  padding: env(safe-area-inset-top, 0px) var(--page-pad-x) 0;
  background: #fff;
}
.topbar-left { display: flex; align-items: center; gap: 4px; min-width: 0; }
.topbar-title { display: flex; align-items: baseline; min-width: 0; }
.menu-btn { flex: none; margin-right: 2px; }
.crumb { margin-left: 12px; font-size: 12px; color: var(--text-3); }
.subtitle { margin-left: 12px; font-size: 12px; color: var(--text-3); }
.topbar-right { display: flex; align-items: center; gap: 14px; flex: none; }
.status-wrap { font-size: 12px; color: var(--text-2); display: flex; align-items: center; }
.user-chip { display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 13px; }
.bm-avatar { width: 28px; height: 28px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; }
.notice-item { padding: 10px 12px; border: 1px solid #eef2f5; border-radius: 8px; margin-bottom: 8px; cursor: pointer; }
.notice-title { font-size: 13px; font-weight: 600; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.notice-msg { font-size: 12px; color: var(--text-2); margin: 6px 0; }
.notice-time { font-size: 11px; color: var(--text-3); }
.main {
  background: #f6f8fa;
  padding: var(--page-pad-y) var(--page-pad-x);
  /* 底部手势条避让 */
  padding-bottom: calc(var(--page-pad-y) + env(safe-area-inset-bottom, 0px));
  overflow-y: auto; overflow-x: hidden;
}
</style>

<style>
/* 手机端抽屉导航：内边距归零，菜单铺满 */
.nav-drawer .el-drawer__body { padding: 0; overflow: hidden; }
</style>
