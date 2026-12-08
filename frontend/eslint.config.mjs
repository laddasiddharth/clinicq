import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Phase 5.2: system fonts only, no images except inline SVG (patient pages on cheap phones, Slow 4G).
  // The one exception is the landing page's screenshots (src/app/page.tsx, D-49), disabled per line.
  {
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'next/image', message: 'No images: use inline SVG (Phase 5.2).' }],
          patterns: [
            {
              group: ['next/font', 'next/font/*'],
              message: 'No web fonts: the system font stack is in globals.css (Phase 5.2).',
            },
          ],
        },
      ],
      '@next/next/no-img-element': 'error',
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
]);

export default eslintConfig;
