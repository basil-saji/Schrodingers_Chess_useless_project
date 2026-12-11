import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {include: ['src/ai/fairy/variant/compatibility.test.mjs'], environment: 'node'},
});
