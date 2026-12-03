// 需要 package.json 里 "type": "module"（模板已带）；CommonJS 项目改名为 commitlint.config.mjs
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-max-length': [2, 'always', 72],
    'subject-max-length': [2, 'always', 50],
  },
}
