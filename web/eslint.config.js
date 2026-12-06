import js from '@eslint/js';
import pluginVue from 'eslint-plugin-vue';
import globals from 'globals';

export default [
  { ignores: ['dist/**', 'node_modules/**', 'test/responsive/report/**'] },
  js.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    languageOptions: {
      globals: { ...globals.browser },
    },
    rules: {
      // 视图文件多为 index.vue，单文件名不含组件语义
      'vue/multi-word-component-names': 'off',
      // 存量模板为「单行多属性」风格；排版类规则关闭，避免一次 3000+ 处的重排版 diff。
      // 语义类规则（no-unused-vars、no-undef、vue/require-vaild-* 等）保持启用
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-self-closing': 'off',
      'vue/first-attribute-linebreak': 'off',
      'vue/html-indent': 'off',
      'vue/html-closing-bracket-newline': 'off',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
];
