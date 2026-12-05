/**
 * أدوات مشتركة لشاشات مشاريع العميل (قائمة المشاريع ولوحة المشروع)
 */
const PW = {
  esc(v) { return window.ClientApp.escape(v); },

  // البيئة الحالية تُعرف من عنوان الخادم الذي حُمّلت منه الواجهة
  environment() {
    const host = (location.hostname || '').toLowerCase();
    if (host.includes('staging')) return 'staging';
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost')) return 'local';
    return 'production';
  },

  envRibbon() {
    const env = this.environment();
    if (env === 'production') return '';
    const text = env === 'staging' ? 'نسخة تجريبية (Staging) — البيانات للاختبار فقط' : 'نسخة تطوير محلية';
    return `<div class="pw-env-ribbon is-visible" role="note">${text}</div>`;
  },

  header({ back = '', title = '' } = {}) {
    const backBtn = back
      ? `<a class="pw-icon-btn" href="${this.esc(back)}" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></a>`
      : '<span class="pw-icon-btn is-placeholder" aria-hidden="true"></span>';
    return `${this.envRibbon()}
      <header class="pw-header">
        ${backBtn}
        <div class="pw-header__brand">
          <img src="images/logo_clean.png" alt="رواسي عدن" onerror="this.style.display='none'">
          ${title ? `<span>${this.esc(title)}</span>` : ''}
        </div>
        <a class="pw-icon-btn" href="notifications.html" aria-label="الإشعارات"><i class="fa-solid fa-bell"></i><span id="notifBadgeDot" class="badge-dot" style="display:none"></span></a>
      </header>`;
  },

  async refreshBadge() {
    try {
      const data = await window.ClientAPI.get('/notifications');
      if (data && data.unread_count > 0) {
        const dot = document.getElementById('notifBadgeDot');
        if (dot) dot.style.display = 'block';
      }
    } catch { /* الشارة اختيارية */ }
  },

  // أرقام لاتينية مع فواصل الآلاف كما في التصميم
  num(v, digits = 0) {
    if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '—';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
  },
  money(v, currency = 'ر.ي') { return v === null || v === undefined ? '—' : `${this.num(v, 2)} ${currency}`; },
  pct(v) { return v === null || v === undefined ? '—' : `${Math.round(Number(v) || 0)}%`; },
  date(v) {
    if (!v) return '—';
    const s = String(v);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
  },
  clamp(v) { return Math.max(0, Math.min(100, Number(v) || 0)); },

  status(s) {
    const map = {
      active: ['is-active', 'قيد التنفيذ'], 'in_progress': ['is-active', 'قيد التنفيذ'], 'نشط': ['is-active', 'قيد التنفيذ'],
      completed: ['is-completed', 'مكتمل'], 'مكتمل': ['is-completed', 'مكتمل'],
      paused: ['is-paused', 'متوقف'], suspended: ['is-paused', 'متوقف'], 'متوقف': ['is-paused', 'متوقف'],
      cancelled: ['is-paused', 'ملغي']
    };
    const [cls, label] = map[s] || ['is-planning', 'في الإعداد'];
    return `<span class="pw-status ${cls}">${label}</span>`;
  },

  // نافذة سفلية للتفاصيل (تُنشأ مرة واحدة)
  openSheet(html) {
    let backdrop = document.getElementById('pwSheet');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'pwSheet';
      backdrop.className = 'pw-sheet-backdrop';
      backdrop.innerHTML = '<div class="pw-sheet" role="dialog" aria-modal="true"></div>';
      backdrop.addEventListener('click', e => { if (e.target === backdrop) PW.closeSheet(); });
      document.addEventListener('keydown', e => { if (e.key === 'Escape') PW.closeSheet(); });
      document.body.appendChild(backdrop);
    }
    backdrop.querySelector('.pw-sheet').innerHTML = `<div class="pw-sheet__grip"></div>${html}`;
    backdrop.classList.add('is-open');
    document.body.style.overflow = 'hidden';
    // زر الرجوع في أندرويد يغلق النافذة بدل مغادرة الصفحة
    if (!history.state || !history.state.pwSheet) history.pushState({ pwSheet: true }, '');
  },
  closeSheet(fromPop = false) {
    const backdrop = document.getElementById('pwSheet');
    if (!backdrop || !backdrop.classList.contains('is-open')) return;
    backdrop.classList.remove('is-open');
    document.body.style.overflow = '';
    if (!fromPop && history.state && history.state.pwSheet) history.back();
  },

  sheetHead(title, sub = '', icon = '') {
    return `<div class="pw-sheet__head">
      ${icon ? `<div class="pw-row__icon"><i class="fa-solid ${this.esc(icon)}"></i></div>` : ''}
      <h3>${sub ? `<small>${this.esc(sub)}</small>` : ''}${this.esc(title)}</h3>
      <button class="pw-icon-btn" type="button" onclick="PW.closeSheet()" aria-label="إغلاق"><i class="fa-solid fa-xmark"></i></button>
    </div>`;
  },

  // حقول التفاصيل: [{label, value, wide, num}] — الحقول الفارغة لا تُعرض
  fields(list) {
    const rows = list.filter(f => f && f.value !== null && f.value !== undefined && String(f.value).trim() !== '' && f.value !== '—');
    if (!rows.length) return '<p class="pw-muted">لا توجد تفاصيل إضافية.</p>';
    return `<div class="pw-fields">${rows.map(f => `
      <div class="pw-field${f.wide ? ' wide' : ''}"><small>${this.esc(f.label)}</small><b class="${f.num ? 'num' : ''}">${this.esc(f.value)}</b></div>`).join('')}</div>`;
  },

  locked(text) {
    return `<div class="pw-locked"><i class="fa-solid fa-lock"></i>${this.esc(text || 'لا تملك صلاحية عرض هذا القسم. يمكن لمالك الحساب منحك الصلاحية.')}</div>`;
  },
  empty(text, icon = 'fa-inbox') {
    return `<div class="pw-locked"><i class="fa-solid ${this.esc(icon)}"></i>${this.esc(text)}</div>`;
  }
};

window.addEventListener('popstate', () => PW.closeSheet(true));
window.PW = PW;
