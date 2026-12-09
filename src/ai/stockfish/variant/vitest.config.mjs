import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {include: ['src/ai/stockfish/variant/compatibility.test.mjs'], environment: 'node'},
});
