import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.js';

export default mergeConfig(
  viteConfig,
  defineConfig({
    resolve: { conditions: ['browser'] },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.js'],
      // the page's styles are in the document: getComputedStyle tells what they set
      css: true,
      setupFiles: ['src/testing/setup.js'],
    },
  }),
);
