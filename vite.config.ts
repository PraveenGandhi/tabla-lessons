import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/**
 * Firebase builds must not ship the static PDFs/index: those files are the
 * source for the local/offline mode and the seed scripts. Firestore rules are
 * meaningless if the same PDFs are also reachable at /lessons/0027/lesson.pdf.
 */
function stripStaticContent(): Plugin {
  return {
    name: 'strip-static-content',
    apply: 'build',
    closeBundle() {
      if (!fs.existsSync('public/config/firebase.json')) return;
      for (const dir of ['dist/lessons', 'dist/data']) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      console.log('Firebase build: removed static lessons and library.json from dist.');
    },
  };
}

export default defineConfig({
  base: './',
  server: { host: true },
  // The admin app keeps Eta .html templates in server/; they are not Vite entries.
  optimizeDeps: { entries: ['index.html'] },
  build: { target: 'es2022' },
  plugins: [stripStaticContent()],
});
