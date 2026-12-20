import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';

let savedInitialConfig: string | null = null;

export default defineConfig({
  srcDir: 'src',
  publicDir: '../public',
  outDir: '../../extension',
  outDirTemplate: '.',
  modules: ['@wxt-dev/module-react'],
  hooks: {
    'build:before': (wxt) => {
      const configPath = resolve(wxt.config.outDir, 'initial-config.json');
      savedInitialConfig = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null;
    },
    'build:done': (wxt) => {
      if (savedInitialConfig !== null) {
        const configPath = resolve(wxt.config.outDir, 'initial-config.json');
        writeFileSync(configPath, savedInitialConfig, 'utf8');
        savedInitialConfig = null;
      }
      const manifestPath = resolve(wxt.config.outDir, 'manifest.json');
      if (existsSync(manifestPath)) {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
        writeFileSync(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
      }
    },
  },
  manifest: {
    name: '艦これ 終了予定通知',
    description: 'ゲームから受動観測した情報と終了予定を表示し、中央サーバーへ送信します。',
    version: '1.0.0',
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    action: {
      default_title: '艦これ 終了予定通知',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
      },
    },
    permissions: ['storage', 'alarms'],
    host_permissions: [
      'https://*.workers.dev/*',
      'http://127.0.0.1/*',
      'http://localhost/*',
    ],
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'self'; connect-src https://*.workers.dev http://127.0.0.1:* http://localhost:*;",
    },
  },
});
