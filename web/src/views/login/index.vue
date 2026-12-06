<template>
  <div class="login-bg">
    <el-card class="login-card">
      <div class="brand">
        <div class="bm-avatar" style="width:44px;height:44px;border-radius:12px;font-size:18px;display:flex;align-items:center;justify-content:center;">Bm</div>
        <div>
          <div style="font-weight:700;font-size:18px">BeModel 医疗本体平台</div>
          <div style="font-size:12px;color:var(--text-3)">物理自治 · 逻辑统一 —— 复现版</div>
        </div>
      </div>

      <el-form v-if="mode === 'login'" @submit.prevent>
        <el-form-item>
          <el-input v-model="username" placeholder="邮箱 / 用户名" @keyup.enter="doLogin" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="password" type="password" show-password placeholder="密码" @keyup.enter="doLogin" />
        </el-form-item>
        <el-button type="primary" style="width:100%" :loading="loading" @click="doLogin">登 录</el-button>
        <div v-if="regOpen" class="switch-line">还没有账号？<el-link type="primary" :underline="false" @click="mode = 'register'">邮箱注册</el-link></div>
      </el-form>

      <el-form v-else @submit.prevent>
        <el-form-item>
          <el-input v-model="regEmail" placeholder="邮箱" @keyup.enter="doRegister" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="regName" placeholder="昵称（可选）" @keyup.enter="doRegister" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="regPwd" type="password" show-password placeholder="密码（至少 12 位，不含邮箱）" @keyup.enter="doRegister" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="regPwd2" type="password" show-password placeholder="确认密码" @keyup.enter="doRegister" />
        </el-form-item>
        <el-button type="primary" style="width:100%" :loading="loading" @click="doRegister">注册并登录</el-button>
        <div class="switch-line">已有账号？<el-link type="primary" :underline="false" @click="mode = 'login'">返回登录</el-link></div>
      </el-form>

      <div class="demo-accounts">{{ regOpen
        ? '注册账号为只读权限（VIEWER）；演示账号与角色权限见项目 README「演示账号」表（评审材料同）。'
        : '自助注册暂未开放（试用期），账号由管理员创建；演示账号见 README「演示账号」表。' }}</div>
    </el-card>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { login, register } from '../../api';
import { useUserStore } from '../../store/user';

const router = useRouter();
const route = useRoute();
const userStore = useUserStore();

const mode = ref('login');
const username = ref('');
const password = ref('');
const regEmail = ref('');
const regName = ref('');
const regPwd = ref('');
const regPwd2 = ref('');
const loading = ref(false);
// 注册开关由服务端 /api/health 下发（R4-5，D3 决策：试用期默认关闭）
const regOpen = ref(false);
onMounted(async () => {
  try {
    const d = await fetch('/api/health').then((r) => r.json());
    regOpen.value = !!d?.data?.registration;
  } catch { /* 探测失败按关闭处理，注册入口隐藏 */ }
});

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function enter() {
  router.push(route.query.redirect || '/');
}

async function doLogin() {
  loading.value = true;
  try {
    const data = await login({ username: username.value, password: password.value });
    userStore.loginSuccess(data);
    enter();
  } finally { loading.value = false; }
}

async function doRegister() {
  const email = regEmail.value.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) { ElMessage.warning('请输入正确的邮箱地址'); return; }
  if (regPwd.value.length < 12) { ElMessage.warning('密码至少 12 位'); return; }
  if (regPwd.value !== regPwd2.value) { ElMessage.warning('两次输入的密码不一致'); return; }
  loading.value = true;
  try {
    await register({ username: email, password: regPwd.value, displayName: regName.value.trim() });
    ElMessage.success('注册成功，已自动登录');
    const data = await login({ username: email, password: regPwd.value });
    userStore.loginSuccess(data);
    enter();
  } finally { loading.value = false; }
}
</script>

<style scoped>
.login-bg {
  min-height: 100vh; min-height: 100dvh;
  display: flex; align-items: center; justify-content: center;
  background: linear-gradient(135deg, #16222f 0%, #1d3a47 55%, #226b62 100%);
  padding: calc(16px + env(safe-area-inset-top, 0px)) 16px calc(16px + env(safe-area-inset-bottom, 0px));
}
.login-card { width: 400px; max-width: 100%; border-radius: 16px; }
.brand { display: flex; gap: 12px; align-items: center; margin-bottom: 20px; }
.switch-line { margin-top: 12px; font-size: 12px; color: var(--text-3); text-align: center; }
.demo-accounts { margin-top: 16px; font-size: 11px; color: var(--text-3); line-height: 1.8; }
</style>
