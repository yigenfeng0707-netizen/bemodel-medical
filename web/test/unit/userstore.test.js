// 登录态存储（R4-2）：pinia user store 的持久化、角色 getters 与登出清理
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('../../src/api', () => ({
  logout: vi.fn(async () => ({ code: 0 })),
}));

import { useUserStore } from '../../src/store/user.js';

describe('user store 登录态存储', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
  });

  it('loginSuccess 写入 store 并持久化到 localStorage', () => {
    const s = useUserStore();
    s.loginSuccess({ token: 'tok-1', username: 'admin', displayName: '管理员', role: 'ADMIN' });
    expect(s.token).toBe('tok-1');
    expect(s.user).toEqual({ username: 'admin', displayName: '管理员', role: 'ADMIN' });
    expect(localStorage.getItem('bemodel_token')).toBe('tok-1');
    expect(JSON.parse(localStorage.getItem('bemodel_user')).role).toBe('ADMIN');
    expect(s.isLoggedIn).toBe(true);
  });

  it('角色 getters：VIEWER 只读、REVIEWER 可评审、角色文案与标签', () => {
    const s = useUserStore();
    s.loginSuccess({ token: 't', username: 'v', displayName: 'v', role: 'VIEWER' });
    expect(s.isViewer).toBe(true);
    expect(s.canReview).toBe(false);
    expect(s.roleText).toBe('只读');
    expect(s.roleTagType).toBe('info');

    const s2 = useUserStore();
    s2.$patch({ user: { username: 'r', role: 'REVIEWER' } });
    expect(s2.canReview).toBe(true);
    expect(s2.roleText).toBe('评审员');
  });

  it('未知角色回退原文案与 info 标签', () => {
    const s = useUserStore();
    s.$patch({ user: { username: 'x', role: 'AUDITOR' } });
    expect(s.roleText).toBe('AUDITOR');
    expect(s.roleTagType).toBe('info');
  });

  it('logout 清空 store 与 localStorage（服务端吊销失败也不阻塞）', async () => {
    const s = useUserStore();
    s.loginSuccess({ token: 'tok-2', username: 'u', displayName: 'u', role: 'EDITOR' });
    const { logout } = await import('../../src/api');
    await s.logout();
    expect(logout).toHaveBeenCalled();
    expect(s.token).toBe('');
    expect(s.user).toBeNull();
    expect(localStorage.getItem('bemodel_token')).toBeNull();
    expect(localStorage.getItem('bemodel_user')).toBeNull();
    expect(s.isLoggedIn).toBe(false);
  });
});
