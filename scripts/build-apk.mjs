import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rawUrl = process.argv[2]?.trim().replace(/\/+$/, '');
if (!rawUrl || !/^https?:\/\/.+/.test(rawUrl)) {
  console.error('Usage: node scripts/build-apk.mjs https://your-app.onrender.com');
  process.exit(1);
}

const wsUrl = rawUrl.replace(/^http/i, 'ws') + '/ws';
const envProdPath = path.resolve('client', '.env.production');
fs.writeFileSync(
  envProdPath,
  `VITE_API_URL=${rawUrl}/api\nVITE_WS_URL=${wsUrl}\nVITE_APP_NAME=SafeCircle AI\n`,
  'utf8'
);
console.log(`[APK Build] Configured production server: ${rawUrl}`);

execSync('npm run build --prefix client', { stdio: 'inherit' });
execSync('npx cap sync android', { cwd: path.resolve('client'), stdio: 'inherit' });

const isWin = process.platform === 'win32';
const jbr = 'C:\\Program Files\\Android\\Android Studio\\jbr';
const env = { ...process.env };
if (isWin && fs.existsSync(path.join(jbr, 'bin', 'java.exe'))) {
  env.JAVA_HOME = jbr;
}
const gradleCmd = isWin ? '.\\gradlew.bat assembleDebug --no-daemon' : './gradlew assembleDebug --no-daemon';
execSync(gradleCmd, { cwd: path.resolve('client', 'android'), env, stdio: 'inherit' });

const builtApk = path.resolve('client', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const destApk = path.resolve('SafeCircle-AI.apk');
fs.copyFileSync(builtApk, destApk);
console.log(`[APK Build] Done! Saved: ${destApk}`);
