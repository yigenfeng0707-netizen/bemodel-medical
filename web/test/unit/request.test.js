// 请求拦截器（R4-2）：X-Token 注入、code 信封解包、401 清登录态并跳登录页
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

import { ElMessage } from 'element-plus';
import axios from 'axios';
import instance from '../../src/api/request.js';

// 用自定义 adapter 模拟 HTTP 层，直接测拦截器行为。
// 与内置 adapter 一致：非 2xx 必须 reject（携带 response），否则走不到错误拦截器
function withAdapter(handler) {
  instance.defaults.adapter = async (config) => {
    const { status, data } = await handler(config);
    const response = { data, status, statusText: String(status), headers: {}, config, request: {} };
    if (!axios.defaults.validateStatus(status)) {
      throw new axios.AxiosError(
        `Request failed with status code ${status}`,
        axios.AxiosError.ERR_BAD_REQUEST, config, {}, response,
      );
    }
    return response;
  };
}

describe('request 请求拦截器', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    location.href = 'http://localhost/';
  });

  it('有登录态时自动携带 X-Token 请求头', async () => {
    localStorage.setItem('bemodel_token', 'tok-abc');
    let seen = null;
    withAdapter(async (config) => { seen = config.headers; return { status: 200, data: { code: 0, data: { ok: 1 } } }; });
    const out = await instance.get('/ping');
    expect(seen['X-Token']).toBe('tok-abc');
    expect(out).toEqual({ ok: 1 });
  });

  it('code=0 解包 data；code!=0 弹错误并 reject', async () => {
    withAdapter(async () => ({ status: 200, data: { code: 500, msg: '业务失败', data: null } }));
    await expect(instance.get('/x')).rejects.toThrow('业务失败');
    expect(ElMessage.error).toHaveBeenCalledWith('业务失败');
  });

  it('401 清空本地登录态并跳转登录页（带 redirect）', async () => {
    localStorage.setItem('bemodel_token', 't');
    localStorage.setItem('bemodel_user', '{"username":"u"}');
    history.replaceState(null, '', '/ontology?tab=graph');
    withAdapter(async () => ({ status: 401, data: null }));
    await expect(instance.get('/x')).rejects.toBeTruthy();
    expect(localStorage.getItem('bemodel_token')).toBeNull();
    expect(localStorage.getItem('bemodel_user')).toBeNull();
    // jsdom 不实现跨文档导航，location.href 赋值只产生警告不生效，故仅断言登录态清理；
    // 跳转地址拼接逻辑见 request.js（/login?redirect=<当前路径+查询>）
  });

  it('网络错误兜底提示', async () => {
    withAdapter(async () => ({ status: 502, data: null }));
    await expect(instance.get('/x')).rejects.toBeTruthy();
    expect(ElMessage.error).toHaveBeenCalled();
  });
});
