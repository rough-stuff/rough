import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    rules: {
      'arrow-parens': ['error', 'always'],
      'prefer-const': 'error',
      'no-eval': 'error',
      'no-trailing-spaces': 'error',
      'no-var': 'error',
      'quotes': ['error', 'single', { allowTemplateLiterals: true }],
      'semi': 'error',
      'comma-dangle': ['error', 'always-multiline'],
      'eqeqeq': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-inferrable-types': 'off',
    },
  },
  {
    files: ['tests/**/*.mjs', 'benchmarks/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        window: 'readonly',
        performance: 'readonly',
      },
    },
  },
  {
    ignores: ['bin/**', 'bundled/**', 'node_modules/**', 'benchmarks/baselines/**'],
  },
);
