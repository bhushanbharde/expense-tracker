(function () {
  'use strict';

  // ---------- Settings ----------
  const STORAGE_KEY = 'expense-tracker:v1'; // same key as Phase 1, so old data still shows
  const BUDGET_KEY = 'expense-tracker:budget';
  const LAST_BACKUP_KEY = 'expense-tracker:last-backup';
  const CATEGORIES_KEY = 'expense-tracker:categories';
  const THEME_KEY = 'expense-tracker:theme';
  const BUILT_IN = [
    { name: 'Food', color: 'amber' },
    { name: 'Transport', color: 'blue' },
    { name: 'Bills', color: 'violet' },
    { name: 'Shopping', color: 'pink' },
    { name: 'Health', color: 'green' }
  ];
  const OTHER = { name: 'Other', color: 'gray' }; // always last, cannot be removed
  const COLORS = ['amber', 'blue', 'violet', 'pink', 'green', 'teal', 'orange', 'red', 'indigo', 'gray'];
  const MAX_CUSTOM = 20;
  const MAX_NAME = 20;
  const CURRENCY = { locale: 'en-IN', code: 'INR' };
  const UNDO_MS = 5000;

  // ---------- Elements ----------
  const $ = function (id) { return document.getElementById(id); };
  const monthLabel = $('month-label');
  const heroLabel = $('hero-label');
  const heroTotal = $('month-total');
  const heroSub = $('hero-sub');
  const searchInput = $('search');
  const chipsEl = $('chips');
  const listEl = $('expense-list');
  const emptyEl = $('empty-state');
  const transactionPeriod = $('transaction-period');
  const customDateRange = $('custom-date-range');
  const transactionDateFrom = $('transaction-date-from');
  const transactionDateTo = $('transaction-date-to');
  const transactionSummary = $('transaction-summary');
  const addBtn = $('add-btn');
  const backdrop = $('backdrop');
  const sheet = $('expense-form');
  const sheetTitle = $('sheet-title');
  const amountInput = $('amount');
  const pickerEl = $('category-picker');
  const noteInput = $('note');
  const dateInput = $('date');
  const errorEl = $('form-error');
  const saveBtn = $('save-btn');
  const deleteBtn = $('delete-btn');
  const toastEl = $('toast');
  const toastText = $('toast-text');
  const toastUndo = $('toast-undo');
  const budgetBox = $('budget');
  const budgetTrack = $('budget-track');
  const budgetFill = $('budget-fill');
  const budgetText = $('budget-text');
  const budgetBtn = $('budget-btn');
  const breakdownEl = $('breakdown');
  const breakdownList = $('breakdown-list');
  const recentList = $('recent-list');
  const recentEmpty = $('recent-empty');
  const periodButtons = document.querySelectorAll('[data-period]');
  const budgetSheet = $('budget-form');
  const budgetAmount = $('budget-amount');
  const budgetError = $('budget-error');
  const backupBtn = $('backup-btn');
  const restoreBtn = $('restore-btn');
  const csvBtn = $('csv-btn');
  const restoreFile = $('restore-file');
  const backupStatus = $('backup-status');
  const restoreSheet = $('restore-form');
  const restoreSummary = $('restore-summary');
  const mergeBtn = $('restore-merge');
  const replaceBtn = $('restore-replace');
  const themeRadios = document.querySelectorAll('input[name="theme"]');
  const categoriesBtn = $('categories-btn');
  const categoriesSheet = $('categories-form');
  const categoriesTitle = $('categories-title');
  const catListPane = $('cat-list-pane');
  const catEditPane = $('cat-edit-pane');
  const catList = $('cat-list');
  const catNameInput = $('category-name');
  const swatchPicker = $('swatch-picker');
  const catError = $('category-error');
  const catSaveBtn = $('category-save');
  const catDeleteBtn = $('category-delete');
  const installBtn = $('install-btn');

  // ---------- State ----------
  let expenses = loadExpenses();
  let budget = loadBudget(); // 0 means no budget set
  let activeSheet = null;
  let pendingRestore = null;
  let customCategories = loadCustomCategories();
  let themePref = loadTheme(); // 'system', 'light' or 'dark'
  let editingCategory = null; // name of the custom category being edited, or null when adding
  let reportPeriod = 'week';
  let changeListener = null; // set by sync.js, called after every save
  let muteNotify = false;
  const today = new Date();
  const view = { year: today.getFullYear(), month: today.getMonth(), category: 'All', query: '' };
  let dashboardPeriod = 'month';
  let transactionRange = 'month';
  let editingId = null;
  let lastFocus = null;
  let undoFn = null; // what the Undo button does right now
  let toastTimer = null;

  // ---------- Small helpers ----------
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function toISO(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseISO(iso) {
    const parts = iso.split('-').map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function monthKey(year, month) { return year + '-' + pad2(month + 1); }

  const moneyWhole = new Intl.NumberFormat(CURRENCY.locale, {
    style: 'currency', currency: CURRENCY.code, minimumFractionDigits: 0, maximumFractionDigits: 0
  });
  const moneyCents = new Intl.NumberFormat(CURRENCY.locale, {
    style: 'currency', currency: CURRENCY.code, minimumFractionDigits: 2, maximumFractionDigits: 2
  });

  function formatMoney(n) {
    return Number.isInteger(n) ? moneyWhole.format(n) : moneyCents.format(n);
  }

  function formatDay(iso) {
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (iso === toISO(now)) return 'Today';
    if (iso === toISO(yesterday)) return 'Yesterday';
    return parseISO(iso).toLocaleDateString(CURRENCY.locale, {
      weekday: 'short', day: 'numeric', month: 'short'
    });
  }

  function sum(items) {
    const total = items.reduce(function (t, e) { return t + e.amount; }, 0);
    return Math.round(total * 100) / 100;
  }

  // ---------- Storage ----------
  function loadExpenses() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(function (e) {
          return e && typeof e.amount === 'number' && typeof e.date === 'string' && typeof e.category === 'string';
        })
        .map(function (e) {
          return { id: e.id, amount: e.amount, category: e.category, note: String(e.note || ''), date: e.date };
        });
    } catch (err) {
      return [];
    }
  }

  function saveExpenses() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(expenses));
    } catch (err) {
      showToast('Could not save. Browser storage may be full or blocked.', false);
    }
    notifyChange();
  }

  function loadBudget() {
    try {
      const value = parseFloat(localStorage.getItem(BUDGET_KEY));
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch (err) {
      return 0;
    }
  }

  function saveBudget() {
    try {
      if (budget > 0) localStorage.setItem(BUDGET_KEY, String(budget));
      else localStorage.removeItem(BUDGET_KEY);
    } catch (err) {
      showToast('Could not save the budget. Browser storage may be blocked.', false);
    }
    notifyChange();
  }

  // Average spend per day for the month being viewed (null for future months)
  function dailyAverage(total) {
    const now = new Date();
    const thisMonth = now.getFullYear() * 12 + now.getMonth();
    const viewMonth = view.year * 12 + view.month;
    if (viewMonth > thisMonth) return null;
    const days = viewMonth === thisMonth
      ? now.getDate()
      : new Date(view.year, view.month + 1, 0).getDate();
    return total / days;
  }

  // Tell sync.js that something was saved
  function notifyChange() {
    if (!muteNotify && typeof changeListener === 'function') changeListener();
  }

  // ---------- Categories and theme ----------
  function allCategories() {
    return BUILT_IN.concat(customCategories, [OTHER]);
  }

  function categoryNames() {
    return allCategories().map(function (c) { return c.name; });
  }

  function colorFor(name) {
    const found = allCategories().find(function (c) { return c.name === name; });
    return found ? found.color : 'gray';
  }

  function categoryIconMarkup(name) {
    const icons = {
      Food: '<path d="M3 2v7a3 3 0 0 0 3 3v10"/><path d="M7 2v5"/><path d="M11 2v5"/><path d="M17 2v20"/><path d="M17 2c3 2 4 5 4 8h-4"/>',
      Transport: '<path d="M5 17h14l1-7-2-5H6l-2 5 1 7Z"/><path d="M4 10h16"/><path d="M7 17v3"/><path d="M17 17v3"/><circle cx="7.5" cy="13.5" r="1"/><circle cx="16.5" cy="13.5" r="1"/>',
      Bills: '<path d="M6 2h9l4 4v16l-4-2-4 2-5-2V2Z"/><path d="M14 2v5h5"/><path d="M9 11h6"/><path d="M9 15h6"/>',
      Shopping: '<path d="M5 8h14l1 13H4L5 8Z"/><path d="M9 8a3 3 0 0 1 6 0"/>',
      Health: '<path d="M20.8 8.6c0 5.2-8.8 11-8.8 11s-8.8-5.8-8.8-11A4.6 4.6 0 0 1 12 6.2a4.6 4.6 0 0 1 8.8 2.4Z"/><path d="M8 12h2l1.2-2.5L13 15l1.2-3H16"/>',
      Other: '<circle cx="12" cy="12" r="9"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>'
    };

    const markup = icons[name] || '<path d="M4 7h16v13H4z"/><path d="M8 7V4h8v3"/>';
    return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${markup}</svg>`;
  }

  function renderHeroChart(items) {
    const ring = document.getElementById('hero-chart-ring');
    const count = document.getElementById('hero-chart-count');
    const chart = document.getElementById('hero-chart');

    if (!ring || !count || !chart) return;

    const totals = {};

    items.forEach(function (item) {
      const category = item.category || 'Other';
      totals[category] = (totals[category] || 0) + Number(item.amount || 0);
    });

    const entries = Object.entries(totals)
      .filter(function (entry) { return entry[1] > 0; })
      .sort(function (a, b) { return b[1] - a[1]; });

    const total = entries.reduce(function (sum, entry) {
      return sum + entry[1];
    }, 0);

    const colors = {
      amber: '#F2AE57',
      blue: '#91A8DF',
      violet: '#8065D5',
      pink: '#CF78C7',
      green: '#65B89A',
      gray: '#9CA3AF'
    };

    if (!total) {
      ring.style.background = 'var(--line)';
      count.textContent = '0';
      chart.setAttribute('aria-label', 'No spending data');
      return;
    }

    let current = 0;

    const segments = entries.map(function (entry) {
      const percentage = entry[1] / total * 100;
      const start = current;
      current += percentage;

      const color = colors[colorFor(entry[0])] || '#9CA3AF';

      return color + ' ' + start + '% ' + current + '%';
    });

    ring.style.background =
      'conic-gradient(' + segments.join(', ') + ')';

    count.textContent = entries.length;
    chart.setAttribute(
      'aria-label',
      'Spending across ' + entries.length + ' categories'
    );
  }

  function cleanCategoryName(value) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  }

  // "ignore" is the category's own name while editing, so it does not clash with itself
  function nameTaken(name, ignore) {
    const lower = name.toLowerCase();
    if (lower === 'all') return true;
    return allCategories().some(function (c) {
      return c.name.toLowerCase() === lower && c.name !== ignore;
    });
  }

  // Keep only valid custom categories (from storage or from a backup file)
  function cleanCustomList(list, existing) {
    const result = [];
    const known = existing || [];
    const used = new Set(BUILT_IN.concat([OTHER], known).map(function (c) { return c.name.toLowerCase(); }));
    used.add('all');
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      if (known.length + result.length >= MAX_CUSTOM) return;
      const name = cleanCategoryName(raw.name);
      if (!name || used.has(name.toLowerCase())) return;
      used.add(name.toLowerCase());
      result.push({ name: name, color: COLORS.indexOf(raw.color) !== -1 ? raw.color : 'gray' });
    });
    return result;
  }

  function loadCustomCategories() {
    try {
      return cleanCustomList(JSON.parse(localStorage.getItem(CATEGORIES_KEY) || '[]'), []);
    } catch (err) {
      return [];
    }
  }

  function saveCustomCategories() {
    try {
      if (customCategories.length) localStorage.setItem(CATEGORIES_KEY, JSON.stringify(customCategories));
      else localStorage.removeItem(CATEGORIES_KEY);
    } catch (err) {
      showToast('Could not save categories. Browser storage may be blocked.', false);
    }
    notifyChange();
  }

  function loadTheme() {
    try {
      const value = localStorage.getItem(THEME_KEY);
      return value === 'light' || value === 'dark' ? value : 'system';
    } catch (err) {
      return 'system';
    }
  }

  function applyTheme() {
    const root = document.documentElement;
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    if (themePref === 'system') {
      delete root.dataset.theme;
      if (metas[0]) metas[0].setAttribute('content', '#f5f6fa');
      if (metas[1]) metas[1].setAttribute('content', '#0e1116');
    } else {
      root.dataset.theme = themePref;
      metas.forEach(function (m) {
        m.setAttribute('content', themePref === 'dark' ? '#0e1116' : '#f5f6fa');
      });
    }
  }

  function changeTheme(value) {
    themePref = value;
    try {
      if (value === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, value);
    } catch (err) { /* ignore */ }
    applyTheme();
  }

  // ---------- Font preferences ----------
  const FONT_KEY = 'expense-tracker:font';

  const FONT_OPTIONS = {
    google: '"Google Sans", Inter, sans-serif',
    inter: 'Inter, sans-serif',
    manrope: 'Manrope, sans-serif',
    jakarta: '"Plus Jakarta Sans", sans-serif',
    dm: '"DM Sans", sans-serif',
    roboto: 'Roboto, sans-serif',
    system: 'system-ui, -apple-system, "Segoe UI", sans-serif'
  };

  function loadFont() {
    try {
      const value = localStorage.getItem(FONT_KEY);
      return Object.prototype.hasOwnProperty.call(FONT_OPTIONS, value)
        ? value
        : 'inter';
    } catch (err) {
      return 'inter';
    }
  }

  function applyFont() {
    document.documentElement.style.setProperty(
      '--app-font',
      FONT_OPTIONS[fontPref]
    );
  }

  function changeFont(value) {
    if (!Object.prototype.hasOwnProperty.call(FONT_OPTIONS, value)) return;

    fontPref = value;

    try {
      if (value === 'inter') {
        localStorage.removeItem(FONT_KEY);
      } else {
        localStorage.setItem(FONT_KEY, value);
      }
    } catch (err) { /* ignore */ }

    applyFont();
  }

  // ---------- Filtering ----------
  function getTransactionDateRange() {
    if (transactionRange === 'all') return { start: '', end: '' };
    if (transactionRange === 'custom') return { start: transactionDateFrom.value, end: transactionDateTo.value };
    const anchor = new Date(view.year, view.month, Math.min(today.getDate(), new Date(view.year, view.month + 1, 0).getDate()));
    let start; let end;
    if (transactionRange === 'week') {
      start = new Date(anchor);
      start.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
      end = new Date(start); end.setDate(start.getDate() + 6);
    } else if (transactionRange === 'year') {
      start = new Date(view.year, 0, 1); end = new Date(view.year, 11, 31);
    } else {
      start = new Date(view.year, view.month, 1); end = new Date(view.year, view.month + 1, 0);
    }
    return { start: toISO(start), end: toISO(end) };
  }

  function getVisible() {
    const range = getTransactionDateRange();
    const q = view.query;
    return expenses.filter(function (e) {
      if (range.start && e.date < range.start) return false;
      if (range.end && e.date > range.end) return false;
      if (transactionRange === 'custom' && (!range.start || !range.end)) return false;
      if (view.category !== 'All' && e.category !== view.category) return false;
      if (q && (e.note + ' ' + e.category).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }

  // ---------- Dashboard period helpers ----------
  function getDashboardItems() {
    const anchor = new Date(view.year, view.month, Math.min(today.getDate(), new Date(view.year, view.month + 1, 0).getDate()));
    let start; let end;
    if (dashboardPeriod === 'week') {
      start = new Date(anchor);
      start.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
      end = new Date(start); end.setDate(start.getDate() + 6);
    } else if (dashboardPeriod === 'year') {
      start = new Date(view.year, 0, 1); end = new Date(view.year, 11, 31);
    } else {
      start = new Date(view.year, view.month, 1); end = new Date(view.year, view.month + 1, 0);
    }
    const startISO = toISO(start); const endISO = toISO(end);
    return expenses.filter(function (item) { return item.date >= startISO && item.date <= endISO; });
  }

  function getDashboardPeriodDays() {
    const anchor = new Date(
      view.year,
      view.month,
      Math.min(today.getDate(), new Date(view.year, view.month + 1, 0).getDate())
    );

    let start;
    let end;

    if (dashboardPeriod === 'week') {
      start = new Date(anchor);
      start.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
      end = new Date(start);
      end.setDate(start.getDate() + 6);
    } else if (dashboardPeriod === 'year') {
      start = new Date(view.year, 0, 1);
      end = new Date(view.year, 11, 31);
    } else {
      start = new Date(view.year, view.month, 1);
      end = new Date(view.year, view.month + 1, 0);
    }

    return Math.round(
      (Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()) -
        Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) /
      86400000
    ) + 1;
  }

  function updateDashboardInsights(items) {
    const topCategory = $('insight-top-category');
    const topAmount = $('insight-top-amount');
    const dailyAverage = $('insight-daily-average');

    if (!topCategory || !topAmount || !dailyAverage) return;

    const totals = {};

    items.forEach(function (item) {
      const category = item.category || 'Other';
      totals[category] = (totals[category] || 0) + Number(item.amount || 0);
    });

    const categories = Object.entries(totals)
      .sort(function (a, b) { return b[1] - a[1]; });

    if (categories.length && categories[0][1] > 0) {
      topCategory.textContent = categories[0][0];
      topAmount.textContent = formatMoney(categories[0][1]);
    } else {
      topCategory.textContent = '—';
      topAmount.textContent = 'No spending yet';
    }

    const total = sum(items);
    const days = getDashboardPeriodDays();

    dailyAverage.textContent = formatMoney(
      days > 0 ? total / days : 0
    );
  }

  function renderDashboardPeriod() {
    periodButtons.forEach(function (button) {
      const active = button.dataset.period === dashboardPeriod;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    const labels = { week: 'Spent this week', month: 'Spent this month', year: 'Spent this year' };
    heroLabel.textContent = labels[dashboardPeriod];
    const items = getDashboardItems();
    const total = sum(items);

    updateDashboardInsights(items);
    renderHeroChart(items);
    heroTotal.textContent = formatMoney(total);
    heroSub.textContent = items.length + (items.length === 1 ? ' transaction' : ' transactions');

    recentList.textContent = '';

    const sortedItems = items.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.id - a.id;
    });

    const recentItems = sortedItems.slice(0, 5);
    const dailyTotals = {};

    items.forEach(function (item) {
      dailyTotals[item.date] = (dailyTotals[item.date] || 0) + Number(item.amount || 0);
    });

    let currentDate = '';

    recentItems.forEach(function (item) {
      if (item.date !== currentDate) {
        currentDate = item.date;

        const group = document.createElement('div');
        group.className = 'recent__group';

        const heading = document.createElement('div');
        heading.className = 'recent__date';

        const dateParts = item.date.split('-');
        const date = new Date(
          Number(dateParts[0]),
          Number(dateParts[1]) - 1,
          Number(dateParts[2])
        );

        const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const yesterdayDate = new Date(todayDate);
        yesterdayDate.setDate(yesterdayDate.getDate() - 1);

        const itemDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());

        let dateLabel = date.toLocaleDateString(undefined, {
          weekday: 'long',
          day: 'numeric',
          month: 'short'
        });

        if (itemDate.getTime() === todayDate.getTime()) {
          dateLabel = 'Today';
        } else if (itemDate.getTime() === yesterdayDate.getTime()) {
          dateLabel = 'Yesterday';
        }

        const title = document.createElement('span');
        title.textContent = dateLabel;

        const total = document.createElement('strong');
        total.textContent = formatMoney(dailyTotals[item.date]);

        heading.append(title, total);
        group.append(heading);

        recentList.append(group);
      }

      recentList.lastElementChild.append(buildRow(item));
    });

    recentEmpty.hidden = items.length > 0;
  }

  // ---------- Render ----------
  function render() {
    monthLabel.textContent = new Date(view.year, view.month, 1).toLocaleDateString(CURRENCY.locale, {
      month: 'long', year: 'numeric'
    });
    updateChips();
    renderList();
    renderDashboardPeriod();
    renderInsights();
    updateBudgetPage();
    renderReports();
  }

  function buildRow(item) {
    const row = el('button', 'row');
    row.type = 'button';
    row.dataset.id = String(item.id);
    row.setAttribute('aria-label', 'Edit ' + item.category + ' expense, ' + formatMoney(item.amount));

    const icon = el('span', 'icon');
    icon.dataset.color = colorFor(item.category);
    icon.innerHTML = categoryIconMarkup(item.category);

    const main = el('span', 'row__main');
    main.append(el('span', 'row__title', item.category));
    if (item.note) main.append(el('span', 'row__note', item.note));

    row.append(icon, main, el('span', 'row__amount', formatMoney(item.amount)));
    return row;
  }

  function renderList() {
    const visible = getVisible().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.id - a.id;
    });

    const groups = new Map();
    visible.forEach(function (item) {
      if (!groups.has(item.date)) groups.set(item.date, []);
      groups.get(item.date).push(item);
    });

    listEl.textContent = '';
    if (transactionSummary) {
      const count = visible.length;
      transactionSummary.textContent = count + (count === 1 ? ' transaction' : ' transactions') + ' · ' + formatMoney(sum(visible));
    }
    groups.forEach(function (items, date) {
      const section = el('section', 'group');
      const head = el('div', 'group__head');
      head.append(el('span', '', formatDay(date)), el('span', '', formatMoney(sum(items))));
      section.append(head);
      items.forEach(function (item) { section.append(buildRow(item)); });
      listEl.append(section);
    });

    if (view.query) heroLabel.textContent = 'Matching transactions';
    else if (view.category !== 'All') heroLabel.textContent = view.category + ' transactions';
    else heroLabel.textContent = 'Filtered transactions';

    heroTotal.textContent = formatMoney(sum(visible));
    const countText = visible.length + (visible.length === 1 ? ' expense' : ' expenses');
    const perDay = dailyAverage(sum(visible));
    heroSub.textContent = perDay === null
      ? countText
      : countText + ' · ' + formatMoney(Math.round(perDay)) + ' per day';

    if (expenses.length === 0) {
      emptyEl.textContent = 'No expenses yet. Tap + to add your first one.';
      emptyEl.hidden = false;
    } else if (visible.length === 0) {
      emptyEl.textContent = 'No transactions found. Try changing the date range or clearing your filters.';
      emptyEl.hidden = false;
    } else {
      emptyEl.hidden = true;
    }
  }

  // ---------- Budget and category breakdown ----------
  function renderInsights() {
    const periodItems = getDashboardItems();
    const periodTotal = sum(periodItems);
    const noFilters = view.category === 'All' && !view.query;

    // Budget progress: only when you are looking at the whole month
    budgetBtn.textContent = budget ? 'Edit budget' : 'Set monthly budget';
    if (budget && noFilters && dashboardPeriod === 'month') {
      const left = Math.round((budget - periodTotal) * 100) / 100;
      const pct = Math.min(100, Math.round((periodTotal / budget) * 100));
      budgetFill.style.width = pct + '%';
      budgetFill.dataset.state = periodTotal > budget ? 'over' : (periodTotal >= budget * 0.8 ? 'warn' : 'ok');
      budgetTrack.setAttribute('aria-valuenow', String(pct));
      budgetText.textContent = left >= 0
        ? formatMoney(left) + ' left of ' + formatMoney(budget) + ' budget'
        : formatMoney(-left) + ' over your ' + formatMoney(budget) + ' budget';
      budgetBox.hidden = false;
    } else {
      budgetBox.hidden = true;
    }

    // Category breakdown: shows the month's split, tap a bar to filter
    breakdownList.textContent = '';
    if (periodItems.length === 0 || view.query) {
      breakdownEl.hidden = true;
      return;
    }

    const totals = new Map();
    periodItems.forEach(function (e) {
      totals.set(e.category, (totals.get(e.category) || 0) + e.amount);
    });

    Array.from(totals.entries())
      .sort(function (a, b) { return b[1] - a[1]; })
      .forEach(function (entry) {
        const name = entry[0];
        const amount = Math.round(entry[1] * 100) / 100;
        const share = periodTotal ? (amount / periodTotal) * 100 : 0;

        const row = el('button', 'bar-row');
        row.type = 'button';
        row.dataset.category = name;
        row.setAttribute('aria-pressed', String(view.category === name));
        row.setAttribute('aria-label', name + ': ' + formatMoney(amount) + ', ' + Math.round(share) + ' percent. Tap to filter.');

        const top = el('span', 'bar-row__top');
        top.append(el('span', 'bar-row__name', name), el('span', 'bar-row__amount', formatMoney(amount) + ' · ' + Math.round(share) + '%'));

        const track = el('span', 'bar-row__track');
        const fill = el('span', 'bar-row__fill');
        fill.dataset.color = colorFor(name);
        fill.style.width = share + '%';
        track.append(fill);

        row.append(top, track);
        breakdownList.append(row);
      });

    breakdownEl.hidden = false;
    $('breakdown-title').textContent = dashboardPeriod === 'week' ? 'Spending by category this week' : (dashboardPeriod === 'year' ? 'Spending by category this year' : 'Spending by category this month');
  }

  // ---------- Reports ----------
  function reportRange(period, offset) {
    const anchor = new Date(view.year, view.month, Math.min(today.getDate(), new Date(view.year, view.month + 1, 0).getDate()));
    let start; let end;
    if (period === 'week') {
      start = new Date(anchor);
      start.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7) + (offset * 7));
      end = new Date(start); end.setDate(start.getDate() + 6);
    } else if (period === 'year') {
      start = new Date(view.year + offset, 0, 1); end = new Date(view.year + offset, 11, 31);
    } else {
      start = new Date(view.year, view.month + offset, 1); end = new Date(view.year, view.month + offset + 1, 0);
    }
    return { start: toISO(start), end: toISO(end), startDate: start, endDate: end };
  }

  function renderReports() {
    const chart = $('report-chart');
    if (!chart) return;
    document.querySelectorAll('[data-report-period]').forEach(function (button) {
      const active = button.dataset.reportPeriod === reportPeriod;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    const range = reportRange(reportPeriod, 0);
    const previousRange = reportRange(reportPeriod, -1);
    const items = expenses.filter(function (e) { return e.date >= range.start && e.date <= range.end; });
    const previousItems = expenses.filter(function (e) { return e.date >= previousRange.start && e.date <= previousRange.end; });
    const total = sum(items); const previousTotal = sum(previousItems);
    const dayCount = Math.max(1, Math.round((range.endDate - range.startDate) / 86400000) + 1);
    $('report-total').textContent = formatMoney(total);
    $('report-count').textContent = items.length + (items.length === 1 ? ' transaction' : ' transactions');
    $('report-average').textContent = formatMoney(total / dayCount);
    const change = previousTotal > 0 ? ((total - previousTotal) / previousTotal) * 100 : null;
    $('report-change').textContent = change === null ? (total > 0 ? 'New activity' : '—') : ((change > 0 ? '+' : '') + Math.round(change) + '%');
    $('report-change').dataset.state = change === null ? 'neutral' : (change > 0 ? 'up' : 'down');
    $('report-previous').textContent = previousTotal > 0 ? 'Previous: ' + formatMoney(previousTotal) : 'No spending in previous period';
    $('report-trend-label').textContent = reportPeriod === 'week' ? 'Daily' : (reportPeriod === 'month' ? 'Weekly' : 'Monthly');
    $('report-empty').hidden = items.length > 0;

    // Build trend buckets: seven days, calendar weeks, or twelve months.
    const buckets = [];
    if (reportPeriod === 'week') {
      for (let i = 0; i < 7; i++) { const d = new Date(range.startDate); d.setDate(d.getDate() + i); buckets.push({ key: toISO(d), label: d.toLocaleDateString(CURRENCY.locale, { weekday: 'short' }), total: 0 }); }
    } else if (reportPeriod === 'month') {
      let d = new Date(range.startDate); let index = 1;
      while (d <= range.endDate) { const end = new Date(d.getFullYear(), d.getMonth(), Math.min(d.getDate() + 6, range.endDate.getDate())); buckets.push({ start: toISO(d), end: toISO(end), label: 'Week ' + index++, total: 0 }); d = new Date(end); d.setDate(d.getDate() + 1); }
    } else {
      for (let i = 0; i < 12; i++) buckets.push({ month: i, label: new Date(range.startDate.getFullYear(), i, 1).toLocaleDateString(CURRENCY.locale, { month: 'short' }), total: 0 });
    }
    items.forEach(function (item) {
      const bucket = buckets.find(function (b) { return b.key ? b.key === item.date : (b.start ? item.date >= b.start && item.date <= b.end : Number(item.date.slice(5, 7)) - 1 === b.month); });
      if (bucket) bucket.total += item.amount;
    });
    const max = Math.max(1, ...buckets.map(function (b) { return b.total; }));
    chart.textContent = '';
    chart.dataset.period = reportPeriod;
    buckets.forEach(function (bucket) {
      const col = el('div', 'report-chart__column');
      const amount = el('span', 'report-chart__amount', bucket.total ? formatMoney(bucket.total) : '—');
      const track = el('div', 'report-chart__track');
      const bar = el('div', 'report-chart__bar');
      bar.style.height = Math.max(bucket.total ? 5 : 0, bucket.total / max * 100) + '%';
      track.append(bar);
      col.append(amount, track, el('span', 'report-chart__label', bucket.label));
      chart.append(col);
    });

    const totals = new Map();
    items.forEach(function (item) { totals.set(item.category, (totals.get(item.category) || 0) + item.amount); });
    const categories = Array.from(totals.entries()).sort(function (a, b) { return b[1] - a[1]; });
    $('report-category-count').textContent = categories.length + (categories.length === 1 ? ' category' : ' categories');
    const categoryList = $('report-category-list'); categoryList.textContent = '';
    categories.forEach(function (entry) {
      const row = el('div', 'report-category-row');
      const top = el('div', 'report-category-row__top');
      const left = el('span', 'report-category-row__name');
      const icon = el('span', 'icon report-category-icon');
      icon.dataset.color = colorFor(entry[0]);
      icon.innerHTML = categoryIconMarkup(entry[0]);

      const name = el('span', 'report-category-row__label', entry[0]);
      left.append(icon, name);

      const percentage = Math.round(total ? entry[1] / total * 100 : 0);
      const right = el('strong', 'report-category-row__value',
        formatMoney(entry[1]) + ' · ' + percentage + '%'
      );

      top.append(left, right);

      const track = el('div', 'report-category-row__track'); const fill = el('div', 'report-category-row__fill');
      fill.style.width = (total ? entry[1] / total * 100 : 0) + '%'; fill.style.backgroundColor = colorFor(entry[0]);
      track.append(fill); row.append(top, track); categoryList.append(row);
    });
    if (!categories.length) categoryList.append(el('p', 'report-muted', 'No category spending to show for this period.'));
  }

  // ---------- Category chips (filter bar) ----------
  function buildChips() {
    chipsEl.textContent = '';
    ['All'].concat(categoryNames()).forEach(function (name) {
      const chip = el('button', 'chip', name);
      chip.type = 'button';
      chip.dataset.category = name;
      chipsEl.append(chip);
    });
  }

  function updateChips() {
    chipsEl.querySelectorAll('.chip').forEach(function (chip) {
      const active = chip.dataset.category === view.category;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
  }

  // ---------- Category picker (inside the sheet) ----------
  function buildPicker() {
    const keep = getCategory();
    pickerEl.textContent = '';
    categoryNames().forEach(function (name, i) {
      const label = el('label', 'cat-option');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'category';
      input.value = name;
      if (i === 0) input.checked = true;
      label.append(input, el('span', '', name));
      pickerEl.append(label);
    });
    setCategory(keep);
  }

  function getCategory() {
    const checked = pickerEl.querySelector('input:checked');
    return checked ? checked.value : categoryNames()[0];
  }

  function setCategory(name) {
    const inputs = Array.from(pickerEl.querySelectorAll('input'));
    const match = inputs.find(function (i) { return i.value === name; }) || inputs[inputs.length - 1];
    match.checked = true;
  }

  // ---------- Sheet (add / edit) ----------
  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function openSheet(id) {
    const item = id ? expenses.find(function (e) { return e.id === id; }) : null;
    if (id && !item) return;

    editingId = item ? item.id : null;

    sheetTitle.textContent = item ? 'Edit expense' : 'Add expense';
    saveBtn.textContent = item ? 'Save changes' : 'Save expense';
    deleteBtn.hidden = !item;

    amountInput.value = item ? String(item.amount) : '';
    setCategory(item ? item.category : (view.category !== 'All' ? view.category : categoryNames()[0]));
    noteInput.value = item ? item.note : '';
    dateInput.value = item ? item.date : toISO(new Date());
    showError('');

    openDialog(sheet, amountInput);
  }

  function openDialog(form, focusEl) {
    lastFocus = document.activeElement;
    activeSheet = form;
    backdrop.hidden = false;
    form.hidden = false;
    document.body.classList.add('sheet-open');
    history.pushState({ sheet: true }, '');
    focusEl.focus();
  }

  // Close the open sheet (the button, Esc, or tapping outside)
  function closeSheet() {
    if (!activeSheet) return;
    const addedHistory = !!(history.state && history.state.sheet);
    hideSheet();
    if (addedHistory) history.back(); // remove the entry the sheet added
  }

  // Hide the sheet only. The Android Back button has already moved the history back.
  function hideSheet() {
    if (!activeSheet) return;
    activeSheet.hidden = true;
    activeSheet = null;
    backdrop.hidden = true;
    document.body.classList.remove('sheet-open');
    editingId = null;
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  }

  function submitSheet(event) {
    event.preventDefault();

    const amount = parseFloat(amountInput.value);
    const date = dateInput.value;

    if (!Number.isFinite(amount) || amount <= 0) {
      showError('Enter an amount greater than 0.');
      amountInput.focus();
      return;
    }
    if (!date) {
      showError('Pick a date.');
      dateInput.focus();
      return;
    }

    const data = {
      amount: Math.round(amount * 100) / 100,
      category: getCategory(),
      note: noteInput.value.trim(),
      date: date
    };

    const wasEditing = editingId !== null;
    if (wasEditing) {
      const item = expenses.find(function (e) { return e.id === editingId; });
      if (item) Object.assign(item, data);
    } else {
      expenses.push(Object.assign({ id: Date.now() }, data));
    }

    saveExpenses();

    // Jump to the month of the saved expense so it is visible
    const saved = parseISO(date);
    view.year = saved.getFullYear();
    view.month = saved.getMonth();

    closeSheet();
    render();
    showToast(wasEditing ? 'Changes saved' : 'Expense saved', false);
  }

  function deleteFromSheet() {
    const item = expenses.find(function (e) { return e.id === editingId; });
    if (!item) return;
    expenses = expenses.filter(function (e) { return e.id !== item.id; });
    saveExpenses();
    closeSheet();
    render();
    undoFn = function () {
      expenses.push(item);
      const restored = parseISO(item.date);
      view.year = restored.getFullYear();
      view.month = restored.getMonth();
      saveExpenses();
      render();
    };
    showToast('Expense deleted', true);
  }

  // ---------- Budget sheet ----------
  function showBudgetError(message) {
    budgetError.textContent = message;
    budgetError.hidden = !message;
  }

  function openBudget() {
    budgetAmount.value = budget ? String(budget) : '';
    showBudgetError('');
    openDialog(budgetSheet, budgetAmount);
  }

  function submitBudget(event) {
    event.preventDefault();
    const raw = budgetAmount.value.trim();

    if (raw === '') {
      budget = 0;
    } else {
      const value = parseFloat(raw);
      if (!Number.isFinite(value) || value <= 0) {
        showBudgetError('Enter an amount greater than 0, or leave it empty to remove the budget.');
        budgetAmount.focus();
        return;
      }
      budget = Math.round(value * 100) / 100;
    }

    saveBudget();
    closeSheet();
    render();
    showToast(budget ? 'Budget saved' : 'Budget removed', false);
  }

  // ---------- Toast + undo ----------
  function showToast(message, withUndo) {
    clearTimeout(toastTimer);
    if (!withUndo) undoFn = null;
    toastText.textContent = message;
    toastUndo.hidden = !withUndo;
    toastEl.hidden = false;
    toastTimer = setTimeout(hideToast, UNDO_MS);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastEl.hidden = true;
    undoFn = null;
  }

  function undoLast() {
    const action = undoFn;
    hideToast();
    if (action) action();
  }

  // ---------- Category manager ----------
  // Rebuild everything that shows the category list
  function refreshCategoryUI() {
    if (view.category !== 'All' && categoryNames().indexOf(view.category) === -1) view.category = 'All';
    buildChips();
    buildPicker();
    renderCategoryList();
    renderCategoriesPage();
    render();
  }

  function renderCategoryList() {
    catList.textContent = '';
    allCategories().forEach(function (cat) {
      const custom = customCategories.indexOf(cat) !== -1;
      const row = el(custom ? 'button' : 'div', custom ? 'row' : 'row row--static');
      if (custom) {
        row.type = 'button';
        row.dataset.name = cat.name;
        row.setAttribute('aria-label', 'Edit category ' + cat.name);
      }

      const icon = el('span', 'icon');
      icon.dataset.color = cat.color;
      icon.innerHTML = categoryIconMarkup(cat.category);

      const main = el('span', 'row__main');
      main.append(el('span', 'row__title', cat.name));

      row.append(icon, main, el('span', 'row__tag', custom ? 'Edit' : 'Built-in'));
      catList.append(row);
    });
  }

  function buildSwatches() {
    COLORS.forEach(function (color) {
      const label = el('label', 'swatch');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'swatch';
      input.value = color;
      input.setAttribute('aria-label', color);
      const dot = el('span');
      dot.dataset.color = color;
      label.append(input, dot);
      swatchPicker.append(label);
    });
  }

  function getSwatch() {
    const checked = swatchPicker.querySelector('input:checked');
    return checked ? checked.value : 'teal';
  }

  function setSwatch(color) {
    const inputs = Array.from(swatchPicker.querySelectorAll('input'));
    const match = inputs.find(function (i) { return i.value === color; }) || inputs[0];
    match.checked = true;
  }

  function showCatError(message) {
    catError.textContent = message;
    catError.hidden = !message;
  }

  function showCatPane(mode) {
    catListPane.hidden = mode !== 'list';
    catEditPane.hidden = mode !== 'edit';
    categoriesTitle.textContent = mode === 'list' ? 'Categories' : (editingCategory ? 'Edit category' : 'New category');
  }

  function openCategories() {
    editingCategory = null;
    renderCategoryList();
    showCatPane('list');
    openDialog(categoriesSheet, $('category-add'));
  }

  function backToCategoryList() {
    editingCategory = null;
    renderCategoryList();
    showCatPane('list');
    $('category-add').focus();
  }

  // name = the custom category to edit, or null to add a new one
  function startEditCategory(name) {
    const cat = name ? customCategories.find(function (c) { return c.name === name; }) : null;
    if (name && !cat) return;
    editingCategory = cat ? cat.name : null;
    catNameInput.value = cat ? cat.name : '';
    setSwatch(cat ? cat.color : 'teal');
    catSaveBtn.textContent = cat ? 'Save changes' : 'Add category';
    catDeleteBtn.hidden = !cat;
    showCatError('');
    showCatPane('edit');
    catNameInput.focus();
  }

  function submitCategory(event) {
    event.preventDefault();
    const name = cleanCategoryName(catNameInput.value);
    const color = getSwatch();

    if (!name) {
      showCatError('Enter a name for the category.');
      catNameInput.focus();
      return;
    }
    if (name.toLowerCase() === 'all') {
      showCatError('"All" is reserved for the filter. Please choose another name.');
      catNameInput.focus();
      return;
    }
    if (nameTaken(name, editingCategory)) {
      showCatError('You already have a category with that name.');
      catNameInput.focus();
      return;
    }
    if (!editingCategory && customCategories.length >= MAX_CUSTOM) {
      showCatError('You can add up to ' + MAX_CUSTOM + ' custom categories.');
      return;
    }

    if (editingCategory) {
      const cat = customCategories.find(function (c) { return c.name === editingCategory; });
      if (cat) {
        const oldName = cat.name;
        cat.name = name;
        cat.color = color;
        if (oldName !== name) {
          expenses.forEach(function (e) { if (e.category === oldName) e.category = name; });
          if (view.category === oldName) view.category = name;
          saveExpenses();
        }
      }
    } else {
      customCategories.push({ name: name, color: color });
    }

    saveCustomCategories();
    refreshCategoryUI();
    backToCategoryList();
  }

  function deleteCategory() {
    if (!editingCategory) return;
    const name = editingCategory;
    const before = {
      expenses: expenses.map(function (e) { return Object.assign({}, e); }),
      customs: customCategories.slice()
    };

    customCategories = customCategories.filter(function (c) { return c.name !== name; });
    let moved = 0;
    expenses.forEach(function (e) {
      if (e.category === name) { e.category = 'Other'; moved += 1; }
    });

    saveExpenses();
    saveCustomCategories();
    refreshCategoryUI();
    backToCategoryList();

    undoFn = function () {
      expenses = before.expenses;
      customCategories = before.customs;
      saveExpenses();
      saveCustomCategories();
      refreshCategoryUI();
    };
    showToast(moved ? 'Category deleted. ' + plural(moved, 'expense') + ' moved to Other.' : 'Category deleted', true);
  }

  // ---------- Backup and restore ----------
  function round2(n) { return Math.round(n * 100) / 100; }

  function downloadFile(filename, text, mime) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function renderBackupStatus() {
    let stamp = 0;
    try { stamp = Number(localStorage.getItem(LAST_BACKUP_KEY)) || 0; } catch (err) { stamp = 0; }
    backupStatus.textContent = stamp
      ? 'Last backup: ' + new Date(stamp).toLocaleDateString(CURRENCY.locale, { day: 'numeric', month: 'short', year: 'numeric' })
      : 'No backup downloaded yet.';
  }

  function downloadBackup() {
    if (expenses.length === 0 && !budget && customCategories.length === 0) {
      showToast('Nothing to back up yet.', false);
      return;
    }
    const data = {
      app: 'expense-tracker',
      version: 1,
      exportedAt: new Date().toISOString(),
      budget: budget,
      categories: customCategories,
      expenses: expenses
    };
    downloadFile('expense-tracker-backup-' + toISO(new Date()) + '.json', JSON.stringify(data, null, 2), 'application/json');
    try { localStorage.setItem(LAST_BACKUP_KEY, String(Date.now())); } catch (err) { /* ignore */ }
    renderBackupStatus();
    showToast('Backup downloaded', false);
  }

  // Quote text for CSV. A leading = + - @ could run as a formula in Excel, so it gets a ' in front.
  function csvText(value) {
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function exportCsv() {
    if (expenses.length === 0) {
      showToast('No expenses to export yet.', false);
      return;
    }
    const sorted = expenses.slice().sort(function (a, b) {
      return a.date < b.date ? -1 : (a.date > b.date ? 1 : a.id - b.id);
    });
    const lines = ['Date,Category,Amount,Note'].concat(sorted.map(function (e) {
      return [csvText(e.date), csvText(e.category), e.amount.toFixed(2), csvText(e.note)].join(',');
    }));
    // The BOM makes Excel read the file as UTF-8
    downloadFile('expense-tracker-' + toISO(new Date()) + '.csv', '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast('CSV downloaded', false);
  }

  // Check one expense from a file. Returns a clean copy, or null if it is not usable.
  function cleanExpense(raw, allowed) {
    if (!raw || typeof raw !== 'object') return null;
    const amount = Number(raw.amount);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const date = typeof raw.date === 'string' ? raw.date : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || toISO(parseISO(date)) !== date) return null;
    const name = typeof raw.category === 'string' ? raw.category.trim() : '';
    const id = Number(raw.id);
    return {
      id: Number.isSafeInteger(id) && id > 0 ? id : 0, // anything else gets a fresh id when restored
      amount: round2(amount),
      category: allowed.has(name) ? name : 'Other',
      note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 80) : '',
      date: date
    };
  }

  function parseBackup(text) {
    let data;
    try { data = JSON.parse(text); } catch (err) { return null; }
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.expenses) ? data.expenses : null);
    if (!list) return null;

    const fileCategories = data && !Array.isArray(data) ? cleanCustomList(data.categories, []) : [];
    const allowed = new Set(categoryNames().concat(fileCategories.map(function (c) { return c.name; })));
    const cleaned = [];
    let skipped = 0;
    list.forEach(function (raw) {
      const item = cleanExpense(raw, allowed);
      if (item) cleaned.push(item); else skipped += 1;
    });

    const fileBudget = data && !Array.isArray(data) ? Number(data.budget) : 0;
    return {
      expenses: cleaned,
      categories: fileCategories,
      skipped: skipped,
      budget: Number.isFinite(fileBudget) && fileBudget > 0 ? round2(fileBudget) : 0
    };
  }

  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  function handleRestoreFile() {
    const file = restoreFile.files && restoreFile.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      restoreFile.value = '';
      showToast('That file is too large to be a backup.', false);
      return;
    }

    const reader = new FileReader();
    restoreBtn.classList.add('is-loading');
    restoreBtn.setAttribute('aria-busy', 'true');
    reader.onload = function () {
      const parsed = parseBackup(String(reader.result));
      if (!parsed || (parsed.expenses.length === 0 && !parsed.budget && parsed.categories.length === 0)) {
        showToast('That file is not a valid backup.', false);
        return;
      }
      pendingRestore = parsed;

      const parts = [plural(parsed.expenses.length, 'expense')];
      if (parsed.budget) parts.push('a monthly budget of ' + formatMoney(parsed.budget));
      if (parsed.categories.length) {
        parts.push(parsed.categories.length === 1 ? '1 custom category' : parsed.categories.length + ' custom categories');
      }
      let summary = 'Found ' + (parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0]);
      summary += '.';
      if (parsed.skipped) summary += ' ' + plural(parsed.skipped, 'unusable entry').replace('entrys', 'entries') + ' will be skipped.';
      restoreSummary.textContent = summary;

      openDialog(restoreSheet, mergeBtn);
    };
    reader.onerror = function () { showToast('Could not read that file.', false); };
    reader.onloadend = function () {
      restoreFile.value = '';
      restoreBtn.classList.remove('is-loading');
      restoreBtn.removeAttribute('aria-busy');
    };
    reader.readAsText(file);
  }

  function sameExpense(a, b) {
    return a.amount === b.amount && a.category === b.category && a.note === b.note && a.date === b.date;
  }

  function signature(e) {
    return [e.date, e.amount, e.category, e.note].join('|');
  }

  function applyRestore(mode) {
    if (!pendingRestore) return;
    const incoming = pendingRestore.expenses;
    const before = {
      expenses: expenses.map(function (e) { return Object.assign({}, e); }),
      budget: budget,
      customs: customCategories.slice()
    };

    if (mode === 'replace') {
      expenses = [];
      budget = pendingRestore.budget;
      customCategories = pendingRestore.categories.slice();
    } else {
      if (!budget && pendingRestore.budget) budget = pendingRestore.budget;
      customCategories = customCategories.concat(cleanCustomList(pendingRestore.categories, customCategories));
    }

    const byId = new Map();
    expenses.forEach(function (e) { byId.set(e.id, e); });
    const known = new Set(expenses.map(signature)); // what was already here before this restore

    let added = 0;
    let newest = '';
    incoming.forEach(function (item) {
      const existing = byId.get(item.id);
      if (existing && sameExpense(existing, item)) return; // already here
      if ((!item.id || existing) && known.has(signature(item))) return; // same entry under another id
      if (!item.id || existing) {
        let id = Date.now();
        while (byId.has(id)) id += 1;
        item.id = id;
      }
      byId.set(item.id, item);
      expenses.push(item);
      added += 1;
      if (item.date > newest) newest = item.date;
    });

    // Anything in a category that does not exist here falls back to Other
    const names = new Set(categoryNames());
    expenses.forEach(function (e) { if (!names.has(e.category)) e.category = 'Other'; });

    saveExpenses();
    saveBudget();
    saveCustomCategories();

    // Show the newest restored month with no filters, so the result is visible
    if (newest) {
      const d = parseISO(newest);
      view.year = d.getFullYear();
      view.month = d.getMonth();
    }
    view.category = 'All';
    view.query = '';
    searchInput.value = '';

    pendingRestore = null;
    closeSheet();
    refreshCategoryUI();

    undoFn = function () {
      expenses = before.expenses;
      budget = before.budget;
      customCategories = before.customs;
      saveExpenses();
      saveBudget();
      saveCustomCategories();
      refreshCategoryUI();
    };
    showToast(
      mode === 'replace'
        ? 'Restored ' + plural(added, 'expense')
        : 'Added ' + added + ' of ' + plural(incoming.length, 'expense'),
      true
    );
  }

  // ---------- Keyboard: Esc closes, Tab stays inside the sheet ----------
  function handleKeydown(event) {
    if (!activeSheet) return;
    if (event.key === 'Escape') {
      closeSheet();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusable = Array.from(activeSheet.querySelectorAll('input, button')).filter(function (n) {
      if (n.disabled || n.closest('[hidden]')) return false;
      return n.type !== 'radio' || n.checked;
    });
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // ---------- Events ----------
  function changeMonth(step) {
    const d = new Date(view.year, view.month + step, 1);
    view.year = d.getFullYear();
    view.month = d.getMonth();
    render();
  }

  $('prev-month').addEventListener('click', function () { changeMonth(-1); });
  $('next-month').addEventListener('click', function () { changeMonth(1); });
  periodButtons.forEach(function (button) { button.addEventListener('click', function () { dashboardPeriod = button.dataset.period; render(); }); });
  $('recent-see-all').addEventListener('click', function () { switchPage('entries'); });
  document.querySelectorAll('[data-report-period]').forEach(function (button) { button.addEventListener('click', function () { reportPeriod = button.dataset.reportPeriod; renderReports(); }); });
  recentList.addEventListener('click', function (event) { const row = event.target.closest('.row'); if (row) openSheet(Number(row.dataset.id)); });

  searchInput.addEventListener('input', function () {
    view.query = searchInput.value.trim().toLowerCase();
    render();
  });

  transactionPeriod.addEventListener('change', function () {
    transactionRange = transactionPeriod.value;
    customDateRange.hidden = transactionRange !== 'custom';
    render();
  });
  [transactionDateFrom, transactionDateTo].forEach(function (input) {
    input.addEventListener('change', function () {
      if (transactionDateFrom.value && transactionDateTo.value && transactionDateFrom.value > transactionDateTo.value) {
        transactionDateTo.setCustomValidity('End date must be on or after the start date.');
        transactionDateTo.reportValidity();
        return;
      }
      transactionDateTo.setCustomValidity('');
      render();
    });
  });
  $('transaction-reset').addEventListener('click', function () {
    transactionRange = 'month';
    transactionPeriod.value = 'month';
    customDateRange.hidden = true;
    transactionDateFrom.value = '';
    transactionDateTo.value = '';
    view.category = 'All';
    view.query = '';
    searchInput.value = '';
    render();
  });

  chipsEl.addEventListener('click', function (event) {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    view.category = chip.dataset.category;
    render();
  });

  listEl.addEventListener('click', function (event) {
    const row = event.target.closest('.row');
    if (row) openSheet(Number(row.dataset.id));
  });

  addBtn.addEventListener('click', function () { openSheet(null); });
  $('close-btn').addEventListener('click', closeSheet);
  backdrop.addEventListener('click', closeSheet);
  sheet.addEventListener('submit', submitSheet);
  deleteBtn.addEventListener('click', deleteFromSheet);
  toastUndo.addEventListener('click', undoLast);
  budgetBtn.addEventListener('click', openBudget);
  $('budget-close').addEventListener('click', closeSheet);
  budgetSheet.addEventListener('submit', submitBudget);

  themeRadios.forEach(function (radio) {
    radio.addEventListener('change', function () { if (radio.checked) changeTheme(radio.value); });
  });

  categoriesBtn.addEventListener('click', openCategories);
  $('categories-close').addEventListener('click', closeSheet);

  // ---------- Sidebar navigation and page switching ----------
  const sidebar = $('sidebar');
  const sidebarBackdrop = $('sidebar-backdrop');
  const menuToggle = $('menu-toggle');
  let activePage = 'home';

  function closeSidebar() {
    if (!sidebar) return;
    sidebar.classList.remove('is-open');
    sidebarBackdrop.hidden = true;
    sidebar.setAttribute('aria-hidden', 'true');
    menuToggle.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('sidebar-open');
  }
  function openSidebar() {
    sidebar.classList.add('is-open');
    sidebarBackdrop.hidden = false;
    sidebar.setAttribute('aria-hidden', 'false');
    menuToggle.setAttribute('aria-expanded', 'true');
    document.body.classList.add('sidebar-open');
    $('sidebar-close').focus();
  }
  function switchPage(name) {
    const validPages = ['home', 'entries', 'reports', 'categories', 'budgets', 'settings'];
    if (validPages.indexOf(name) === -1) return;
    activePage = name;
    document.querySelectorAll('[data-page]').forEach(function (page) {
      const active = page.dataset.page === name;
      page.hidden = !active;
      page.classList.toggle('page--active', active);
      page.classList.remove('page--enter');
      if (active) {
        // Restart the entrance animation only for the page being opened.
        void page.offsetWidth;
        page.classList.add('page--enter');
      }
    });
    sidebar.querySelectorAll('[data-menu]').forEach(function (item) {
      const active = item.dataset.menu === name;
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    const isHome = name === 'home';
    $('topbar-month').hidden = !isHome;
    $('topbar-page').hidden = isHome;
    menuToggle.hidden = !isHome;
    const pageTitles = { entries: 'Transactions', reports: 'Reports', categories: 'Categories', budgets: 'Budgets', settings: 'Settings' };
    $('topbar-page-title').textContent = pageTitles[name] || 'Home';
    document.querySelectorAll('[data-bottom-menu]').forEach(function (item) {
      const active = item.dataset.bottomMenu === name || (name === 'entries' && item.dataset.bottomMenu === 'home') || (name === 'categories' && item.dataset.bottomMenu === 'settings');
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  menuToggle.addEventListener('click', openSidebar);
  $('page-back').addEventListener('click', function () { switchPage('home'); });
  $('bottom-nav').addEventListener('click', function (event) {
    const item = event.target.closest('[data-bottom-menu]');
    if (!item) return;
    switchPage(item.dataset.bottomMenu);
    if (item.dataset.bottomMenu === 'settings') { /* Settings remains the entry point for category management. */ }
  });
  $('sidebar-close').addEventListener('click', closeSidebar);
  sidebarBackdrop.addEventListener('click', closeSidebar);
  sidebar.addEventListener('click', function (event) {
    const item = event.target.closest('[data-menu]');
    if (!item) return;
    const destination = item.dataset.menu;
    closeSidebar();
    switchPage(destination);
    if (destination === 'categories') { refreshCategoryUI(); renderCategoriesPage(); }
  });
  $('open-categories-page').addEventListener('click', openCategories);
  $('categories-page-list').addEventListener('click', function (event) {
    const row = event.target.closest('[data-page-category]');
    if (row) startEditCategory(row.dataset.pageCategory);
  });
  $('budget-page-btn').addEventListener('click', openBudget);
  function renderCategoriesPage() {
    const list = $('categories-page-list');
    if (!list) return;
    list.textContent = '';
    const categories = allCategories();
    $('categories-page-count').textContent = categories.length + (categories.length === 1 ? ' category' : ' categories');
    categories.forEach(function (cat) {
      const custom = customCategories.some(function (item) { return item.name === cat.name; });
      const row = el(custom ? 'button' : 'div', custom ? 'category-page-row category-page-row--editable' : 'category-page-row');
      if (custom) {
        row.type = 'button';
        row.dataset.pageCategory = cat.name;
        row.setAttribute('aria-label', 'Edit category ' + cat.name);
      }
      const icon = el('span', 'icon category-page-icon');
      icon.dataset.color = cat.color;
      icon.innerHTML = categoryIconMarkup(cat.name);
      const name = el('span', 'category-page-name', cat.name);
      const tag = el('span', 'category-page-tag', custom ? 'Custom · Edit' : 'Built-in');
      row.append(icon, name, tag);
      list.append(row);
    });
  }
  function updateBudgetPage() {
    const summary = $('budget-page-summary');
    const button = $('budget-page-btn');
    if (!summary || !button) return;
    const prefix = monthKey(today.getFullYear(), today.getMonth());
    const monthTotal = sum(expenses.filter(function (e) { return e.date.startsWith(prefix); }));
    const track = $('budget-page-track');
    const fill = $('budget-page-fill');
    const note = $('budget-page-note');
    const donut = $('budget-donut');
    const donutRing = $('budget-donut-ring');
    const donutPercent = $('budget-donut-percent');
    const donutSpent = $('budget-donut-spent');
    const donutRemaining = $('budget-donut-remaining');

    $('budget-page-period').textContent = new Date(today.getFullYear(), today.getMonth(), 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (budget > 0) {
      const pct = Math.round(monthTotal / budget * 100);
      const remaining = budget - monthTotal;
      donut.hidden = false;

      const usedPercent = Math.round(monthTotal / budget * 100);
      const visualPercent = Math.min(100, Math.max(0, monthTotal / budget * 100));

      donutPercent.textContent = usedPercent + '%';
      donutSpent.textContent = formatMoney(monthTotal);
      donutRemaining.textContent = remaining >= 0
        ? formatMoney(remaining)
        : formatMoney(0);

      donutRing.style.background = visualPercent >= 100
        ? 'var(--brand)'
        : 'conic-gradient(var(--brand) 0% ' + visualPercent +
        '%, var(--line) ' + visualPercent + '% 100%)';
      summary.textContent = formatMoney(monthTotal) + ' / ' + formatMoney(budget);
      track.hidden = false;
      fill.style.width = Math.min(100, pct) + '%';
      fill.dataset.state = pct >= 100 ? 'over' : (pct >= 80 ? 'warn' : 'ok');
      note.textContent = remaining >= 0
        ? formatMoney(remaining) + ' remaining · ' + pct + '% of your monthly budget used.'
        : formatMoney(Math.abs(remaining)) + ' over budget · ' + pct + '% of your monthly budget used.';
    } else {
      donut.hidden = true;
      summary.textContent = 'No monthly budget has been set.';
      track.hidden = true;
      note.textContent = 'Set a monthly limit to keep an eye on your spending.';
    }
    button.textContent = budget > 0 ? 'Edit monthly budget' : 'Set monthly budget';
  }
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && sidebar.classList.contains('is-open')) closeSidebar();
  });
  $('sidebar-logout').addEventListener('click', function () {
    closeSidebar();
    const signOutButton = $('signout-btn');
    if (signOutButton && !signOutButton.hidden) signOutButton.click();
    else showToast('You are not signed in.', false);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && sidebar.classList.contains('is-open')) closeSidebar();
  });
  $('category-add').addEventListener('click', function () { startEditCategory(null); });
  $('category-back').addEventListener('click', backToCategoryList);
  categoriesSheet.addEventListener('submit', submitCategory);
  catDeleteBtn.addEventListener('click', deleteCategory);
  catList.addEventListener('click', function (event) {
    const row = event.target.closest('.row');
    if (row && row.dataset.name) startEditCategory(row.dataset.name);
  });

  backupBtn.addEventListener('click', downloadBackup);
  csvBtn.addEventListener('click', exportCsv);
  restoreBtn.addEventListener('click', function () { restoreFile.click(); });
  restoreFile.addEventListener('change', handleRestoreFile);
  $('restore-close').addEventListener('click', closeSheet);
  restoreSheet.addEventListener('submit', function (event) { event.preventDefault(); });
  mergeBtn.addEventListener('click', function () { applyRestore('merge'); });
  replaceBtn.addEventListener('click', function () { applyRestore('replace'); });

  breakdownList.addEventListener('click', function (event) {
    const row = event.target.closest('.bar-row');
    if (!row) return;
    view.category = view.category === row.dataset.category ? 'All' : row.dataset.category;
    render();
  });
  document.addEventListener('keydown', handleKeydown);

  // ---------- Install as an app and work offline ----------
  let installPrompt = null;
  const runningAsApp = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault(); // keep it, so our own button can show the install question
    installPrompt = event;
    if (!runningAsApp) installBtn.hidden = false;
  });

  installBtn.addEventListener('click', function () {
    if (!installPrompt) return;
    installPrompt.prompt();
    installPrompt.userChoice.then(function () {
      installPrompt = null;
      installBtn.hidden = true;
    });
  });

  window.addEventListener('appinstalled', function () {
    installBtn.hidden = true;
    showToast('App installed', false);
  });

  window.addEventListener('popstate', function () { if (activeSheet) hideSheet(); });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* offline support is optional */ });
    });
  }

  // ---------- Hooks for cloud sync (js/sync.js) ----------
  function copyOf(item) { return Object.assign({}, item); }

  window.ExpenseTracker = {
    getData: function () {
      return { expenses: expenses.map(copyOf), budget: budget, categories: customCategories.map(copyOf) };
    },
    // Replace everything with data that came from the cloud. This does not trigger a new sync.
    applyData: function (data) {
      expenses = data.expenses.map(copyOf);
      budget = data.budget > 0 ? data.budget : 0;
      customCategories = cleanCustomList(data.categories, []);
      muteNotify = true;
      saveExpenses();
      saveBudget();
      saveCustomCategories();
      muteNotify = false;
      refreshCategoryUI();
    },
    onChange: function (fn) { changeListener = fn; },
    sanitizeCategories: function (list) { return cleanCustomList(list, []); }
  };

  // ---------- Init ----------
  applyTheme();
  themeRadios.forEach(function (radio) { radio.checked = radio.value === themePref; });
  buildSwatches();
  buildChips();
  buildPicker();
  render();
  renderBackupStatus();

  // The home-screen shortcut "Add expense" opens the app with ?add=1
  if (new URLSearchParams(window.location.search).get('add') === '1') {
    window.history.replaceState(null, '', window.location.pathname);
    openSheet(null);
  }
})();