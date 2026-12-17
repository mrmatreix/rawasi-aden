/**
 * لوحة مشروع العميل: الرئيسية + المراحل + المالية + المستندات + التقارير + المراسلات
 * البيانات تأتي من طلب واحد: GET /api/client-portal/projects/:id/workspace
 * التنقل بين الأقسام عبر الـ hash (#phases ...) فيعمل زر الرجوع في أندرويد طبيعياً.
 */
(function () {
  const projectId = new URLSearchParams(location.search).get('id');
  let WS = null;               // رد الخادم
  let lastRoute = null;
  let invoicePdfUrl;
  window.addEventListener('pagehide', () => {
    if (invoicePdfUrl) URL.revokeObjectURL(invoicePdfUrl);
  });
  const ui = {                 // حالة الشرائح داخل كل قسم
    phases: 'list', finance: 'summary', documents: 'all', docFolder: null, docQuery: '',
    reports: 'weekly', messages: 'all', msgQuery: '', wiStatus: 'all'
  };
  let phasesTabChosen = false;   // اختار العميل تبويباً في المراحل بنفسه؟

  const SECTIONS = [
    { id: 'phases', label: 'المراحل', sub: 'التنفيذ والجدول الزمني', icon: 'fa-helmet-safety', perm: 'can_view_progress' },
    { id: 'finance', label: 'المالية', sub: 'المستخلصات والدفعات', icon: 'fa-coins', perm: ['can_view_invoices', 'can_view_payments'] },
    { id: 'documents', label: 'المستندات', sub: 'المخططات والعقود', icon: 'fa-folder-open', perm: null },
    { id: 'reports', label: 'التقارير', sub: 'اليومية والأسبوعية', icon: 'fa-chart-column', perm: 'can_view_reports' },
    { id: 'messages', label: 'المراسلات', sub: 'الخطابات والتواصل', icon: 'fa-envelope', perm: null }
  ];

  const $main = () => document.getElementById('pwMain');
  const can = perm => {
    if (!WS) return false;
    if (perm === null) return true;
    return (Array.isArray(perm) ? perm : [perm]).some(p => WS.permissions[p]);
  };
  const route = () => (location.hash || '#home').slice(1);

  document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('pwHeader').innerHTML = PW.header({ back: 'projects.html' });
    if (!(await ClientAuth.requireAuth())) return;
    if (!projectId) { location.replace('projects.html'); return; }
    window.addEventListener('hashchange', render);
    load();
  });

  async function load() {
    $main().innerHTML = ClientApp.skeletonCards(4, 'جاري تحميل بيانات المشروع');
    try {
      const data = await ClientAPI.get(`/projects/${encodeURIComponent(projectId)}/workspace`);
      if (!data.success) throw new Error(data.message);
      WS = data;
      document.title = `${data.project.name} - رواسي عدن`;
      render();
      PW.refreshBadge();
      if (data._fromOfflineCache) ClientApp.showToast('تعرض آخر نسخة محفوظة من بيانات المشروع', 'info');
    } catch (err) {
      $main().innerHTML = ClientApp.errorState(err.message || 'تعذر تحميل المشروع');
    }
  }

  function render() {
    if (!WS) return;
    const r = route();
    const section = SECTIONS.find(s => s.id === r);
    document.getElementById('pwHeader').innerHTML = PW.header({ back: section ? '#home' : 'projects.html' });
    renderNav(section ? section.id : null);
    document.body.classList.toggle('no-nav', !section);
    if (r !== lastRoute) { window.scrollTo(0, 0); lastRoute = r; }
    if (!section) return renderHome();
    const head = projectHead();
    if (!can(section.perm)) { $main().innerHTML = head + PW.locked(); return; }
    const views = { phases: renderPhases, finance: renderFinance, documents: renderDocuments, reports: renderReports, messages: renderMessages };
    $main().innerHTML = head + views[section.id]();
    PW.refreshBadge();
  }

  function renderNav(active) {
    const nav = document.getElementById('pwNav');
    nav.classList.toggle('pw-hidden', !active);
    nav.innerHTML = SECTIONS.map(s => `
      <a href="#${s.id}" class="${s.id === active ? 'is-active' : ''} ${can(s.perm) ? '' : 'is-locked'}" ${s.id === active ? 'aria-current="page"' : ''}>
        <i class="fa-solid ${s.icon}"></i><span>${s.label}</span>
      </a>`).join('');
  }

  function projectHead() {
    const p = WS.project;
    return `<div class="pw-project-head"><div class="code">${PW.esc(p.code || '')}</div><h2>${PW.esc(p.name)}</h2></div>`;
  }

  // =================== الرئيسية ===================
  function renderHome() {
    const p = WS.project;
    const contract = WS.contract || {};
    const progressHidden = p.progress_percentage === null;
    const updatesIcons = { weekly_report: 'fa-circle-check', invoice: 'fa-file-lines', payment: 'fa-money-bill-wave', progress: 'fa-chart-simple' };
    $main().innerHTML = `
      <section class="pw-hero">
        <div class="pw-hero__art" aria-hidden="true"><i class="fa-solid fa-city"></i></div>
        <div class="pw-hero__body">
          <span class="pw-hero__code"><i class="fa-solid fa-folder"></i> ${PW.esc(p.code || '')}</span>
          <div class="pw-hero__name">${PW.esc(p.name)}</div>
          ${PW.status(p.status)}
        </div>
      </section>

      <section class="pw-kpis" aria-label="مؤشرات المشروع">
        <div class="pw-kpi is-gold">
          <i class="fa-solid fa-bullseye"></i><span class="label">الإنجاز حسب المستخلصات المعتمدة</span>
          <span class="value">${progressHidden ? 'غير متاح' : PW.num(p.progress_percentage, 2) + '%'}</span>
          ${progressHidden ? '' : `<div class="pw-bar"><span style="width:${PW.clamp(p.progress_percentage)}%"></span></div>`}
        </div>
        <div class="pw-kpi"><i class="fa-solid fa-layer-group"></i><span class="label">قيمة العقد</span><span class="value">${PW.money(p.contract_value, contract.currency || p.currency || 'ر.ي')}</span></div>
        <div class="pw-kpi"><i class="fa-regular fa-calendar"></i><span class="label">تاريخ البداية</span><span class="value">${PW.date(p.start_date || contract.start_date)}</span></div>
        <div class="pw-kpi"><i class="fa-regular fa-calendar-check"></i><span class="label">تاريخ الانتهاء</span><span class="value">${PW.date(p.end_date || contract.end_date)}</span></div>
      </section>

      <section class="pw-sections" aria-label="أقسام المشروع">
        ${SECTIONS.map(s => `
          <a class="pw-section-tile ${can(s.perm) ? '' : 'is-locked'}" href="#${s.id}">
            <i class="fa-solid ${s.icon}"></i><strong>${s.label}</strong><small>${s.sub}</small>
          </a>`).join('')}
      </section>

      <section class="pw-card">
        <h3><i class="fa-solid fa-bullhorn"></i> آخر التحديثات</h3>
        ${(WS.updates || []).length ? WS.updates.map(u => `
          <div class="pw-update"><i class="fa-solid ${updatesIcons[u.type] || 'fa-circle-info'}"></i><span>${PW.esc(u.title)}</span><time>${PW.date(u.date)}</time></div>`).join('')
          : '<p class="pw-muted">لا توجد تحديثات بعد.</p>'}
      </section>`;
  }

  // =================== المراحل ===================
  // ألوان حالات البنود في التطبيق
  const WI_STATUS_TAG = {
    'مكتمل': 'green', 'جاري التنفيذ': 'gold', 'بانتظار الاستلام': 'blue', 'متأخر': 'red', 'متوقف': 'red', 'لم يبدأ': 'gray'
  };

  function renderWorkItems(chips) {
    const wi = WS.work_items;
    if (!wi || !wi.items.length) return chips + PW.empty('لم يُسجَّل جدول كميات لهذا المشروع بعد.', 'fa-table-list');
    const counts = wi.summary.status_counts || {};
    const order = ['جاري التنفيذ', 'متأخر', 'متوقف', 'بانتظار الاستلام', 'مكتمل', 'لم يبدأ'];
    const filters = [['all', `الكل (${wi.items.length})`], ...order.filter(s => counts[s]).map(s => [s, `${s} (${counts[s]})`])];
    if (!filters.some(f => f[0] === ui.wiStatus)) ui.wiStatus = 'all';
    const list = wi.items.filter(i => ui.wiStatus === 'all' || i.status === ui.wiStatus);
    const groups = new Map();
    list.forEach(i => { if (!groups.has(i.category)) groups.set(i.category, []); groups.get(i.category).push(i); });
    const catPct = Object.fromEntries((wi.summary.categories || []).map(c => [c.name, c.progress_pct]));
    return chips + `
      <div class="pw-card">
        <h3><i class="fa-solid fa-list-check"></i> إنجاز بنود الأعمال <span class="count">(${wi.summary.items_count} بنداً)</span></h3>
        <div class="pw-ratio"><span>تنفيذ البنود حسب الكميات</span><span class="pw-bar"><span style="width:${PW.clamp(wi.summary.progress_pct)}%"></span></span><b>${PW.pct(wi.summary.progress_pct)}</b></div>
        <p class="pw-muted" style="margin-top:8px">كل بند يؤثر بحسب قيمته في العقد. تظهر هنا الكميات التي اعتمدها مدير المشروع فقط.</p>
      </div>
      ${chipBar('wiStatus', filters)}
      ${list.length ? [...groups.entries()].map(([cat, items]) => `
        <div class="pw-card">
          <h3><i class="fa-solid fa-layer-group"></i> ${PW.esc(cat)} <span class="count">${PW.pct(catPct[cat])}</span></h3>
          ${items.map(i => `
            <button type="button" class="pw-row" data-open="workitem" data-id="${i.id}">
              <span class="pw-row__body">
                <span class="pw-row__title">${PW.esc(i.description)}</span>
                <span class="pw-row__sub">${PW.esc(i.item_no)} · ${PW.num(i.executed_qty, 2)} من ${PW.num(i.contract_qty, 2)} ${PW.esc(i.unit || '')} <span class="pw-tag ${WI_STATUS_TAG[i.status] || 'gray'}">${PW.esc(i.status)}</span></span>
                <span class="pw-bar thin ${i.progress_pct >= 100 ? 'green' : ''}" style="display:block;margin-top:6px"><span style="width:${PW.clamp(i.progress_pct)}%"></span></span>
              </span>
              <span class="pw-row__end"><b>${PW.pct(i.progress_pct)}</b></span>
            </button>`).join('')}
        </div>`).join('') : PW.empty('لا توجد بنود بهذه الحالة.', 'fa-filter')}`;
  }

  function openWorkItem(id) {
    const i = ((WS.work_items || {}).items || []).find(x => String(x.id) === String(id));
    if (!i) return;
    PW.openSheet(PW.sheetHead(i.description, `بند ${i.item_no}`, 'fa-list-check') + PW.fields([
      { label: 'نسبة الإنجاز', value: PW.pct(i.progress_pct), num: true },
      { label: 'الحالة', value: i.status },
      { label: 'الكمية المنفذة المعتمدة', value: `${PW.num(i.executed_qty, 2)} ${i.unit || ''}`, num: true },
      { label: 'الكمية التعاقدية', value: `${PW.num(i.contract_qty, 2)} ${i.unit || ''}`, num: true },
      { label: 'الفئة', value: i.category },
      { label: 'آخر تحديث', value: i.last_update ? PW.date(i.last_update) : null, num: true },
      { label: 'البداية المخططة', value: i.planned_start ? PW.date(i.planned_start) : null, num: true },
      { label: 'النهاية المخططة', value: i.planned_finish ? PW.date(i.planned_finish) : null, num: true },
      { label: 'سبب التوقف', value: i.hold_reason, wide: true }
    ]) + (i.status === 'بانتظار الاستلام' ? '<p class="pw-muted">نُفذت كمية البند كاملة وهو بانتظار تأكيد الاستلام.</p>' : '')
      + (i.can_accept_handover && !WS._fromOfflineCache ? `<div class="pw-actions">
        <button type="button" class="pw-btn primary" data-accept-handover="${PW.esc(i.id)}"><i class="fa-solid fa-check"></i> قبول الاستلام</button>
      </div>` : ''));
  }

  async function acceptWorkItem(id, button) {
    button.disabled = true;
    try {
      const confirmed = await UIDialog.confirm('هل تؤكد استلام هذا البند؟ ستصبح حالته مكتمل.', { okText: 'قبول الاستلام' });
      if (!confirmed) return;
      const result = await ClientAPI.post(`/projects/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(id)}/accept-handover`, {});
      if (!result.success) throw new Error(result.message);
      PW.closeSheet();
      if (ui.wiStatus === 'بانتظار الاستلام') ui.wiStatus = 'مكتمل';
      await load();
      ClientApp.showToast(result.message, 'success');
    } catch (err) {
      ClientApp.showToast(err.message || 'تعذر قبول الاستلام', 'error');
    } finally {
      button.disabled = false;
    }
  }

  function renderPhases() {
    const phases = WS.phases || [];
    const pr = WS.progress || {};
    const tabs = [['list', 'قائمة المراحل']];
    if (WS.work_items) tabs.push(['items', 'بنود الأعمال']);
    tabs.push(['timeline', 'مخطط زمني']);
    // مشروع بلا مراحل مسجلة وله بنود: تُفتح بنود الأعمال مباشرة
    if (!phasesTabChosen && !phases.length && WS.work_items && WS.work_items.items.length) ui.phases = 'items';
    const chips = chipBar('phases', tabs);
    if (ui.phases === 'items') return renderWorkItems(chips);
    const variance = pr.variance_pct;
    const overview = `
      <div class="pw-card pw-overview">
        <div class="pw-donut" style="--p:${PW.clamp(pr.actual_pct)}"><div><b>${PW.pct(pr.actual_pct)}</b><small>الإنجاز الكلي</small></div></div>
        <ul>
          <li>الإنجاز المخطط <b>${PW.pct(pr.planned_pct)}</b></li>
          <li>الإنجاز الفعلي <b>${PW.pct(pr.actual_pct)}</b></li>
          <li>الانحراف <b class="${variance < 0 ? 'neg' : variance > 0 ? 'pos' : ''}">${variance === null || variance === undefined ? '—' : `${variance > 0 ? '+' : ''}${variance}%`}</b></li>
          ${pr.as_of ? `<li>حتى تاريخ <b>${PW.date(pr.as_of)}</b></li>` : ''}
        </ul>
      </div>`;
    if (!phases.length) return chips + overview + PW.empty('لم تُسجَّل مراحل المشروع في الجدول الزمني بعد.', 'fa-diagram-project');

    let body;
    if (ui.phases === 'timeline') {
      const starts = phases.map(p => Date.parse(p.planned_start)).filter(n => !Number.isNaN(n));
      const ends = phases.map(p => Date.parse(p.planned_finish)).filter(n => !Number.isNaN(n));
      const min = Math.min(...starts), max = Math.max(...ends);
      const span = max - min;
      if (!starts.length || !ends.length || !(span > 0)) {
        body = PW.empty('لا توجد تواريخ مخططة كافية لرسم المخطط الزمني.', 'fa-calendar-xmark');
      } else {
        const pos = d => PW.clamp(((Date.parse(d) - min) / span) * 100);
        const today = PW.clamp(((Date.now() - min) / span) * 100);
        body = `<div class="pw-card">
          <div class="pw-legend"><span style="--c:rgba(59,130,246,.55)">المدة المخططة</span><span style="--c:var(--gold)">المنجز</span><span style="--c:#F87171">اليوم</span></div>
          ${phases.map(p => {
            const s = pos(p.planned_start), e = pos(p.planned_finish);
            const w = Math.max(2, e - s);
            return `<div class="pw-gantt-row">
              <div class="head"><span>${PW.esc(p.name)}</span><span>${PW.date(p.planned_start)} ← ${PW.date(p.planned_finish)}</span></div>
              <div class="pw-gantt-track">
                <span class="plan" style="right:${s}%;width:${w}%"></span>
                <span class="done" style="right:${s}%;width:${(w * PW.clamp(p.actual_pct)) / 100}%"></span>
                ${today > 0 && today < 100 ? `<span class="today" style="right:${today}%"></span>` : ''}
              </div></div>`;
          }).join('')}
        </div>`;
      }
    } else {
      body = phases.map((p, i) => {
        const done = p.actual_pct >= 100;
        const late = p.planned_pct !== null && p.actual_pct < p.planned_pct;
        const icon = done ? '<i class="fa-solid fa-circle-check" style="color:var(--success)"></i>'
          : p.actual_pct > 0 ? '<i class="fa-solid fa-circle-half-stroke" style="color:var(--gold)"></i>'
          : '<i class="fa-regular fa-clock" style="color:var(--text-muted)"></i>';
        return `<button type="button" class="pw-phase" style="width:100%;font:inherit;text-align:right;cursor:pointer" data-phase="${i}">
          <span class="pw-phase__num">${i + 1}</span>
          <span>
            <span class="pw-phase__name">${PW.esc(p.name)} ${icon}</span>
            <span class="pw-phase__meta" style="display:block">مخطط: ${PW.pct(p.planned_pct)} · فعلي: ${PW.pct(p.actual_pct)}${late ? ' · <span style="color: var(--danger)">متأخرة</span>' : ''}</span>
            <span class="pw-bar ${done ? 'green' : ''}" style="display:block"><span style="width:${PW.clamp(p.actual_pct)}%"></span></span>
          </span>
          <span class="pw-phase__pct">${PW.pct(p.actual_pct)}</span>
        </button>`;
      }).join('');
    }

    const p = WS.project; const c = WS.contract || {};
    const duration = c.duration_days || (p.start_date && p.end_date ? Math.round((Date.parse(p.end_date) - Date.parse(p.start_date)) / 86400000) : null);
    const schedule = `<div class="pw-card"><h3><i class="fa-regular fa-calendar"></i> ملخص زمني</h3>
      ${PW.fields([
        { label: 'تاريخ البداية', value: PW.date(p.start_date || c.start_date), num: true },
        { label: 'تاريخ الانتهاء', value: PW.date(p.end_date || c.end_date), num: true },
        { label: 'المدة التعاقدية', value: duration ? `${PW.num(duration)} يوماً` : null }
      ])}</div>`;
    return chips + overview + body + schedule;
  }

  function openPhase(i) {
    const p = (WS.phases || [])[i];
    if (!p) return;
    PW.openSheet(PW.sheetHead(p.name, `المرحلة ${p.code || i + 1}`, 'fa-helmet-safety') + PW.fields([
      { label: 'نسبة الإنجاز الفعلية', value: PW.pct(p.actual_pct), num: true },
      { label: 'النسبة المخططة حتى اليوم', value: PW.pct(p.planned_pct), num: true },
      { label: 'البداية المخططة', value: PW.date(p.planned_start), num: true },
      { label: 'النهاية المخططة', value: PW.date(p.planned_finish), num: true },
      { label: 'البداية الفعلية', value: PW.date(p.actual_start), num: true },
      { label: 'النهاية الفعلية', value: PW.date(p.actual_finish), num: true }
    ]));
  }

  // =================== المالية ===================
  function renderFinance() {
    const f = WS.finance || {};
    const tabs = [['summary', 'ملخص']];
    if (WS.invoices) tabs.push(['invoices', `المستخلصات (${WS.invoices.length})`]);
    if (WS.payments) tabs.push(['payments', `الدفعات (${WS.payments.length})`]);
    if (WS.change_orders) tabs.push(['changes', 'أوامر التغيير']);
    if (!tabs.some(t => t[0] === ui.finance)) ui.finance = 'summary';
    const chips = chipBar('finance', tabs);

    if (ui.finance === 'invoices') return chips + listOrEmpty(WS.invoices, invoiceRow, 'لا توجد مستخلصات صادرة بعد.');
    if (ui.finance === 'payments') return chips + listOrEmpty(WS.payments, paymentRow, 'لا توجد دفعات مسجلة بعد.');
    if (ui.finance === 'changes') return chips + listOrEmpty(WS.change_orders, changeRow, 'لا توجد أوامر تغيير معتمدة حالياً.');

    const ratio = f.invoiced_pct;
    const latestInvoice = (WS.invoices || [])[0];
    return chips + `
      <div class="pw-card">
        <h3><i class="fa-solid fa-chart-pie"></i> ملخص مالي للمشروع</h3>
        <div class="pw-money-hero"><div><div class="label">قيمة التعاقد</div><div class="value">${PW.num(f.contract_value)}</div></div><i class="fa-solid fa-coins"></i></div>
        ${f.change_orders_total ? `<p class="pw-muted" style="margin-top:4px">بعد أوامر التغيير: <b style="color: var(--text-main);direction:ltr;display:inline-block">${PW.num(f.revised_contract_value)}</b></p>` : ''}
        <div class="pw-money-grid">
          <div class="is-due"><small>المستحق</small><b>${PW.num(f.due)}</b></div>
          <div class="is-paid"><small>المدفوع</small><b>${PW.num(f.paid)}</b></div>
          <div><small>المتبقي من العقد</small><b>${PW.num(f.remaining_contract)}</b></div>
        </div>
        ${ratio === null || ratio === undefined ? '' : `<div class="pw-ratio"><span>نسبة المستخلص من العقد</span><span class="pw-bar"><span style="width:${PW.clamp(ratio)}%"></span></span><b>${ratio}%</b></div>`}
        <p class="pw-muted" style="margin-top:8px">المبالغ بالريال اليمني. المستحق = صافي المستخلصات − المدفوع.</p>
      </div>
      ${latestInvoice ? `<div class="pw-card"><h3><i class="fa-solid fa-file-invoice"></i> آخر مستخلص</h3>${invoiceRow(latestInvoice, 0)}</div>` : ''}
      ${WS.change_orders ? `<div class="pw-card"><h3><i class="fa-solid fa-code-branch"></i> أوامر التغيير</h3>${WS.change_orders.length ? WS.change_orders.slice(0, 3).map(changeRow).join('') : '<p class="pw-muted">لا توجد أوامر تغيير حالياً.</p>'}</div>` : ''}`;
  }

  function approvalTag(b) {
    if (b.client_approval_status === 'approved') return '<span class="pw-tag green">معتمد</span>';
    if (b.client_approval_status === 'rejected') return '<span class="pw-tag red">مرفوض</span>';
    return '<span class="pw-tag gold">بانتظار اعتمادك</span>';
  }
  function invoiceRow(b) {
    return `<button type="button" class="pw-row" data-open="invoice" data-id="${b.id}">
      <span class="pw-row__icon"><i class="fa-solid fa-file-invoice-dollar"></i></span>
      <span class="pw-row__body"><span class="pw-row__title">${PW.esc(b.bill_no || 'مستخلص')}</span>
        <span class="pw-row__sub">${PW.date(b.date)} ${approvalTag(b)}${(b.attachments || []).length ? ' <i class="fa-solid fa-paperclip" title="مرفق ملف المستخلص"></i>' : ''}</span></span>
      <span class="pw-row__end"><b>${PW.num(b.net_amount)}</b><span>ر.ي</span></span>
    </button>`;
  }
  function paymentRow(p) {
    return `<button type="button" class="pw-row" data-open="payment" data-id="${p.id}">
      <span class="pw-row__icon"><i class="fa-solid fa-money-bill-wave"></i></span>
      <span class="pw-row__body"><span class="pw-row__title">${PW.esc(p.receipt_no || 'سند قبض')}</span>
        <span class="pw-row__sub">${PW.date(p.date)} · ${PW.esc(p.payment_method || '')}</span></span>
      <span class="pw-row__end"><b>${PW.num(p.amount)}</b><span>${PW.esc(p.currency || 'ر.ي')}</span></span>
    </button>`;
  }
  function changeRow(c) {
    return `<button type="button" class="pw-row" data-open="change" data-id="${c.id}">
      <span class="pw-row__icon"><i class="fa-solid fa-code-branch"></i></span>
      <span class="pw-row__body"><span class="pw-row__title">${PW.esc(c.title)}</span>
        <span class="pw-row__sub">${PW.esc(c.change_no)} · ${PW.date(c.approval_date || c.request_date)}</span></span>
      <span class="pw-row__end"><b>${PW.num(c.amount)}</b><span>ر.ي</span></span>
    </button>`;
  }

  function openInvoice(id) {
    const b = (WS.invoices || []).find(x => String(x.id) === String(id));
    if (!b) return;
    const pending = b.client_approval_status !== 'approved' && b.client_approval_status !== 'rejected';
    const canApprove = WS.permissions.can_approve_invoices && pending;
    PW.openSheet(PW.sheetHead(b.bill_no || 'مستخلص', b.bill_type || 'مستخلص', 'fa-file-invoice-dollar') + PW.fields(invoiceFields(b))
      + `<div class="pw-actions"><button type="button" class="pw-btn primary" data-invoice-pdf="${PW.esc(b.id)}">
        <i class="fa-solid fa-file-pdf"></i> عرض المستخلص وبنود الأعمال PDF
      </button></div>`
      + invoiceFilesHtml(b) + (canApprove ? `
      <label for="approvalNotes">ملاحظات (اختياري)</label>
      <textarea id="approvalNotes" rows="3" placeholder="اكتب ملاحظاتك على المستخلص"></textarea>
      <div class="pw-actions">
        <button type="button" class="pw-btn primary" data-decide="approved" data-id="${b.id}"><i class="fa-solid fa-check"></i> اعتماد</button>
        <button type="button" class="pw-btn danger" data-decide="rejected" data-id="${b.id}"><i class="fa-solid fa-xmark"></i> رفض</button>
      </div>` : '') + '<div id="invoicePdfPreview" class="pw-pdf-preview" aria-live="polite"></div>');
  }

  function invoiceFields(b) {
    return [
      { label: 'التاريخ', value: PW.date(b.date), num: true },
      { label: 'حالة الاعتماد', value: b.client_approval_status === 'approved' ? 'معتمد' : b.client_approval_status === 'rejected' ? 'مرفوض' : 'بانتظار الاعتماد' },
      { label: 'إجمالي الأعمال', value: PW.num(b.gross_amount), num: true },
      { label: 'خصم الدفعة المقدمة', value: b.advance_deduction ? PW.num(b.advance_deduction) : null, num: true },
      { label: 'محتجز ضمان الأعمال', value: b.retention_deduction ? PW.num(b.retention_deduction) : null, num: true },
      // حقل deduction في المستخلص = مجموع كل الخصومات؛ "أخرى" هي ما يزيد عن الدفعة المقدمة والمحتجز
      { label: 'خصومات أخرى', value: (() => { const o = (Number(b.deduction) || 0) - (Number(b.advance_deduction) || 0) - (Number(b.retention_deduction) || 0); return o > 0.005 ? PW.num(o) : null; })(), num: true },
      { label: 'صافي المستخلص', value: PW.num(b.net_amount), num: true },
      { label: 'المدفوع منه', value: PW.num(b.paid_amount), num: true },
      { label: 'المتبقي', value: PW.num(b.remaining_amount), num: true },
      { label: 'تاريخ اعتمادك', value: b.client_approved_at ? PW.date(b.client_approved_at) : null, num: true },
      { label: 'ملاحظاتك', value: b.client_approval_notes, wide: true }
    ];
  }

  async function previewInvoicePdf(id, button) {
    const invoice = (WS.invoices || []).find(b => String(b.id) === String(id));
    const panel = document.getElementById('invoicePdfPreview');
    if (!invoice || !panel) return;
    button.disabled = true;
    panel.textContent = 'جارٍ تجهيز المستخلص…';
    try {
      const details = await ClientAPI.get(`/invoices/${encodeURIComponent(id)}/work-items`);
      if (!panel.isConnected || !panel.closest('#pwSheet.is-open')) return;
      if (details._fromOfflineCache) throw new Error('اتصل بالإنترنت للتحقق من بيانات المستخلص');
      const problems = details.items.filter(item => item.checks.length).length;
      const notes = [
        !details.items.length && 'لا توجد بنود تفصيلية محفوظة لهذا المستخلص.',
        problems && `توجد ملاحظات تحقق على ${problems} من البنود. تظهر الملاحظات بجانب البنود المعنية.`,
        details.total_matches === false && 'مجموع قيم البنود الحالية يختلف عن إجمالي الأعمال المسجل في المستخلص.'
      ].filter(Boolean);
      const currency = details.currency || 'ر.ي';
      const values = value => value == null ? '—' : PW.num(value, 2);
      const columns = [
        ['البند', 8], ['وصف الأعمال', 25, true], ['الوحدة', 6], ['كمية العقد', 8], ['سابقة', 7],
        ['حالية', 7], ['تراكمية', 8], ['سعر الوحدة', 9], ['القيمة الحالية', 10], ['القيمة التراكمية', 11], ['الإنجاز', 7]
      ].map(([label, width, description]) => ({ label, width, description }));
      const rows = details.items.map(item => [
        item.item_no || '—', [item.description || '—', ...item.checks].join('\n'), item.unit || '—',
        values(item.contract_qty), values(item.previous_qty), values(item.current_qty), values(item.cumulative_qty),
        values(item.unit_rate), values(item.current_amount), values(item.cumulative_amount),
        item.completion_pct == null ? '—' : `${values(item.completion_pct)}%`
      ]);
      const { file, previews } = ContractPdf.create({
        office: { company_name: WS.contract?.second_party, ...WS.office },
        title: invoice.bill_type || 'شهادة مستخلص الأعمال',
        reference: [WS.project.code, invoice.bill_no].filter(Boolean).join(' / '),
        fields: [
          { label: 'المشروع', value: WS.project.name },
          { label: 'رقم العقد', value: WS.contract?.contract_no },
          { label: 'المالك', value: WS.contract?.first_party },
          { label: 'عملة المستخلص', value: currency },
          { label: 'الفترة', value: (details.period_from || details.period_to)
            ? `${PW.date(details.period_from)} — ${PW.date(details.period_to)}` : null },
          ...invoiceFields(invoice),
          { label: 'مجموع البنود الحالية', value: details.items_total == null ? null : PW.money(details.items_total, currency) },
          { label: 'ملاحظات التحقق', value: notes.join('\n') }
        ],
        table: { heading: `كشف بنود الأعمال · ${currency}`, columns, rows },
        fileName: `مستخلص-${String(invoice.bill_no || id).replace(/[\\/:*?"<>|]/g, '-')}.pdf`, preview: true
      });
      if (invoicePdfUrl) URL.revokeObjectURL(invoicePdfUrl);
      invoicePdfUrl = URL.createObjectURL(file);
      panel.innerHTML = `<div class="pw-actions"><button type="button" class="pw-btn" data-full-pdf>عرض PDF</button><a class="pw-btn" href="${invoicePdfUrl}" download="${PW.esc(file.name)}">تنزيل PDF</a>
        <button type="button" class="pw-btn" data-close-pdf>إخفاء المعاينة</button></div>`
        + previews.map((src, index) => `<img src="${src}" alt="صفحة ${index + 1} من المستخلص" loading="lazy">`).join('');
      panel.querySelector('[data-full-pdf]').onclick=()=>viewProjectPdf(file,file.name,saveDocument);
      panel.querySelector('[data-close-pdf]').addEventListener('click', () => {
        panel.replaceChildren();
        button.focus();
      });
      if (window.Capacitor?.isNativePlatform?.()) {
        panel.querySelector('a').onclick = event => {
          event.preventDefault();
          saveDocument(file,file.name).catch(err => ClientApp.showToast(err.message,'error'));
        };
      }
      panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } catch (err) {
      panel.textContent = err.message || 'تعذر تجهيز المستخلص';
    } finally {
      button.disabled = false;
    }
  }

  // ملفات المستخلص المرفقة (PDF / Excel) مع زر تنزيل
  function invoiceFilesHtml(b) {
    const files = b.attachments || [];
    if (!files.length) return '';
    const icon = f => /pdf/.test(f.mime_type) ? 'fa-file-pdf' : /sheet/.test(f.mime_type) ? 'fa-file-excel' : 'fa-file-image';
    return `<h3 style="color: var(--text-main);font-size:.92rem;margin:4px 0 8px"><i class="fa-solid fa-paperclip" style="color:var(--gold)"></i> ملفات المستخلص</h3>
      ${files.map(f => `<button type="button" class="pw-row" data-file="${f.id}" data-bill="${b.id}" data-name="${PW.esc(f.file_name)}">
        <span class="pw-row__icon ${/pdf/.test(f.mime_type) ? 'is-red' : ''}"><i class="fa-solid ${icon(f)}"></i></span>
        <span class="pw-row__body"><span class="pw-row__title">${PW.esc(f.file_name)}</span><span class="pw-row__sub">${PW.num(Number(f.size_bytes) / 1024)} KB</span></span>
        <span class="pw-row__end"><i class="fa-solid fa-download"></i></span>
      </button>${/pdf/i.test(f.mime_type)||/\.pdf$/i.test(f.file_name)?'<button class="pw-btn" type="button" data-preview-file>عرض PDF</button>':''}`).join('')}`;
  }

  async function downloadInvoiceFile(btn,preview=false) {
    btn.disabled = true;
    try {
      const token = await window.SecureStorage.get('token');
      const path = btn.dataset.drawing
        ? `/api/client-portal/drawings/${encodeURIComponent(btn.dataset.drawing)}/file`
        : `/api/client-portal/invoices/${encodeURIComponent(btn.dataset.bill)}/attachments/${encodeURIComponent(btn.dataset.file)}`;
      const res = await fetch(`${ClientAPI.getBaseUrl()}${path}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error('تعذر تنزيل الملف');
      const blob = await res.blob();
      if(preview) return await viewProjectPdf(blob,btn.dataset.name || 'ملف.pdf',saveDocument);
      await saveDocument(blob,btn.dataset.name || (btn.dataset.drawing ? 'مخطط.pdf' : 'مستخلص'),
        Boolean(btn.dataset.drawing) || /\.pdf$/i.test(btn.dataset.name || '') || blob.type === 'application/pdf');
    } catch (err) {
      ClientApp.showToast(err.message || 'تعذر تنزيل الملف', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function decideInvoice(id, decision, btn) {
    const notes = (document.getElementById('approvalNotes') || {}).value || '';
    if (decision === 'rejected' && !notes.trim()) { ClientApp.showToast('اكتب سبب الرفض في الملاحظات', 'error'); return; }
    btn.disabled = true;
    try {
      const res = await ClientAPI.post(`/invoices/${encodeURIComponent(id)}/approve`, { decision, notes });
      ClientApp.showToast(res.message || 'تم تسجيل القرار', 'success');
      PW.closeSheet();
      await load();
    } catch (err) {
      ClientApp.showToast(err.message || 'تعذر تسجيل القرار', 'error');
      btn.disabled = false;
    }
  }

  // أنواع سندات القبض كما تُخزَّن في النظام → نص مفهوم للعميل
  const PAYMENT_CATEGORIES = {
    general: 'دفعة عامة', advance_payment: 'دفعة مقدمة', bill_collection: 'سداد مستخلص',
    retention_release: 'إفراج عن محتجز الضمان', final_settlement: 'تسوية ختامية'
  };

  function openPayment(id) {
    const p = (WS.payments || []).find(x => String(x.id) === String(id));
    if (!p) return;
    PW.openSheet(PW.sheetHead(p.receipt_no || 'سند قبض', 'دفعة مستلمة', 'fa-money-bill-wave') + PW.fields([
      { label: 'المبلغ', value: PW.money(p.amount, p.currency || 'ر.ي'), num: true },
      { label: 'التاريخ', value: PW.date(p.date), num: true },
      { label: 'طريقة الدفع', value: p.payment_method },
      { label: 'البنك', value: p.bank_name },
      { label: 'رقم الشيك', value: p.check_no, num: true },
      { label: 'التصنيف', value: PAYMENT_CATEGORIES[p.receipt_category] || p.receipt_category },
      { label: 'ملاحظات', value: p.notes, wide: true }
    ]));
  }

  function openChange(id) {
    const c = (WS.change_orders || []).find(x => String(x.id) === String(id));
    if (!c) return;
    PW.openSheet(PW.sheetHead(c.title, c.change_no, 'fa-code-branch') + PW.fields([
      { label: 'النوع', value: c.type },
      { label: 'القيمة', value: PW.money(c.amount), num: true },
      { label: 'تمديد المدة', value: c.time_extension_days ? `${c.time_extension_days} يوماً` : null },
      { label: 'تاريخ الطلب', value: PW.date(c.request_date), num: true },
      { label: 'تاريخ الاعتماد', value: PW.date(c.approval_date), num: true },
      { label: 'الحالة', value: c.status }
    ]));
  }

  // =================== المستندات ===================
  const DRAWING_ICONS = { 'معماري': 'fa-building', 'إنشائي': 'fa-border-all', 'كهربائي': 'fa-bolt', 'صحي': 'fa-droplet', 'ميكانيكي': 'fa-fan' };

  function documentFolders() {
    const d = WS.documents || {};
    const folders = [];
    if (d.contract) folders.push({ key: 'contract', group: 'contract', title: 'عقد المشروع والاتفاقيات', icon: 'fa-file-signature', count: 1 });
    Object.entries(d.drawing_categories || {}).forEach(([cat, n]) => folders.push({
      key: `drawings:${cat}`, group: 'drawings', title: `المخططات - ${cat}`,
      icon: Object.entries(DRAWING_ICONS).find(([k]) => cat.includes(k))?.[1] || 'fa-compass-drafting', count: n
    }));
    if ((d.boq || []).length) folders.push({ key: 'boq', group: 'boq', title: 'جدول الكميات (BOQ)', icon: 'fa-table-list', count: d.boq.length });
    if ((d.handovers || []).length) folders.push({ key: 'handovers', group: 'handovers', title: 'محاضر الاستلام والفحص', icon: 'fa-clipboard-check', count: d.handovers.length });
    return folders;
  }

  function renderDocuments() {
    const folders = documentFolders();
    if (ui.docFolder) return renderFolder(ui.docFolder);
    const groups = [['all', 'الكل'], ['contract', 'العقد'], ['drawings', 'مخططات'], ['boq', 'BOQ'], ['handovers', 'محاضر']]
      .filter(([k]) => k === 'all' || folders.some(f => f.group === k));
    const q = ui.docQuery.trim().toLowerCase();
    const visible = folders.filter(f => (ui.documents === 'all' || f.group === ui.documents) && (!q || f.title.toLowerCase().includes(q)));
    const restricted = !WS.permissions.can_view_drawings ? '<p class="pw-muted" style="margin-bottom:10px"><i class="fa-solid fa-lock"></i> المخططات وجدول الكميات غير متاحة لحسابك.</p>' : '';
    return `<div class="pw-search"><i class="fa-solid fa-magnifying-glass"></i><input type="search" id="docSearch" value="${PW.esc(ui.docQuery)}" placeholder="ابحث في المستندات..." aria-label="بحث في المستندات"></div>`
      + chipBar('documents', groups) + restricted
      + (visible.length ? visible.map(f => `
        <button type="button" class="pw-row" data-folder="${PW.esc(f.key)}">
          <span class="pw-row__icon"><i class="fa-solid ${f.icon}"></i></span>
          <span class="pw-row__body"><span class="pw-row__title">${PW.esc(f.title)}</span><span class="pw-row__sub">${f.count} ${f.count === 1 ? 'مستند' : 'مستندات'}</span></span>
          <i class="fa-solid fa-chevron-left pw-row__chev"></i>
        </button>`).join('') : PW.empty('لا توجد مستندات منشورة لهذا المشروع بعد.', 'fa-folder-open'));
  }

  function renderFolder(key) {
    const d = WS.documents || {};
    const back = `<button type="button" class="pw-chip" data-folder-back style="margin-bottom:12px"><i class="fa-solid fa-arrow-right"></i> كل المستندات</button>`;
    if (key === 'boq') return back + `<div class="pw-card"><h3><i class="fa-solid fa-table-list"></i> جدول الكميات <span class="count">(${d.boq.length} بنداً)</span></h3>
      <button type="button" class="pw-btn primary" data-boq-view>عرض جدول الكميات PDF</button><button type="button" class="pw-btn" data-boq-download>تنزيل جدول الكميات PDF</button>
      ${d.boq.map(i => `<button type="button" class="pw-row" data-open="boq" data-id="${i.id}">
        <span class="pw-row__body"><span class="pw-row__title">${PW.esc(i.item_no)} - ${PW.esc(i.description)}</span>
        <span class="pw-row__sub">${PW.esc(i.unit)} · الكمية ${PW.num(i.contract_qty, 2)} · المنفذ ${PW.num(i.executed_qty, 2)}</span></span>
        <span class="pw-row__end"><b>${PW.num(i.total_amount)}</b></span></button>`).join('')}</div>`;
    if (key === 'handovers') return back + d.handovers.map(h => `<button type="button" class="pw-row" data-open="handover" data-id="${h.id}">
        <span class="pw-row__icon"><i class="fa-solid fa-clipboard-check"></i></span>
        <span class="pw-row__body"><span class="pw-row__title">${PW.esc(h.type)}</span><span class="pw-row__sub">${PW.esc(h.minute_no)} · ${PW.date(h.inspection_date)}</span></span>
        <span class="pw-row__end">${PW.esc(h.status || '')}</span></button>`).join('');
    const cat = key.replace(/^drawings:/, '');
    const list = (d.drawings || []).filter(x => (x.category || 'أخرى') === cat);
    return back + `<h3 style="color: var(--text-main);margin-bottom:10px">المخططات - ${PW.esc(cat)}</h3>` + list.map(x => `
      <button type="button" class="pw-row" data-open="drawing" data-id="${x.id}">
        <span class="pw-row__icon"><i class="fa-solid fa-compass-drafting"></i></span>
        <span class="pw-row__body"><span class="pw-row__title">${PW.esc(x.title)}</span><span class="pw-row__sub">${PW.esc(x.drawing_no)} · ${PW.esc(x.revision || '')} · ${PW.date(x.approval_date)}</span></span>
        <span class="pw-row__end"><span class="pw-tag green">${PW.esc(x.status || 'معتمد')}</span></span>
      </button>`).join('');
  }

  function contractFields(c) {
    return [
      { label: 'الطرف الأول (المالك)', value: c.first_party, wide: true },
      { label: 'الطرف الثاني (المقاول)', value: c.second_party, wide: true },
      { label: 'قيمة العقد', value: PW.money(c.contract_value, c.currency || 'ر.ي'), num: true },
      { label: 'المدة', value: c.duration_days ? `${c.duration_days} يوماً` : null },
      { label: 'تاريخ العقد', value: PW.date(c.contract_date), num: true },
      { label: 'تاريخ التوقيع', value: PW.date(c.signing_date), num: true },
      { label: 'تاريخ البدء', value: PW.date(c.start_date), num: true },
      { label: 'تاريخ الانتهاء', value: PW.date(c.end_date), num: true },
      { label: 'الدفعة المقدمة', value: c.advance_payment_pct ? `${c.advance_payment_pct}%` : null, num: true },
      { label: 'محتجز الضمان', value: c.retention_pct ? `${c.retention_pct}%` : null, num: true },
      { label: 'غرامة التأخير اليومية', value: c.penalty_per_day ? PW.num(c.penalty_per_day) : null, num: true },
      { label: 'الحد الأقصى للغرامة', value: c.max_penalty_pct ? `${c.max_penalty_pct}%` : null, num: true },
      { label: 'الحالة', value: c.status },
      { label: 'شروط الدفع', value: c.payment_terms, wide: true },
      { label: 'نطاق العمل', value: c.scope_of_work, wide: true }
    ];
  }

  function openContract() {
    const c = WS.contract;
    if (!c) return;
    PW.openSheet(PW.sheetHead(c.title || 'عقد المشروع', c.contract_no ? `عقد رقم ${c.contract_no}` : 'العقد', 'fa-file-signature')
      + PW.fields(contractFields(c)) + `<div class="pw-actions">
        <button type="button" class="pw-btn primary" data-contract-pdf><i class="fa-solid fa-file-pdf"></i> عرض العقد PDF</button><button type="button" class="pw-btn primary" data-contract-download>تنزيل العقد PDF</button>
      </div>`);
  }

  async function saveDocument(blob, name, pdf = true) {
    if (!blob.size || (pdf && !(await blob.slice(0, 1024).text()).includes('%PDF-'))) {
      throw new Error('الملف فارغ أو غير صالح للتنزيل');
    }
    name = name.replace(/[\\/:*?"<>|]/g, '-');
    if (pdf && !/\.pdf$/i.test(name)) name += '.pdf';
    const cap = window.Capacitor;
    if (cap?.isNativePlatform?.()) {
      if (cap.isPluginAvailable?.('ProjectFiles')) {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        await cap.nativePromise('ProjectFiles', 'save', { data, name, type: pdf ? 'application/pdf' : blob.type });
        ClientApp.showToast('تم حفظ الملف', 'success');
        return;
      }
      const files = [new File([blob], name, { type: blob.type })];
      if (navigator.canShare?.({ files })) return navigator.share({ files });
      throw new Error('حدّث التطبيق أو استخدم المتصفح لتنزيل الملف');
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }

  async function downloadBoq(button) {
    button.disabled = true;
    try {
      const list = WS.documents.boq;
      const columns = [['البند',8],['بيان الأعمال',40],['الوحدة',8],['الكمية',10],['سعر الوحدة',13],['الإجمالي',15]]
        .map(([label,width],i) => ({label,width,description:i===1}));
      const rows = list.map(i => [String(i.item_no),i.description || '—',i.unit || '—',
        ...[i.contract_qty,i.unit_rate,i.total_amount].map(n => PW.num(n,2))]);
      const fileName = 'جدول الكميات-' + WS.project.code + '.pdf';
      const file = ContractPdf.create({ office:WS.office || {}, title:'جدول الكميات', reference:WS.project.code,
        fields:[{label:'المشروع',value:WS.project.name},{label:'إجمالي البنود',value:PW.money(
          list.reduce((sum,i)=>sum+Number(i.total_amount || 0),0),WS.contract?.currency || WS.project.currency || '')}],
        table:{heading:'بنود الأعمال',columns,rows},fileName });
      if(button.hasAttribute('data-boq-view')) await viewProjectPdf(file,fileName,saveDocument);
      else await saveDocument(file,fileName);
    } catch(err) {
      if (err.name !== 'AbortError') ClientApp.showToast(err.message,'error');
    } finally { button.disabled = false; }
  }

  async function openContractPdf(button) {
    button.disabled = true;
    try {
      const c = WS.contract;
      const file = ContractPdf.create({
        office: { company_name: c.second_party, ...WS.office }, title: c.title || 'عقد المشروع',
        reference: [WS.project.code, c.contract_no].filter(Boolean).join(' / '), fields: contractFields(c)
      });
      const name='عقد-' + (c.contract_no || WS.project.code) + '.pdf';
      if(button.hasAttribute('data-contract-download')) await saveDocument(file,name);
      else await viewProjectPdf(file,name,saveDocument);
    } catch (err) {
      if (err.name !== 'AbortError') ClientApp.showToast('تعذر فتح ملف العقد', 'error');
    } finally {
      button.disabled = false;
    }
  }

  function openDrawing(id) {
    const x = (WS.documents.drawings || []).find(r => String(r.id) === String(id));
    if (!x) return;
    PW.openSheet(PW.sheetHead(x.title, x.drawing_no, 'fa-compass-drafting') + PW.fields([
      { label: 'التصنيف', value: x.category },
      { label: 'المراجعة', value: x.revision },
      { label: 'المقياس', value: x.scale, num: true },
      { label: 'الحالة', value: x.status },
      { label: 'تاريخ الاعتماد', value: PW.date(x.approval_date), num: true },
      { label: 'اسم الملف', value: x.file_name, wide: true }
    ]) + (x.pdf_doc_id
      ? `<button type="button" class="pw-row" data-file="${x.pdf_doc_id}" data-drawing="${x.id}" data-name="${PW.esc(x.file_name || (x.drawing_no + '.pdf'))}">
          <span class="pw-row__icon is-red"><i class="fa-solid fa-file-pdf"></i></span>
          <span class="pw-row__body"><span class="pw-row__title">تنزيل ملف المخطط PDF</span><span class="pw-row__sub">${PW.esc(x.file_name || '')}</span></span>
          <span class="pw-row__end"><i class="fa-solid fa-download"></i></span>
        </button><button type="button" class="pw-btn" data-preview-file>عرض المخطط PDF</button>`
      : '<p class="pw-muted">لنسخة المخطط الكاملة تواصل مع مهندس المشروع من قسم المراسلات.</p>'));
  }

  function openBoq(id) {
    const i = (WS.documents.boq || []).find(r => String(r.id) === String(id));
    if (!i) return;
    PW.openSheet(PW.sheetHead(i.description, `بند ${i.item_no}`, 'fa-table-list') + PW.fields([
      { label: 'الفئة', value: i.category },
      { label: 'الوحدة', value: i.unit },
      { label: 'الكمية التعاقدية', value: PW.num(i.contract_qty, 2), num: true },
      { label: 'الكمية المنفذة', value: PW.num(i.executed_qty, 2), num: true },
      { label: 'سعر الوحدة', value: PW.num(i.unit_rate, 2), num: true },
      { label: 'الإجمالي', value: PW.num(i.total_amount, 2), num: true },
      { label: 'الحالة', value: i.status }
    ]));
  }

  function openHandover(id) {
    const h = (WS.documents.handovers || []).find(r => String(r.id) === String(id));
    if (!h) return;
    PW.openSheet(PW.sheetHead(h.type, h.minute_no, 'fa-clipboard-check') + PW.fields([
      { label: 'تاريخ الفحص', value: PW.date(h.inspection_date), num: true },
      { label: 'الموقع / المحور', value: h.location_axis },
      { label: 'المهندس الفاحص', value: h.inspector_name },
      { label: 'النتيجة', value: h.status },
      { label: 'الملاحظات المطلوب إصلاحها', value: h.punch_list, wide: true },
      { label: 'التوصيات', value: h.recommendations, wide: true }
    ]));
  }

  // =================== التقارير ===================
  function renderReports() {
    const weekly = WS.reports.weekly || [];
    const daily = WS.reports.daily || [];
    const chips = chipBar('reports', [['weekly', `أسبوعية (${weekly.length})`], ['daily', `يومية (${daily.length})`]]);
    if (ui.reports === 'daily') {
      return chips + listOrEmpty(daily, r => `<button type="button" class="pw-row" data-open="daily" data-id="${r.id}">
        <span class="pw-row__icon"><i class="fa-solid fa-sun"></i></span>
        <span class="pw-row__body"><span class="pw-row__title">التقرير اليومي ${PW.esc(r.report_no || '')}</span>
          <span class="pw-row__sub">${PW.date(r.date)} · ${PW.esc((r.work_performed || '').slice(0, 60))}${(r.photos || []).length ? ` · <i class="fa-solid fa-camera"></i> ${r.photos.length}` : ''}</span></span>
        <span class="pw-row__end">${r.daily_progress_pct !== null && r.daily_progress_pct !== undefined ? `<b>+${PW.num(r.daily_progress_pct, 2)}%</b>` : ''}${r.manpower_count ? `<span><i class="fa-solid fa-helmet-safety"></i> ${PW.num(r.manpower_count)}</span>` : ''}</span></button>`, 'لا توجد تقارير يومية معتمدة بعد.');
    }
    const last = weekly[0];
    const summary = last ? (() => {
      const v = Math.round((Number(last.actual_progress_pct) || 0) - (Number(last.planned_progress_pct) || 0));
      const items = String(last.achievements_summary || '').split(/\r?\n|[•\-–]\s+/).map(s => s.trim()).filter(Boolean).slice(0, 4);
      return `<div class="pw-card"><h3><i class="fa-solid fa-chart-column"></i> ملخص آخر تقرير أسبوعي (الأسبوع ${PW.esc(last.week_no || '')})</h3>
        <div class="pw-mini-stats">
          <div><b style="color:var(--gold)">${PW.pct(last.actual_progress_pct)}</b><small>الإنجاز الفعلي</small></div>
          <div><b style="color: var(--info)">${PW.pct(last.planned_progress_pct)}</b><small>الإنجاز المخطط</small></div>
          <div><b style="color:${v < 0 ? 'var(--danger)' : 'var(--success)'}">${v > 0 ? '+' : ''}${v}%</b><small>الانحراف</small></div>
        </div>
        ${items.length ? `<h3 style="font-size:.88rem"><i class="fa-solid fa-list-check"></i> أبرز الأعمال المنفذة</h3><ul class="pw-checklist">${items.map(t => `<li><i class="fa-solid fa-circle-check"></i>${PW.esc(t)}</li>`).join('')}</ul>` : ''}
      </div>`;
    })() : '';
    return chips + summary + `<h3 style="color: var(--text-main);font-size:.95rem;margin:4px 0 10px">التقارير المتاحة (${weekly.length})</h3>`
      + listOrEmpty(weekly, r => `<button type="button" class="pw-row" data-open="weekly" data-id="${r.id}">
        <span class="pw-row__icon is-red"><i class="fa-solid fa-file-lines"></i></span>
        <span class="pw-row__body"><span class="pw-row__title">التقرير الأسبوعي (${PW.esc(r.week_no || r.report_no)})</span>
          <span class="pw-row__sub">${PW.date(r.date_from)} ← ${PW.date(r.date_to)}</span></span>
        <span class="pw-row__end"><b>${PW.pct(r.actual_progress_pct)}</b></span></button>`, 'لا توجد تقارير أسبوعية بعد.');
  }

  // التقرير اليومي بالترتيب: التاريخ، الأعمال، التقدم، العمال، المعدات، المواد، الصور، العوائق، خطة الغد
  function openDaily(id) {
    const r = (WS.reports.daily || []).find(x => String(x.id) === String(id));
    if (!r) return;
    const photos = r.photos || [];
    PW.openSheet(PW.sheetHead(`التقرير اليومي ${r.report_no || ''}`, `تاريخ التقرير ${PW.date(r.date)}`, 'fa-sun') + PW.fields([
      { label: 'تاريخ التقرير', value: PW.date(r.date), num: true },
      { label: 'نسبة التقدم اليومية', value: r.daily_progress_pct === null || r.daily_progress_pct === undefined ? null : `${PW.num(r.daily_progress_pct, 2)}%`, num: true },
      { label: 'الأعمال المنفذة', value: r.work_performed, wide: true },
      { label: 'عدد العمال', value: r.manpower_count ? PW.num(r.manpower_count) : null, num: true },
      { label: 'الطقس', value: r.weather },
      { label: 'المعدات المستخدمة', value: r.equipment_summary, wide: true },
      { label: 'المواد المستلمة', value: r.materials_received, wide: true }
    ]) + (photos.length ? `
      <h3 style="color: var(--text-main);font-size:.92rem;margin:4px 0 8px"><i class="fa-solid fa-camera" style="color:var(--gold)"></i> صور الموقع (${photos.length})</h3>
      <div class="pw-photos" style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:12px">
        ${photos.map(p => `<button type="button" data-photo="${p.id}" data-report="${r.id}" style="padding:0;border:1px solid var(--border);border-radius:10px;overflow:hidden;background:var(--bg-card);aspect-ratio:4/3;cursor:pointer" aria-label="${PW.esc(p.file_name)}">
          <img alt="${PW.esc(p.file_name)}" style="width:100%;height:100%;object-fit:cover;display:block">
        </button>`).join('')}
      </div>` : '') + PW.fields([
      { label: 'الملاحظات والعوائق', value: r.delays_obstacles, wide: true },
      { label: 'ملاحظات السلامة', value: r.safety_notes, wide: true },
      { label: 'خطة العمل لليوم التالي', value: r.next_day_plan, wide: true },
      { label: 'مهندس الموقع', value: r.site_engineer }
    ]));
    loadSitePhotos(r.id);
  }

  // الصور محمية بتوكن العميل، فتُجلب ثم تُعرض كـ blob
  const photoCache = new Map();
  async function photoUrl(reportId, photoId) {
    const key = `${reportId}:${photoId}`;
    if (photoCache.has(key)) return photoCache.get(key);
    const token = await window.SecureStorage.get('token');
    const res = await fetch(`${ClientAPI.getBaseUrl()}/api/client-portal/daily-reports/${encodeURIComponent(reportId)}/photos/${encodeURIComponent(photoId)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('تعذر تحميل الصورة');
    const url = URL.createObjectURL(await res.blob());
    photoCache.set(key, url);
    return url;
  }
  async function loadSitePhotos(reportId) {
    for (const btn of document.querySelectorAll(`#pwSheet [data-photo][data-report="${reportId}"]`)) {
      try { btn.querySelector('img').src = await photoUrl(reportId, btn.dataset.photo); } catch { btn.querySelector('img').alt = 'تعذر تحميل الصورة'; }
    }
  }
  async function openPhoto(btn) {
    try {
      const url = await photoUrl(btn.dataset.report, btn.dataset.photo);
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:0;z-index:400;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;padding:12px';
      box.innerHTML = `<img src="${url}" alt="" style="max-width:100%;max-height:100%;border-radius:10px"><button type="button" aria-label="إغلاق" style="position:absolute;top:calc(env(safe-area-inset-top,0px) + 12px);left:12px;width:42px;height:42px;border-radius:12px;border:0;background:#fff;color:#142941;font-size:1.2rem">✕</button>`;
      box.addEventListener('click', () => box.remove());
      document.body.appendChild(box);
    } catch (err) { ClientApp.showToast(err.message, 'error'); }
  }

  // التقرير الأسبوعي: ملخص الإنجاز، المخطط مقابل الفعلي، الأعمال المتأخرة، خطة الأسبوع القادم
  function openWeekly(id) {
    const r = (WS.reports.weekly || []).find(x => String(x.id) === String(id));
    if (!r) return;
    const planned = Number(r.planned_progress_pct) || 0, actual = Number(r.actual_progress_pct) || 0, v = Math.round((actual - planned) * 10) / 10;
    PW.openSheet(PW.sheetHead(`التقرير الأسبوعي (${r.week_no || r.report_no})`, `${PW.date(r.date_from)} ← ${PW.date(r.date_to)}`, 'fa-file-lines') + `
      <div class="pw-card">
        <h3><i class="fa-solid fa-scale-balanced"></i> مقارنة المخطط بالفعلي</h3>
        <div class="pw-mini-stats">
          <div><b style="color: var(--info)">${PW.pct(planned)}</b><small>المخطط</small></div>
          <div><b style="color:var(--gold)">${PW.pct(actual)}</b><small>الفعلي</small></div>
          <div><b style="color:${v < 0 ? 'var(--danger)' : 'var(--success)'}">${v > 0 ? '+' : ''}${v}%</b><small>${v < 0 ? 'متأخر عن المخطط' : 'مطابق أو متقدم'}</small></div>
        </div>
        <div class="pw-ratio" style="margin-top:4px"><span>المخطط</span><span class="pw-bar"><span style="width:${PW.clamp(planned)}%;background:#3B82F6"></span></span></div>
        <div class="pw-ratio" style="margin-top:6px"><span>الفعلي</span><span class="pw-bar"><span style="width:${PW.clamp(actual)}%"></span></span></div>
      </div>` + PW.fields([
      { label: 'ملخص الإنجاز', value: r.achievements_summary, wide: true },
      { label: 'الأعمال المتأخرة', value: r.delayed_works, wide: true },
      { label: 'خطة الأسبوع القادم', value: r.next_week_plan, wide: true },
      { label: 'القضايا الحرجة', value: r.critical_issues, wide: true },
      { label: 'أعدّه', value: r.prepared_by },
      { label: 'اعتمده', value: r.approved_by }
    ]));
  }

  // =================== المراسلات ===================
  function letterKind(dir) { return String(dir || '').startsWith('وارد') ? 'in' : 'out'; }

  function renderMessages() {
    const letters = WS.correspondence.letters || [];
    const messages = WS.correspondence.messages || [];
    const items = [
      ...letters.map(l => ({ kind: letterKind(l.direction), id: l.id, title: l.subject, date: l.date, sub: l.ref_no, src: 'letter', status: l.response_status })),
      ...messages.map(m => ({ kind: 'mine', id: m.id, title: m.subject, date: m.created_at, sub: m.reply_body ? 'تم الرد' : 'بانتظار الرد', src: 'message', status: m.status }))
    ].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const chips = chipBar('messages', [['all', 'الكل'], ['in', 'واردة'], ['out', 'صادرة'], ['mine', 'رسائلي']]);
    const q = ui.msgQuery.trim().toLowerCase();
    const list = items.filter(i => (ui.messages === 'all' || i.kind === ui.messages) && (!q || `${i.title} ${i.sub}`.toLowerCase().includes(q)));
    const tags = { in: '<span class="pw-tag blue">واردة</span>', out: '<span class="pw-tag green">صادرة</span>', mine: '<span class="pw-tag gold">رسالتي</span>' };
    const icons = { in: 'fa-envelope-open-text', out: 'fa-paper-plane', mine: 'fa-comment-dots' };
    const lettersNote = !WS.permissions.can_view_correspondence ? '<p class="pw-muted" style="margin-bottom:10px"><i class="fa-solid fa-lock"></i> الخطابات الرسمية غير متاحة لحسابك، وتظهر رسائلك فقط.</p>' : '';
    return `<div class="pw-search"><i class="fa-solid fa-magnifying-glass"></i><input type="search" id="msgSearch" value="${PW.esc(ui.msgQuery)}" placeholder="ابحث في المراسلات..." aria-label="بحث في المراسلات"></div>`
      + chips + lettersNote
      + (list.length ? list.map(i => `<button type="button" class="pw-row" data-open="${i.src}" data-id="${i.id}">
          <span class="pw-row__icon"><i class="fa-solid ${icons[i.kind]}"></i></span>
          <span class="pw-row__body"><span class="pw-row__title">${PW.esc(i.title)}</span><span class="pw-row__sub">${PW.date(i.date)} · ${PW.esc(i.sub || '')}</span></span>
          <span class="pw-row__end">${tags[i.kind]}</span></button>`).join('') : PW.empty('لا توجد مراسلات بعد.', 'fa-envelope'))
      + (WS.permissions.can_send_messages ? '<button type="button" class="pw-fab" data-compose><i class="fa-solid fa-pen-to-square"></i> مراسلة جديدة</button>' : '');
  }

  function openLetter(id) {
    const l = (WS.correspondence.letters || []).find(x => String(x.id) === String(id));
    if (!l) return;
    PW.openSheet(PW.sheetHead(l.subject, l.ref_no, 'fa-envelope-open-text') + PW.fields([
      { label: 'الاتجاه', value: l.direction },
      { label: 'التاريخ', value: PW.date(l.date), num: true },
      { label: 'من', value: l.sender },
      { label: 'إلى', value: l.recipient },
      { label: 'الأولوية', value: l.priority },
      { label: 'الحالة', value: l.response_status },
      { label: 'المضمون', value: l.summary_body, wide: true },
      { label: 'الإجراء المطلوب', value: l.required_action, wide: true },
      { label: 'المرفق', value: l.attachment_name, wide: true }
    ]));
  }

  function openMessage(id) {
    const m = (WS.correspondence.messages || []).find(x => String(x.id) === String(id));
    if (!m) return;
    PW.openSheet(PW.sheetHead(m.subject, PW.date(m.created_at), 'fa-comment-dots') + PW.fields([
      { label: 'رسالتك', value: m.body, wide: true },
      { label: 'رد الشركة', value: m.reply_body || 'لم يصل رد بعد', wide: true },
      { label: 'تاريخ الرد', value: m.replied_at ? PW.date(m.replied_at) : null, num: true }
    ]));
  }

  function openCompose() {
    PW.openSheet(PW.sheetHead('مراسلة جديدة', WS.project.name, 'fa-pen-to-square') + `
      <label for="msgSubject">الموضوع</label><input id="msgSubject" maxlength="200" placeholder="مثال: استفسار عن المستخلص رقم 2">
      <label for="msgPriority">الأولوية</label>
      <select id="msgPriority"><option value="normal">عادية</option><option value="high">مهمة</option><option value="urgent">عاجلة</option></select>
      <label for="msgBody">نص الرسالة</label><textarea id="msgBody" rows="5" placeholder="اكتب رسالتك لإدارة المشروع"></textarea>
      <div class="pw-actions"><button type="button" class="pw-btn primary" data-send><i class="fa-solid fa-paper-plane"></i> إرسال</button></div>`);
  }

  async function sendMessage(btn) {
    const subject = document.getElementById('msgSubject').value.trim();
    const body = document.getElementById('msgBody').value.trim();
    if (!subject || !body) { ClientApp.showToast('الموضوع ونص الرسالة مطلوبان', 'error'); return; }
    btn.disabled = true;
    try {
      const res = await ClientAPI.post('/messages', { project_id: Number(projectId), subject, body, priority: document.getElementById('msgPriority').value });
      ClientApp.showToast(res.message || 'تم الإرسال', 'success');
      PW.closeSheet();
      ui.messages = 'mine';
      await load();
    } catch (err) {
      ClientApp.showToast(err.message || 'تعذر الإرسال', 'error');
      btn.disabled = false;
    }
  }

  // =================== أدوات ===================
  function chipBar(key, tabs) {
    return `<div class="pw-chips" role="tablist">${tabs.map(([v, label]) =>
      `<button type="button" role="tab" class="pw-chip ${ui[key] === v ? 'is-active' : ''}" aria-selected="${ui[key] === v}" data-chip="${key}" data-value="${PW.esc(v)}">${PW.esc(label)}</button>`).join('')}</div>`;
  }
  function listOrEmpty(rows, fn, emptyText) {
    return rows && rows.length ? rows.map(fn).join('') : PW.empty(emptyText);
  }

  // تفويض الأحداث: كل الأزرار تعمل بعد إعادة الرسم دون ربط جديد
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-chip],[data-open],[data-folder],[data-folder-back],[data-phase],[data-decide],[data-compose],[data-send],[data-file],[data-photo],[data-accept-handover],[data-boq-view],[data-boq-download],[data-preview-file],[data-contract-download],[data-contract-pdf],[data-invoice-pdf]');
    if (!t) return;
    if (t.dataset.invoicePdf) { previewInvoicePdf(t.dataset.invoicePdf, t); return; }
    if(t.hasAttribute('data-preview-file')) return downloadInvoiceFile(t.previousElementSibling,true);
    if (t.hasAttribute('data-boq-view') || t.hasAttribute('data-boq-download')) return downloadBoq(t);
    if (t.hasAttribute('data-contract-download') || t.hasAttribute('data-contract-pdf')) { openContractPdf(t); return; }
    if (t.dataset.acceptHandover) { acceptWorkItem(t.dataset.acceptHandover, t); return; }
    if (t.dataset.file) { downloadInvoiceFile(t); return; }
    if (t.dataset.photo) { openPhoto(t); return; }
    if (t.dataset.chip) {
      ui[t.dataset.chip] = t.dataset.value;
      if (t.dataset.chip === 'documents') ui.docFolder = null;
      if (t.dataset.chip === 'phases') phasesTabChosen = true;
      render(); return;
    }
    if (t.hasAttribute('data-folder-back')) { ui.docFolder = null; render(); return; }
    if (t.dataset.folder) { if (t.dataset.folder === 'contract') { openContract(); return; } ui.docFolder = t.dataset.folder; render(); return; }
    if (t.dataset.phase !== undefined) { openPhase(Number(t.dataset.phase)); return; }
    if (t.dataset.decide) { decideInvoice(t.dataset.id, t.dataset.decide, t); return; }
    if (t.hasAttribute('data-compose')) { openCompose(); return; }
    if (t.hasAttribute('data-send')) { sendMessage(t); return; }
    const openers = { invoice: openInvoice, payment: openPayment, change: openChange, drawing: openDrawing, boq: openBoq, handover: openHandover, daily: openDaily, weekly: openWeekly, letter: openLetter, message: openMessage, workitem: openWorkItem };
    const fn = openers[t.dataset.open];
    if (fn) fn(t.dataset.id);
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'docSearch' || e.target.id === 'msgSearch') {
      const key = e.target.id === 'docSearch' ? 'docQuery' : 'msgQuery';
      ui[key] = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const again = document.getElementById(e.target.id);
      if (again) { again.focus(); again.setSelectionRange(pos, pos); }
    }
  });
})();
