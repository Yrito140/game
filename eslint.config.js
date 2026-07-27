// Минимальный конфиг ESLint 9 (flat config) — без плагинов и сборщика.
// Запуск: npm run lint  (или npx eslint js)
export default [
  {
    files: ['js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        window: 'readonly',
        document: 'readonly',
        performance: 'readonly',
        requestAnimationFrame: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        AudioContext: 'readonly',
        webkitAudioContext: 'readonly',
        console: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-const-assign': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-class-members': 'error',
      'no-unreachable': 'warn',
      'no-self-assign': 'warn',
      eqeqeq: ['warn', 'smart'],
    },
  },
];
