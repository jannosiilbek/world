import nx from '@nx/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  { ignores: ['**/dist', '**/out-tsc', '**/vite.config.*.timestamp*', '**/vitest.config.*.timestamp*'] },
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: [],
          depConstraints: [
            { sourceTag: 'layer:core', onlyDependOnLibsWithTags: [] },
            { sourceTag: 'layer:input', onlyDependOnLibsWithTags: [] },
            { sourceTag: 'layer:controllers', onlyDependOnLibsWithTags: ['layer:core', 'layer:input'] },
            { sourceTag: 'layer:entities', onlyDependOnLibsWithTags: ['layer:core'] },
            {
              sourceTag: 'layer:world',
              onlyDependOnLibsWithTags: ['layer:core', 'layer:input', 'layer:controllers', 'layer:entities'],
            },
            {
              sourceTag: 'layer:app',
              onlyDependOnLibsWithTags: [
                'layer:core',
                'layer:input',
                'layer:controllers',
                'layer:entities',
                'layer:world',
              ],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
