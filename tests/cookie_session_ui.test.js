/**
 * جلسة الموظف في كوكي HttpOnly: لا تقرأ الواجهة رمز الجلسة من التخزين، و Auth متاح عبر window
 * (سبب رسالة "يرجى تسجيل الدخول أولاً" في تبويبات الرقابة الذكية 17-20 رغم تسجيل الدخول)
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('no staff screen reads the session token from browser storage', () => {
  const offenders = [];
  for (const f of fs.readdirSync(path.join(root, 'js')).filter(n => n.endsWith('.js'))) {
    const src = read('js/' + f);
    // auth.js وحده يحذف الرمز القديم من التخزين لترحيله إلى الكوكي
    const reads = src.match(/(?:session|local)Storage\.getItem\(\s*['"]rawasi_token['"]\s*\)/g) || [];
    if (reads.length) offenders.push(`${f} (${reads.length})`);
    if (/[?&]token=\$\{/.test(src)) offenders.push(`${f} puts the session token in a URL`);
  }
  assert.deepEqual(offenders, []);
});

test('Auth is reachable as window.Auth and reports a cookie session as logged in', () => {
  assert.match(read('js/auth.js'), /^window\.Auth = Auth;$/m);
  const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const context = { sessionStorage: store(), localStorage: store(), document: { getElementById: () => null }, console };
  context.window = context;
  context.window.addEventListener = () => {};
  context.fetch = async () => ({ headers: { get: () => null } });
  vm.createContext(context);
  vm.runInContext(read('js/auth.js'), context);
  const Auth = context.window.Auth;
  assert.ok(Auth, 'window.Auth is missing');
  assert.equal(Auth.isLoggedIn(), false);
  Auth._storeSession({ user: { id: 1, username: 'admin' }, sessionId: 's1' });
  assert.equal(Auth.isLoggedIn(), true);
});

test('the smart-completion tabs ask the server instead of showing the login card for a cookie session', async () => {
  const panes = {};
  const requests = [];
  const context = {
    console,
    App: new Proxy({}, { get: () => v => String(v ?? '') }),
    sessionStorage: { getItem: () => null }, localStorage: { getItem: () => null },
    document: { getElementById: id => (panes[id] = panes[id] || { innerHTML: '' }) },
  };
  context.window = context;
  context.window.Auth = { isLoggedIn: () => true, token: 'cookie-session' };
  context.window.fetch = async (url, opts) => { requests.push({ url, opts }); return { status: 200, json: async () => ({ success: true, data: { sources: {} } }) }; };
  vm.createContext(context);
  vm.runInContext(read('js/project_control_ui.js') + '\nwindow.ProjectControlUI = ProjectControlUI;', context);
  const ui = context.window.ProjectControlUI;
  await ui.renderSmartCompletion(7);
  assert.ok(!panes['hubPane_smart-completion'].innerHTML.includes('يرجى تسجيل الدخول أولاً'));
  assert.equal(requests[0].url, '/api/project-control/7/completion');
  assert.equal(requests[0].opts.headers, undefined, 'no fake Bearer header is sent');

  // الخادم هو الحكم: 401 يعرض بطاقة تسجيل الدخول
  context.window.fetch = async () => ({ status: 401, json: async () => ({}) });
  await ui.renderSmartCompletion(7);
  assert.ok(panes['hubPane_smart-completion'].innerHTML.includes('يرجى تسجيل الدخول أولاً'));
});
