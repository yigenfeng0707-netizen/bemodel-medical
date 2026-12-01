import { createApp } from 'vue';
import { createPinia } from 'pinia';
import {
  ElAlert, ElBadge, ElButton, ElCard, ElCheckbox, ElCol, ElCollapse, ElContainer,
  ElDescriptions, ElDialog, ElDrawer, ElDropdown, ElEmpty, ElForm, ElIcon, ElInput,
  ElInputNumber, ElLink, ElMenu, ElPagination, ElProgress, ElRadio, ElRow, ElSelect,
  ElSkeleton, ElSteps, ElSwitch, ElTable, ElTabs, ElTag, ElTimeline, ElTooltip,
  ElTree, ElUpload,
  ElMessage, ElMessageBox,
  provideGlobalConfig,
} from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import 'element-plus/dist/index.css';
import App from './App.vue';
import router from './router';
import './styles/tokens.css';
import './styles.css';

// 生产级：按需注册组件，不整包安装 Element Plus。
// 整包安装会让首屏 JS 达到 ~346KB(gzip)，移动端弱网下不可接受；
// 这里只注册模板里真实用到的组件，组件内部依赖（如 table 的 scrollbar）由其自身模块带入。
//
// 注意：Element Plus 里下列子组件是 withNoopInstall（install 为空函数），
// 必须由父组件的 install 连带注册，不能单独 app.use：
//   ElContainer → ElAside/ElHeader/ElMain
//   ElCheckbox → ElCheckboxGroup        ElCollapse → ElCollapseItem
//   ElDescriptions → ElDescriptionsItem  ElDropdown → ElDropdownItem/ElDropdownMenu
//   ElForm → ElFormItem                  ElMenu → ElMenuItem
//   ElRadio → ElRadioButton/ElRadioGroup ElSelect → ElOption
//   ElSteps → ElStep                     ElTabs → ElTabPane
//   ElTable → ElTableColumn              ElTimeline → ElTimelineItem
// 因此清单里只列「有真实 install」的父组件。
const COMPONENTS = [
  ElAlert, ElBadge, ElButton, ElCard, ElCheckbox, ElCol, ElCollapse, ElContainer,
  ElDescriptions, ElDialog, ElDrawer, ElDropdown, ElEmpty, ElForm, ElIcon, ElInput,
  ElInputNumber, ElLink, ElMenu, ElPagination, ElProgress, ElRadio, ElRow, ElSelect,
  ElSkeleton, ElSteps, ElSwitch, ElTable, ElTabs, ElTag, ElTimeline, ElTooltip,
  ElTree, ElUpload,
];

const app = createApp(App);
app.use(createPinia()).use(router);
COMPONENTS.forEach((c) => app.use(c));
// 编程式组件（Message / MessageBox）需挂到全局，否则 ElMessage(...) 调用会失效
app.use(ElMessage);
app.use(ElMessageBox);
// 中文语言包（等价于整包安装时的 locale: zhCn）
provideGlobalConfig({ locale: zhCn }, app, true);
app.mount('#app');
