import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['.tools/**', 'coverage/**', 'dist/**', 'eslint.config.js', 'node_modules/**'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['tests/helpers/admin-socket-process.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
);
