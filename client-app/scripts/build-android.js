#!/usr/bin/env node
/**
 * بناء تطبيق العملاء لأندرويد لبيئة أو أكثر.
 *
 *   node scripts/build-android.js                 → staging و production (debug)
 *   node scripts/build-android.js staging         → نسخة الاختبار فقط
 *   node scripts/build-android.js production release
 *
 * كل نسخة تفتح الواجهة مباشرة من خادم Railway الخاص ببيئتها (server.url)،
 * فأي تحديث يُنشر على Railway يظهر في التطبيق دون إعادة بناء APK.
 * الصفحة المحلية الوحيدة المضمّنة هي offline.html وتظهر عند انقطاع الاتصال.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const appDir = path.resolve(__dirname, '..');
const androidDir = path.join(appDir, 'android');
const environments = JSON.parse(fs.readFileSync(path.join(appDir, 'environments.json'), 'utf8'));
const baseConfig = JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8'));

const args = process.argv.slice(2);
const buildType = args.includes('release') ? 'release' : 'debug';
const requested = args.filter(a => a !== 'release' && a !== 'debug');
const envNames = requested.length ? requested : Object.keys(environments);
for (const name of envNames) {
  if (!environments[name]) {
    console.error(`بيئة غير معروفة: ${name}. المتاح: ${Object.keys(environments).join(', ')}`);
    process.exit(1);
  }
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const isWin = process.platform === 'win32';

function run(cmd, cmdArgs, opts = {}) {
  console.log(`\n> ${cmd} ${cmdArgs.join(' ')}`);
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', shell: isWin, ...opts });
  if (r.status !== 0) {
    console.error(`فشل الأمر: ${cmd} ${cmdArgs.join(' ')}`);
    process.exit(r.status || 1);
  }
}

// Capacitor 9 يحتاج JDK 21 أو أحدث؛ نستخدم JAVA_HOME إن كان مضبوطاً وإلا نبحث في ~/.jdks
function javaEnv() {
  const env = { ...process.env };
  if (!env.JAVA_HOME) {
    const jdks = path.join(os.homedir(), '.jdks');
    const found = fs.existsSync(jdks) && fs.readdirSync(jdks).filter(d => /^jdk-2[1-9]/.test(d)).sort().pop();
    if (found) env.JAVA_HOME = path.join(jdks, found);
  }
  if (env.JAVA_HOME) env.PATH = `${path.join(env.JAVA_HOME, 'bin')}${path.delimiter}${env.PATH}`;
  return env;
}

// 1) نسخ ملفات الويب والإضافات إلى مشروع أندرويد (المصدر المشترك لكل النسخ)
run('npx', ['cap', 'sync', 'android'], { cwd: appDir });

// 2) إعداد خاص لكل بيئة يتقدّم على الإعداد العام عند البناء
for (const name of envNames) {
  const env = environments[name];
  const assets = path.join(androidDir, 'app', 'src', name, 'assets');
  fs.mkdirSync(path.join(assets, 'public'), { recursive: true });
  const config = {
    ...baseConfig,
    appName: env.appName,
    server: { ...(baseConfig.server || {}), url: env.serverUrl, cleartext: false, errorPath: 'offline.html' }
  };
  fs.writeFileSync(path.join(assets, 'capacitor.config.json'), JSON.stringify(config, null, 2) + '\n');
  fs.writeFileSync(path.join(assets, 'public', 'app-env.js'),
    `window.RAWASI_ENV = ${JSON.stringify({ name, label: env.label, serverUrl: env.serverUrl })};\n`);
  console.log(`✓ ${name}: يفتح ${env.serverUrl}`);
}

// 3) بناء ملفات APK
const tasks = envNames.map(n => `assemble${cap(n)}${cap(buildType)}`);
// المسار كاملاً وبين علامتي تنصيص: مجلد المشروع يحتوي مسافات وحروفاً عربية
const gradlew = path.join(androidDir, isWin ? 'gradlew.bat' : 'gradlew');
run(isWin ? `"${gradlew}"` : gradlew, [...tasks, '--console=plain'], { cwd: androidDir, env: javaEnv() });

// 4) نسخ الملفات الناتجة بأسماء واضحة إلى client-app/dist
const dist = path.join(appDir, 'dist');
fs.mkdirSync(dist, { recursive: true });
for (const name of envNames) {
  const outDir = path.join(androidDir, 'app', 'build', 'outputs', 'apk', name, buildType);
  const apk = fs.existsSync(outDir) && fs.readdirSync(outDir).find(f => f.endsWith('.apk'));
  if (!apk) { console.error(`لم يُعثر على APK لـ ${name} في ${outDir}`); process.exit(1); }
  const target = path.join(dist, `rawasi-client-${name}-${buildType}.apk`);
  fs.copyFileSync(path.join(outDir, apk), target);
  console.log(`✓ ${target}`);
}
