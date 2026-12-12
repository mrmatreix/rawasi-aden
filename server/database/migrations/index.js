'use strict';
// Numbered schema migrations (stage 5). Each migration runs once, inside its own transaction, and is recorded
// in schema_migrations. A failing migration stops the boot with a clear message instead of being swallowed.
// Rules: never edit an applied migration; add a new numbered one. `up` must be idempotent-safe on databases that
// already received the same columns from the older inline boot code (check before ALTER).
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
const addColumns = (db, table, defs) => {
  const have = columns(db, table);
  if (!have.length) return;
  for (const [name, def] of defs) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
};

const DEBIT_TYPES = "('asset','assets','أصول','اصول','أصل','اصل','أصول ثابتة','أصول متداولة','expense','expenses','cost','مصروفات','مصاريف','مصروف','تكاليف')";
const NORMAL_BALANCE = `CASE WHEN LOWER(TRIM(NEW.type)) IN ${DEBIT_TYPES} THEN (CASE WHEN COALESCE(NEW.is_contra,0)=1 THEN 'credit' ELSE 'debit' END)
  ELSE (CASE WHEN COALESCE(NEW.is_contra,0)=1 THEN 'debit' ELSE 'credit' END) END`;

const MIGRATIONS = [
  {
    id: '0001_chart_of_accounts_columns_and_roles',
    description: 'Accounts: parent_code, is_contra, is_active, normal_balance (+ triggers), updated_at; system_account_mappings table',
    up(db) {
      addColumns(db, 'accounts', [['parent_code', 'TEXT'], ['is_contra', 'INTEGER DEFAULT 0'], ['is_active', 'INTEGER DEFAULT 1'],
        ['normal_balance', 'TEXT'], ['updated_at', 'DATETIME']]);
      db.exec(`
        DROP TRIGGER IF EXISTS trg_accounts_normal_balance_insert;
        CREATE TRIGGER trg_accounts_normal_balance_insert AFTER INSERT ON accounts
        BEGIN UPDATE accounts SET normal_balance = ${NORMAL_BALANCE} WHERE id = NEW.id; END;
        DROP TRIGGER IF EXISTS trg_accounts_normal_balance_update;
        CREATE TRIGGER trg_accounts_normal_balance_update AFTER UPDATE OF type, is_contra ON accounts
        BEGIN UPDATE accounts SET normal_balance = ${NORMAL_BALANCE} WHERE id = NEW.id; END;`);
      db.exec(`UPDATE accounts SET normal_balance = CASE WHEN LOWER(TRIM(type)) IN ${DEBIT_TYPES}
        THEN (CASE WHEN COALESCE(is_contra,0)=1 THEN 'credit' ELSE 'debit' END) ELSE (CASE WHEN COALESCE(is_contra,0)=1 THEN 'debit' ELSE 'credit' END) END
        WHERE normal_balance IS NULL`);
      db.exec(require('../chartOfAccountsRepair').MAPPINGS_DDL);
    }
  },
  {
    id: '0002_payroll_columns',
    description: 'Comprehensive payroll/employee columns (previously only from migrate_comprehensive_payroll.js) and payroll payment entry',
    up(db) {
      addColumns(db, 'payroll', [['allowances', 'REAL DEFAULT 0'], ['overtime_amount', 'REAL DEFAULT 0'], ['earned_basic', 'REAL DEFAULT 0'],
        ['transport_allowance', 'REAL DEFAULT 0'], ['appearance_allowance', 'REAL DEFAULT 0'], ['nature_of_work_allowance', 'REAL DEFAULT 0'],
        ['living_allowance', 'REAL DEFAULT 0'], ['health_insurance_allowance', 'REAL DEFAULT 0'], ['gross_salary', 'REAL DEFAULT 0'],
        ['insurance_employee', 'REAL DEFAULT 0'], ['insurance_employer', 'REAL DEFAULT 0'], ['absence_penalty_deductions', 'REAL DEFAULT 0'],
        ['loan_installments', 'REAL DEFAULT 0'], ['taxable_base', 'REAL DEFAULT 0'], ['tax_amount', 'REAL DEFAULT 0'], ['skills_fund', 'REAL DEFAULT 0'],
        ['unpaid_leave_deduction', 'REAL DEFAULT 0'], ['total_net_salary', 'REAL DEFAULT 0'], ['working_days', 'INTEGER DEFAULT 31'],
        ['month_days', 'INTEGER DEFAULT 31'], ['cost_center', "TEXT DEFAULT 'الإدارة العامة'"], ['bank_account', "TEXT DEFAULT ''"],
        ['payment_journal_entry_id', 'INTEGER REFERENCES journal_entries(id)']]);
      addColumns(db, 'employees', [['transport_pct', 'REAL DEFAULT 20'], ['appearance_pct', 'REAL DEFAULT 25'], ['nature_of_work_pct', 'REAL DEFAULT 30'],
        ['living_allowance', 'REAL DEFAULT 90000'], ['health_insurance_allowance', 'REAL DEFAULT 30000'],
        ['cost_center', "TEXT DEFAULT 'الإدارة العامة'"], ['bank_account', "TEXT DEFAULT ''"]]);
    }
  },
  {
    id: '0003_journal_line_party',
    description: 'Subledger dimension on journal lines: party_type, party_id (+ index)',
    up(db) {
      addColumns(db, 'journal_entry_lines', [['party_type', 'TEXT'], ['party_id', 'INTEGER']]);
      db.exec('CREATE INDEX IF NOT EXISTS idx_jel_party ON journal_entry_lines(party_type, party_id)');
    }
  },
  {
    id: '0004_production_parity',
    description: 'Columns and tables production has but a fresh database lacked (payment wizard, profitability, contract lifecycle, legacy columns)',
    up(db) {
      // columns that production received from one-off scripts over time
      addColumns(db, 'items', [['currency', "TEXT DEFAULT 'ر.ي'"]]);
      addColumns(db, 'purchases', [['currency', "TEXT DEFAULT 'ر.ي'"]]);
      addColumns(db, 'bills', [['currency', "TEXT DEFAULT 'ر.ي'"]]);
      addColumns(db, 'expenses', [['source_table', 'TEXT'], ['source_id', 'INTEGER']]);
      addColumns(db, 'accounts', [['currencies', "TEXT DEFAULT 'YER'"], ['report_type', "TEXT DEFAULT 'balance_sheet'"], ['inclusion', "TEXT DEFAULT '='"]]);
      addColumns(db, 'project_contracts', [['retention_due_date', 'DATE'], ['ipc_cycle_days', 'INTEGER DEFAULT 30'], ['supervision_monthly_fee', 'DECIMAL(15,2) DEFAULT 0.00']]);
      addColumns(db, 'project_labor_expenses', [['paid_amount', 'REAL DEFAULT 0']]);
      addColumns(db, 'employee_advances', [['request_date', 'DATE'], ['reason', 'TEXT']]);
      addColumns(db, 'leave_types', [['days_per_year', 'INTEGER DEFAULT 30'], ['description', 'TEXT']]);
      addColumns(db, 'employee_evaluations', [['bonuses', 'REAL DEFAULT 0'], ['deductions', 'REAL DEFAULT 0'], ['evaluator', 'TEXT'], ['comments', 'TEXT']]);
      // tables that only existed through SQL files nothing ran: applied ONLY when missing, because the payment file
      // uses INSERT OR REPLACE for its reference data and must never overwrite what production edited
      const fs = require('node:fs'); const path = require('node:path');
      const hasTable = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
      for (const [table, file] of [['payment_transactions', 'migration_payment_layers.sql'], ['project_profitability_view', 'migration_profitability.sql'], ['contract_lifecycle', 'migration_contract_lifecycle.sql']]) {
        if (hasTable(table)) continue;
        let sql = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        // payment channels carry hard-coded account ids (1, 2, 3) that do not exist on a fresh chart:
        // seed them unlinked; the channel's ledger account is chosen in the settings screen
        if (file === 'migration_payment_layers.sql') sql = sql.replace(/,\s*(\d+),\s*'(YER|USD|SAR|EUR)',\s*(\d)\)/g, ", NULL, '$2', $3)");
        db.exec(sql);
      }
    }
  },
  {
    id: '0005_tax_configs_seed',
    description: 'Yemeni tax reference rates (WHT contracting 3%, WHT supplies 1%, VAT 0%) on databases that have none of them',
    up(db) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tax_configs'").get()) return;
      // INSERT OR IGNORE on the unique tax_code: a rate production already holds (or edited) is never touched
      const law = 'قانون ضرائب الدخل اليمني رقم 17 لسنة 2010 وتعديلاته';
      const note = 'النسبة قابلة للتعديل حسب اللائحة التنفيذية وتوجيهات مصلحة الضرائب والمحاسب القانوني';
      const insert = db.prepare(`INSERT OR IGNORE INTO tax_configs (tax_code, tax_name, rate_percentage, type, law_reference, is_active, legal_disclaimer)
        VALUES (?, ?, ?, ?, ?, 1, ?)`);
      insert.run('WHT-CONT-3', 'ضريبة أرباح تجارية وصناعية - مقاولات (3%)', 3.0, 'wht_contracting', law, note);
      insert.run('WHT-SUPP-1', 'ضريبة خصم من المنبع - توريدات ومشتريات (1%)', 1.0, 'wht_supplies', law, note);
      insert.run('VAT-0', 'ضريبة المبيعات / القيمة المضافة (0% افتراضية للمقاولات)', 0.0, 'vat', 'قانون الضريبة العامة على المبيعات ولائحته التنفيذية',
        'معفاة أو خاضعة لنسبة محددة وفق طبيعة العقد والتوريد');
    }
  },
  {
    id: '0006_request_time_schema',
    description: 'Schema that services created lazily inside the first request (idempotency table, cash-box index, cost-link columns) now exists at boot',
    up(db) {
      // financialSave used CREATE TABLE inside the first idempotent financial request
      db.exec(`CREATE TABLE IF NOT EXISTS financial_save_requests (
        request_id VARCHAR(64) PRIMARY KEY,
        fingerprint VARCHAR(64) NOT NULL,
        status_code INTEGER,
        response_json TEXT
      )`);
      // cashBoxService added the column and index on its first call
      addColumns(db, 'cash_movements', [['project_id', 'INTEGER']]);
      if (columns(db, 'cash_movements').length) db.exec('CREATE INDEX IF NOT EXISTS idx_cash_box ON cash_movements (project_id, id)');
      // ProjectCostService.ensureSchema ran on expense / project-hub requests
      addColumns(db, 'expenses', [['source_table', 'TEXT'], ['source_id', 'INTEGER']]);
      addColumns(db, 'project_labor_expenses', [['linked_expense_id', 'INTEGER'], ['paid_amount', 'REAL DEFAULT NULL']]);
      addColumns(db, 'project_purchases', [['linked_expense_id', 'INTEGER']]);
      // the one-time paid_amount backfill ProjectCostService repeated after every start
      if (columns(db, 'project_labor_expenses').includes('paid_amount')) {
        db.exec("UPDATE project_labor_expenses SET paid_amount = total_amount WHERE paid_amount IS NULL AND payment_status = 'مدفوع'");
        db.exec('UPDATE project_labor_expenses SET paid_amount = 0 WHERE paid_amount IS NULL');
      }
    }
  },
  {
    id: '0007_staff_password_resets',
    description: 'Staff forgot-password requests approved by an administrator (one-time hashed code); users.password_changed_at / must_change_password',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS staff_password_resets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        public_ref TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','used','rejected','expired','revoked')),
        requester_note TEXT,
        requested_at TEXT NOT NULL,
        requested_ip TEXT,
        requested_user_agent TEXT,
        approved_by INTEGER,
        approved_at TEXT,
        code_hash TEXT,
        code_expires_at TEXT,
        reset_pin INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        used_at TEXT,
        used_ip TEXT,
        closed_by INTEGER,
        closed_at TEXT,
        close_reason TEXT
      )`);
      // one open (pending or approved) request per account
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_staff_reset_open ON staff_password_resets(user_id) WHERE status IN ('pending','approved')`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_staff_reset_status ON staff_password_resets(status, requested_at)');
      addColumns(db, 'users', [['password_changed_at', 'TEXT'], ['must_change_password', 'INTEGER DEFAULT 0']]);
    }
  },
  {
    id: '0008_user_scope_grants',
    description: 'User access scope as grants (branch / department / project / general records) with users.scope_mode; backfilled from allowed_* so nobody gains or loses access',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS user_scope_grants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        scope_type TEXT NOT NULL CHECK (scope_type IN ('branch','department','project','general')),
        scope_id INTEGER NOT NULL DEFAULT 0,
        granted_by INTEGER,
        granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, scope_type, scope_id)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_user_scope_grants_user ON user_scope_grants(user_id)');
      if (!columns(db, 'users').length) return;
      // 'all' = whole organisation, 'limited' = only the grants, NULL = legacy allowed_projects (rows inserted outside the API)
      addColumns(db, 'users', [['scope_mode', 'TEXT']]);
      const projectCols = columns(db, 'projects');
      if (projectCols.includes('branch_id') && projectCols.includes('department_id')) db.exec('CREATE INDEX IF NOT EXISTS idx_projects_branch_dept ON projects(branch_id, department_id)');
      const knownProjects = new Set(projectCols.length ? db.prepare('SELECT id FROM projects').all().map(r => Number(r.id)) : []);
      // نفس تفسير parseScopeArray القديم: فارغ/'*' = الكل؛ JSON صالح أو قائمة بفواصل = تلك العناصر (التالف يصبح عنصراً لا يطابق مشروعاً)
      const ids = value => {
        if (value === null || value === undefined) return '*';
        const text = String(value).trim();
        if (!text || text === '*' || text === 'all') return '*';
        let list = null;
        if (text.startsWith('[') || text.startsWith('{')) { try { const parsed = JSON.parse(text); if (Array.isArray(parsed)) list = parsed; } catch {} }
        if (!list) list = text.split(',').map(s => s.trim()).filter(Boolean);
        if (list.some(v => String(v).trim() === '*' || String(v).trim() === 'all')) return '*';
        return { entries: list.length, projects: list.map(v => Number(String(v).trim())).filter(n => Number.isInteger(n) && n > 0) };
      };
      const userCols = columns(db, 'users');
      const pick = c => (userCols.includes(c) ? c : 'NULL AS ' + c);
      const users = db.prepare(`SELECT id, role, ${pick('allowed_projects')}, ${pick('allowed_branches')}, ${pick('allowed_departments')} FROM users WHERE scope_mode IS NULL`).all();
      const grant = db.prepare('INSERT OR IGNORE INTO user_scope_grants (user_id, scope_type, scope_id) VALUES (?, ?, ?)');
      const setMode = db.prepare('UPDATE users SET scope_mode = ? WHERE id = ?');
      for (const u of users) {
        const parsed = ids(u.allowed_projects);
        // what each account could see before: '*' or empty value = everything; [] = nothing; any non-empty list = those projects + records without a project
        if (u.role === 'admin' || parsed === '*') { setMode.run('all', u.id); continue; }
        setMode.run('limited', u.id);
        if (parsed.entries > 0) grant.run(u.id, 'general', 0);
        for (const id of parsed.projects) if (knownProjects.has(id)) grant.run(u.id, 'project', id);
      }
    }
  },
  {
    id: '0009_preserve_accountant_implicit_permissions',
    description: 'The implicit "accountant gets every financial permission" rule was removed; existing accountants get those permissions written explicitly so nothing changes for them (new accountants use the separated template)',
    up(db) {
      if (!columns(db, 'users').includes('permissions')) return;
      const catalog = require('../../../js/system-catalog');
      // الوحدات التي كان المحاسب يملكها كلها ضمنياً (كل العمليات والعمليات الإضافية)
      const implicitModules = ['accounting', 'expenses', 'revenues', 'billing', 'reports', 'custody', 'cash', 'clients', 'suppliers', 'projects'];
      // قالب الدخول القديم للمحاسب بلا صلاحيات محفوظة (خارج تلك الوحدات)
      const oldTemplateExtras = ['dashboard:view', 'dashboard:export', 'hr:view', 'hr:payroll'];
      const implicit = catalog.permissionKeys.filter(k => implicitModules.includes(k.split(':')[0]));
      const update = db.prepare('UPDATE users SET permissions = ? WHERE id = ?');
      for (const u of db.prepare("SELECT id, permissions FROM users WHERE role = 'accountant'").all()) {
        let stored = [];
        const raw = String(u.permissions || '').trim();
        if (raw) { try { const p = JSON.parse(raw); stored = Array.isArray(p) ? p : raw.split(','); } catch { stored = raw.split(','); } }
        if (stored.some(p => String(p).trim() === '*' || String(p).trim() === 'all')) continue;
        const base = stored.length ? catalog.expandLegacy(stored) : catalog.expandLegacy(oldTemplateExtras);
        const merged = [...new Set([...base, ...implicit])].sort();
        update.run(JSON.stringify(merged), u.id);
      }
    }
  },
  {
    id: '0010_boq_item_progress',
    description: 'BOQ item progress: planned dates, hold reason, completion confirmation; boq_progress_entries log (pending/approved/rejected) seeded from current executed_qty',
    up(db) {
      addColumns(db, 'project_boq', [['planned_start', 'DATE'], ['planned_finish', 'DATE'], ['hold_reason', 'TEXT'],
        ['completion_confirmed_at', 'DATETIME'], ['completion_confirmed_by', 'TEXT'], ['handover_minute_id', 'INTEGER'],
        ['last_progress_at', 'DATETIME']]);
      db.exec(`CREATE TABLE IF NOT EXISTS boq_progress_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        boq_item_id INTEGER NOT NULL REFERENCES project_boq(id) ON DELETE CASCADE,
        quantity REAL NOT NULL,
        cumulative_after REAL,
        entry_date DATE NOT NULL,
        daily_report_id INTEGER,
        source TEXT NOT NULL DEFAULT 'site',
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
        entered_by INTEGER,
        entered_by_name TEXT,
        reviewed_by INTEGER,
        reviewed_by_name TEXT,
        reviewed_at DATETIME,
        review_notes TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_boq_progress_item ON boq_progress_entries(boq_item_id, status);
      CREATE INDEX IF NOT EXISTS idx_boq_progress_project ON boq_progress_entries(project_id, status);`);
      // الكمية المنفذة المسجلة قبل هذا التغيير تصبح أول حركة معتمدة لكل بند، فلا يضيع شيء من التاريخ
      const hasBoq = columns(db, 'project_boq').length > 0;
      if (hasBoq) {
        db.exec(`INSERT INTO boq_progress_entries (project_id, boq_item_id, quantity, cumulative_after, entry_date, source, notes, status, reviewed_by_name, reviewed_at)
          SELECT b.project_id, b.id, b.executed_qty, b.executed_qty, DATE('now'), 'baseline', 'الكمية المنفذة المسجلة قبل تفعيل سجل الاعتماد', 'approved', 'النظام', CURRENT_TIMESTAMP
          FROM project_boq b
          WHERE COALESCE(b.executed_qty, 0) > 0
            AND NOT EXISTS (SELECT 1 FROM boq_progress_entries e WHERE e.boq_item_id = b.id)`);
        // البنود المسجلة "مكتمل" سابقاً تُعتبر مستلمة حتى لا يتغير ما يراه العميل يوم النشر
        db.exec(`UPDATE project_boq SET completion_confirmed_at = CURRENT_TIMESTAMP, completion_confirmed_by = 'النظام'
          WHERE status = 'مكتمل' AND completion_confirmed_at IS NULL`);
      }
    }
  },
  {
    id: '0011_site_report_fields',
    description: 'Daily reports: daily_progress_pct, next_day_plan; weekly reports: delayed_works (site photos live in supporting_documents as daily_report)',
    up(db) {
      addColumns(db, 'project_daily_reports', [['daily_progress_pct', 'REAL'], ['next_day_plan', 'TEXT']]);
      addColumns(db, 'project_weekly_reports', [['delayed_works', 'TEXT']]);
    }
  },
  {
    id: '0012_project_purchase_items',
    description: 'Invoice lines for project purchases',
    up(db) {
      addColumns(db, 'project_purchases', [['items_json', 'TEXT']]);
    }
  },
  {
    id: '0013_service_request_pricing',
    description: 'Approved service rates, quantity snapshots, workflow decisions and durable staff notifications',
    up(db) {
      addColumns(db, 'service_request_items', [['quantity', 'REAL'], ['custom_description', 'TEXT']]);
      addColumns(db, 'service_requests', [['resume_status', 'TEXT']]);
      addColumns(db, 'service_request_quotes', [['lines_json', 'TEXT']]);
      db.exec(`
        CREATE TABLE IF NOT EXISTS services_catalog (
          id INTEGER PRIMARY KEY, service_id INTEGER NOT NULL REFERENCES engineering_services(id),
          title TEXT NOT NULL, unit TEXT NOT NULL, currency TEXT NOT NULL,
          unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor > 0),
          ceiling_minor INTEGER NOT NULL CHECK(ceiling_minor >= unit_price_minor),
          approved_by INTEGER NOT NULL REFERENCES users(id), approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          active INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_service_catalog_type ON services_catalog(service_id, active, currency);
        CREATE TABLE IF NOT EXISTS request_approvals (
          id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
          quote_id INTEGER REFERENCES service_request_quotes(id) ON DELETE CASCADE,
          item_id INTEGER REFERENCES service_request_items(id) ON DELETE CASCADE,
          catalog_id INTEGER REFERENCES services_catalog(id), action TEXT NOT NULL,
          actor_id INTEGER NOT NULL REFERENCES users(id), note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_request_approvals_request ON request_approvals(request_id, id);
        CREATE TABLE IF NOT EXISTS notifications (
          id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL, message TEXT NOT NULL,
          read_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_request_notifications_user ON notifications(user_id, read_at, request_id);
      `);
    }
  },
  {
    id: '0014_guest_request_saved_sessions',
    description: 'Revocable browser sessions for guest request tracking',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS guest_request_sessions (
          token_hash TEXT PRIMARY KEY,
          request_id INTEGER NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
          verification_hash TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_guest_request_sessions_expires ON guest_request_sessions(expires_at);
        INSERT INTO settings (key, value) VALUES ('guest_request_access_days','90')
          ON CONFLICT(key) DO UPDATE SET value=excluded.value;
      `);
    }
  },
  {
    id: '0015_service_request_initial_estimate',
    description: 'Store the initial catalog estimate separately from the proposed budget',
    up(db) {
      db.exec('ALTER TABLE service_requests ADD COLUMN initial_estimate_json TEXT');
    }
  }
];

function ensureTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    description TEXT,
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
}

/** Applies pending migrations in order. Throws (and rolls back that migration) on the first failure. */
function runMigrations(db, list = MIGRATIONS) {
  ensureTable(db);
  const applied = new Set(db.prepare('SELECT id FROM schema_migrations').all().map(r => r.id));
  const ran = [];
  for (const m of list) {
    if (applied.has(m.id)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      m.up(db);
      db.prepare('INSERT INTO schema_migrations (id, description) VALUES (?, ?)').run(m.id, m.description || null);
      db.exec('COMMIT');
      ran.push(m.id);
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw Object.assign(new Error(`Schema migration ${m.id} failed: ${err.message}`), { code: 'MIGRATION_FAILED', migration: m.id, cause: err });
    }
  }
  return ran;
}

module.exports = { MIGRATIONS, runMigrations };
