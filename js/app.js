(function () {
  'use strict';

  // ---------- Settings ----------
  const STORAGE_KEY = 'expense-tracker:v1'; // same key as Phase 1, so old data still shows
  const CATEGORIES = ['Food', 'Transport', 'Bills', 'Shopping', 'Health', 'Other'];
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

  // ---------- State ----------
  let expenses = loadExpenses();
  const today = new Date();
  const view = { year: today.getFullYear(), month: today.getMonth(), category: 'All', query: '' };
  let editingId = null;
  let lastFocus = null;
  let undoItem = null;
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
    return items.reduce(function (total, e) { return total + e.amount; }, 0);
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
  }

  // ---------- Filtering ----------
  function getVisible() {
    const prefix = monthKey(view.year, view.month);
    const q = view.query;
    return expenses.filter(function (e) {
      if (!e.date.startsWith(prefix)) return false;
      if (view.category !== 'All' && e.category !== view.category) return false;
      if (q && (e.note + ' ' + e.category).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }

  // ---------- Render ----------
  function render() {
    monthLabel.textContent = new Date(view.year, view.month, 1).toLocaleDateString(CURRENCY.locale, {
      month: 'long', year: 'numeric'
    });
    updateChips();
    renderList();
  }

  function buildRow(item) {
    const row = el('button', 'row');
    row.type = 'button';
    row.dataset.id = String(item.id);
    row.setAttribute('aria-label', 'Edit ' + item.category + ' expense, ' + formatMoney(item.amount));

    const icon = el('span', 'icon');
    icon.dataset.cat = item.category.toLowerCase();
    icon.appendChild(el('i', 'icon__dot'));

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
    groups.forEach(function (items, date) {
      const section = el('section', 'group');
      const head = el('div', 'group__head');
      head.append(el('span', '', formatDay(date)), el('span', '', formatMoney(sum(items))));
      section.append(head);
      items.forEach(function (item) { section.append(buildRow(item)); });
      listEl.append(section);
    });

    if (view.query) heroLabel.textContent = 'Matching this month';
    else if (view.category !== 'All') heroLabel.textContent = view.category + ' this month';
    else heroLabel.textContent = 'Spent this month';

    heroTotal.textContent = formatMoney(sum(visible));
    heroSub.textContent = visible.length + (visible.length === 1 ? ' expense' : ' expenses');

    if (expenses.length === 0) {
      emptyEl.textContent = 'No expenses yet. Tap + to add your first one.';
      emptyEl.hidden = false;
    } else if (visible.length === 0) {
      emptyEl.textContent = 'Nothing found. Try another month or clear the search.';
      emptyEl.hidden = false;
    } else {
      emptyEl.hidden = true;
    }
  }

  // ---------- Category chips (filter bar) ----------
  function buildChips() {
    ['All'].concat(CATEGORIES).forEach(function (name) {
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
    CATEGORIES.forEach(function (name, i) {
      const label = el('label', 'cat-option');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'category';
      input.value = name;
      if (i === 0) input.checked = true;
      label.append(input, el('span', '', name));
      pickerEl.append(label);
    });
  }

  function getCategory() {
    const checked = pickerEl.querySelector('input:checked');
    return checked ? checked.value : CATEGORIES[0];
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
    lastFocus = document.activeElement;

    sheetTitle.textContent = item ? 'Edit expense' : 'Add expense';
    saveBtn.textContent = item ? 'Save changes' : 'Save expense';
    deleteBtn.hidden = !item;

    amountInput.value = item ? String(item.amount) : '';
    setCategory(item ? item.category : (view.category !== 'All' ? view.category : CATEGORIES[0]));
    noteInput.value = item ? item.note : '';
    dateInput.value = item ? item.date : toISO(new Date());
    showError('');

    backdrop.hidden = false;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    amountInput.focus();
  }

  function closeSheet() {
    sheet.hidden = true;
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
    undoItem = item;
    showToast('Expense deleted', true);
  }

  // ---------- Toast + undo ----------
  function showToast(message, withUndo) {
    clearTimeout(toastTimer);
    if (!withUndo) undoItem = null;
    toastText.textContent = message;
    toastUndo.hidden = !withUndo;
    toastEl.hidden = false;
    toastTimer = setTimeout(hideToast, UNDO_MS);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastEl.hidden = true;
    undoItem = null;
  }

  function undoDelete() {
    if (!undoItem) return;
    expenses.push(undoItem);
    const restored = parseISO(undoItem.date);
    view.year = restored.getFullYear();
    view.month = restored.getMonth();
    saveExpenses();
    hideToast();
    render();
  }

  // ---------- Keyboard: Esc closes, Tab stays inside the sheet ----------
  function handleKeydown(event) {
    if (sheet.hidden) return;
    if (event.key === 'Escape') {
      closeSheet();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusable = Array.from(sheet.querySelectorAll('input, button')).filter(function (n) {
      if (n.disabled || n.hidden) return false;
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

  searchInput.addEventListener('input', function () {
    view.query = searchInput.value.trim().toLowerCase();
    renderList();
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
  toastUndo.addEventListener('click', undoDelete);
  document.addEventListener('keydown', handleKeydown);

  // ---------- Init ----------
  buildChips();
  buildPicker();
  render();
})();