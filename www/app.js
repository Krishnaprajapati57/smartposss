// app.js — Live API, offline cache, barcode lookup, billing & thermal printing
const CFG = window.SMARTPOS_CONFIG || {};
const CUR = CFG.currency || '₹';

const DEMO_PRODUCTS = [
  { barcode: '890101', name: 'A4 Spiral Notebook', price: 65, stock: 50 },
  { barcode: '890102', name: 'Gel Pen Pack (Blue)', price: 45, stock: 80 },
  { barcode: '890103', name: 'Organic Green Tea', price: 140, stock: 30 },
  { barcode: '890104', name: 'Whole Wheat Bread', price: 42, stock: 40 },
  { barcode: '890105', name: 'Geometry Box Set', price: 110, stock: 25 },
  { barcode: '890106', name: 'Almond Milk 1L', price: 185, stock: 20 }
];

let products = [];
let transactions = [];
let cart = [];
let currentReceiptData = null;
let html5QrcodeScanner = null;
let bluetoothCharacteristic = null;
let currentOperator = 'Admin';
let discoveredProduct = null;
let authToken = localStorage.getItem('smartpos_token') || '';
let isNativeApp = false;
let nativeBle = null;
let nativeDeviceId = null;

const $ = id => document.getElementById(id);
const money = n => `${CUR}${(Number(n) || 0).toFixed(2)}`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));

// ---------- API helpers ----------
function getApiBase() {
  const saved = localStorage.getItem('smartpos_api_base');
  if (saved) return saved.replace(/\/+$/, '');
  const configured = (CFG.apiBase || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (['localhost', '127.0.0.1'].includes(location.hostname)) return 'http://localhost:3000/api';
  return `${location.origin}/api`;
}

async function api(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(getApiBase() + path, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...(options.headers || {})
      }
    });
    let data = null;
    try { data = await response.json(); } catch (_) { /* no JSON body */ }
    if (response.status === 401) {
      authToken = '';
      localStorage.removeItem('smartpos_token');
      logout();
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    return { ok: false, error: err.name === 'AbortError' ? 'Request timed out' : (err.message || 'Network error') };
  } finally {
    clearTimeout(timer);
  }
}

function setConnectionBadge(online, label) {
  const el = $('connection-badge');
  if (!el) return;
  el.textContent = label || (online ? 'Live' : 'Offline');
  el.className = `badge ${online ? 'bg-success' : 'bg-warning text-dark'}`;
}

// ---------- Data loading ----------
async function loadProducts() {
  const res = await api('/products');
  if (res.ok && Array.isArray(res.data) && res.data.length) {
    products = res.data;
    localStorage.setItem('smartpos_products_cache', JSON.stringify(products));
    setConnectionBadge(true, 'Live');
  } else {
    const cached = JSON.parse(localStorage.getItem('smartpos_products_cache') || 'null');
    products = Array.isArray(cached) && cached.length ? cached : DEMO_PRODUCTS;
    setConnectionBadge(false, 'Offline');
  }
  renderQuickProducts();
}

// The SQL layer uses snake_case columns; normalize them to the shape the UI uses.
const normalizeBill = b => ({
  ...b,
  invoiceNo: b.invoiceNo || b.invoice_no,
  discountAmt: b.discountAmt ?? b.discount_amt ?? 0,
  taxAmt: b.taxAmt ?? b.tax_amt ?? 0,
  clientRef: b.clientRef || b.client_ref,
  date: b.bill_date || b.date || new Date().toISOString(),
  items: Array.isArray(b.items) ? b.items : []
});

async function loadTransactions() {
  const res = await api('/bills');
  if (res.ok && Array.isArray(res.data)) {
    transactions = res.data.map(normalizeBill);
    localStorage.setItem('smartpos_transactions_cache', JSON.stringify(transactions));
  } else {
    transactions = JSON.parse(localStorage.getItem('smartpos_transactions_cache') || '[]');
  }
  renderReports();
}

async function syncQueuedBills() {
  const queued = JSON.parse(localStorage.getItem('smartpos_queued_bills') || '[]');
  if (!queued.length || !navigator.onLine) return 0;
  const res = await api('/bills/sync', { method: 'POST', body: JSON.stringify({ bills: queued }) });
  if (res.ok) {
    localStorage.removeItem('smartpos_queued_bills');
    await loadProducts();
    await loadTransactions();
  }
  return res.ok ? queued.length : 0;
}

// ---------- Login / navigation ----------
async function requestServerToken(pin, operator) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(getApiBase() + '/login', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin, operator })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.token) return { ok: false, error: data.error || 'Login failed' };
    authToken = data.token;
    localStorage.setItem('smartpos_token', authToken);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.name === 'AbortError' ? 'Request timed out' : err.message };
  } finally {
    clearTimeout(timer);
  }
}

function showLoginError(message) {
  const el = $('login-error');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('d-none');
}

document.getElementById('login-form').addEventListener('submit', async function (e) {
  e.preventDefault();
  const pinInput = document.getElementById('login-pin');
  const pin = pinInput.value.trim();
  const expected = localStorage.getItem('smartpos_pin') || '1234';
  if (pin !== expected) {
    pinInput.classList.add('is-invalid');
    return;
  }
  pinInput.classList.remove('is-invalid');
  $('login-error')?.classList.add('d-none');

  const cachedToken = authToken;
  const result = await requestServerToken(pin, document.getElementById('login-user').value);
  if (!result.ok) {
    // A previously issued token still lets a returning user work while offline.
    if (!cachedToken) {
      showLoginError('First login needs a connection to the backend. ' + (result.error || ''));
      return;
    }
    authToken = cachedToken;
  }

  currentOperator = document.getElementById('login-user').value;
  document.getElementById('active-operator-label').textContent = `Operator: ${currentOperator}`;
  document.getElementById('login-screen').classList.add('d-none');
  initApp();
});

function logout() {
  stopCameraScanner();
  authToken = '';
  localStorage.removeItem('smartpos_token');
  document.getElementById('login-screen').classList.remove('d-none');
}

function switchTab(tab) {
  ['pos', 'inventory', 'reports'].forEach(t => {
    document.getElementById(`view-${t}`).classList.add('d-none');
    const btn = document.getElementById(`tab-${t}`);
    btn.classList.remove('btn-success');
    btn.classList.add('btn-outline-light');
  });
  document.getElementById(`view-${tab}`).classList.remove('d-none');
  const active = document.getElementById(`tab-${tab}`);
  active.classList.remove('btn-outline-light');
  active.classList.add('btn-success');

  if (tab === 'inventory') renderInventoryTable();
  if (tab === 'reports') loadTransactions();
}

// ---------- Camera scanner ----------
function startCameraScanner() {
  document.getElementById('reader-wrapper').classList.remove('d-none');
  document.getElementById('start-cam-btn').classList.add('d-none');
  document.getElementById('stop-cam-btn').classList.remove('d-none');

  if (typeof Html5Qrcode === 'undefined') {
    alert('Scanner library is not loaded. Check your internet connection, or type the barcode manually.');
    stopCameraScanner();
    return;
  }
  html5QrcodeScanner = new Html5Qrcode('reader');
  html5QrcodeScanner.start(
    { facingMode: 'environment' },
    { fps: 10, qrbox: { width: 250, height: 120 } },
    decodedText => scanBarcode(decodedText),
    () => {}
  ).catch(() => {
    alert('Camera access unavailable. Use manual input or tap a product below.');
    stopCameraScanner();
  });
}

function stopCameraScanner() {
  if (html5QrcodeScanner) {
    html5QrcodeScanner.stop().then(() => {
      html5QrcodeScanner.clear();
      html5QrcodeScanner = null;
    }).catch(() => {});
  }
  document.getElementById('reader-wrapper').classList.add('d-none');
  document.getElementById('start-cam-btn').classList.remove('d-none');
  document.getElementById('stop-cam-btn').classList.add('d-none');
}

// ---------- Barcode lookup + cart ----------
async function scanBarcode(code) {
  code = String(code).trim();
  if (!code) return;
  const feedback = document.getElementById('scan-feedback');
  const local = products.find(p => p.barcode === code);
  if (local) {
    addToCart(local);
    feedback.innerHTML = `<span class="text-success fw-semibold">Added: ${esc(local.name)} (${money(local.price)})</span>`;
    return;
  }

  feedback.innerHTML = '<span class="text-muted">Looking up this barcode online…</span>';
  const res = await api(`/lookup/${encodeURIComponent(code)}`);
  if (res.ok && res.data?.found && res.data.name) {
    discoveredProduct = res.data;
    feedback.innerHTML = `<span class="text-success fw-semibold">Found online: ${esc(res.data.name)}. Set your price to add it.</span>`;
    showDiscoverModal(res.data);
  } else {
    feedback.innerHTML = `<span class="text-danger fw-semibold">Barcode "${esc(code)}" not found. Add it from the Products tab.</span>`;
  }
}

function handleManualBarcode(e) {
  e.preventDefault();
  const input = document.getElementById('barcode-input');
  if (input.value.trim()) {
    scanBarcode(input.value.trim());
    input.value = '';
  }
}

function showDiscoverModal(info) {
  $('discover-name').textContent = info.name || 'Unknown product';
  $('discover-meta').textContent = [info.brand, info.quantity, info.source].filter(Boolean).join(' • ');
  $('discover-image').src = info.imageUrl || '';
  $('discover-image').style.display = info.imageUrl ? 'block' : 'none';
  $('discover-price').value = '';
  $('discover-modal').classList.remove('d-none');
}

async function confirmDiscoveredProduct() {
  if (!discoveredProduct) return;
  const price = parseFloat($('discover-price').value);
  if (!(price >= 0)) return alert('Enter a valid selling price.');
  const product = {
    barcode: discoveredProduct.barcode,
    name: discoveredProduct.name,
    price,
    stock: 0,
    imageUrl: discoveredProduct.imageUrl || ''
  };
  const res = await api('/products', { method: 'POST', body: JSON.stringify(product) });
  if (res.ok) Object.assign(product, res.data);
  products.push(product);
  localStorage.setItem('smartpos_products_cache', JSON.stringify(products));
  $('discover-modal').classList.add('d-none');
  addToCart(product);
  renderQuickProducts();
  renderInventoryTable();
  discoveredProduct = null;
}

function addToCart(product) {
  const existing = cart.find(item => item.barcode === product.barcode);
  if (existing) existing.qty += 1;
  else cart.push({ ...product, qty: 1 });
  renderCart();
}

function updateQty(barcode, delta) {
  const idx = cart.findIndex(item => item.barcode === barcode);
  if (idx > -1) {
    cart[idx].qty += delta;
    if (cart[idx].qty <= 0) cart.splice(idx, 1);
    renderCart();
  }
}

function clearCart() {
  cart = [];
  renderCart();
}

function renderCart() {
  const container = document.getElementById('cart-items-container');
  container.innerHTML = cart.length ? cart.map(item => `
    <div class="d-flex justify-content-between align-items-center bg-light p-2 rounded mb-2 border">
      <div>
        <div class="fw-semibold small">${esc(item.name)}</div>
        <div class="text-muted" style="font-size:11px;">${money(item.price)} × ${item.qty} = <strong>${money(item.price * item.qty)}</strong></div>
      </div>
      <div class="btn-group btn-group-sm">
        <button onclick="updateQty(this.dataset.barcode, -1)" data-barcode="${esc(item.barcode)}" class="btn btn-outline-secondary fw-bold">-</button>
        <span class="btn btn-light disabled fw-bold text-dark">${item.qty}</span>
        <button onclick="updateQty(this.dataset.barcode, 1)" data-barcode="${esc(item.barcode)}" class="btn btn-outline-secondary fw-bold">+</button>
      </div>
    </div>`).join('')
    : '<div class="text-center py-5 text-muted small">Cart is empty. Scan a barcode to begin.</div>';

  const subtotal = cart.reduce((s, i) => s + i.price * i.qty, 0);
  const discountPct = parseFloat(document.getElementById('discount-input').value) || 0;
  const taxPct = parseFloat(document.getElementById('tax-input').value) || 0;
  const discountAmt = subtotal * discountPct / 100;
  const taxAmt = (subtotal - discountAmt) * taxPct / 100;
  const total = subtotal - discountAmt + taxAmt;

  document.getElementById('summary-subtotal').textContent = money(subtotal);
  document.getElementById('summary-discount').textContent = `-${money(discountAmt)}`;
  document.getElementById('summary-tax').textContent = `+${money(taxAmt)}`;
  document.getElementById('summary-total').textContent = money(total);
}

// ---------- Checkout ----------
async function checkoutAndPreviewReceipt() {
  if (!cart.length) return alert('Please scan at least one item.');
  const subtotal = cart.reduce((s, i) => s + i.price * i.qty, 0);
  const discountPct = parseFloat(document.getElementById('discount-input').value) || 0;
  const taxPct = parseFloat(document.getElementById('tax-input').value) || 0;
  const discountAmt = subtotal * discountPct / 100;
  const taxAmt = (subtotal - discountAmt) * taxPct / 100;

  const bill = {
    invoiceNo: 'INV-' + Math.floor(100000 + Math.random() * 900000),
    clientRef: (crypto.randomUUID ? crypto.randomUUID() :
      'ref-' + Date.now() + '-' + Math.random().toString(36).slice(2)),
    date: new Date().toISOString(),
    operator: currentOperator,
    items: cart.map(i => ({ barcode: i.barcode, name: i.name, price: i.price, qty: i.qty })),
    subtotal, discountAmt, taxAmt,
    total: subtotal - discountAmt + taxAmt
  };

  const res = await api('/bills', { method: 'POST', body: JSON.stringify(bill) });
  if (res.ok) {
    Object.assign(bill, normalizeBill(res.data));
    setConnectionBadge(true, 'Live');
    await loadProducts(); // server decremented stock for the sold items
  } else {
    const queued = JSON.parse(localStorage.getItem('smartpos_queued_bills') || '[]');
    queued.push(bill);
    localStorage.setItem('smartpos_queued_bills', JSON.stringify(queued));
    setConnectionBadge(false, 'Queued');
  }
  transactions.unshift(bill);
  localStorage.setItem('smartpos_transactions_cache', JSON.stringify(transactions));
  currentReceiptData = bill;
  showReceiptModal(bill);
  clearCart();
}

function showReceiptModal(bill) {
  const itemsHtml = bill.items.map(i => `
    <div class="d-flex justify-content-between">
      <span>${esc(i.name)} x${i.qty}</span><span>${money(i.price * i.qty)}</span>
    </div>`).join('');
  document.getElementById('thermal-receipt-preview').innerHTML = `
    <div class="text-center border-bottom pb-2 mb-2">
      <div class="fw-bold">SMARTPOS RETAIL STORE</div>
      <div>${esc(bill.invoiceNo)}</div>
      <div>${esc(new Date(bill.date).toLocaleString())}</div>
    </div>
    <div class="border-bottom pb-2 mb-2">${itemsHtml}</div>
    <div>
      <div class="d-flex justify-content-between"><span>Subtotal:</span><span>${money(bill.subtotal)}</span></div>
      <div class="d-flex justify-content-between"><span>Discount:</span><span>-${money(bill.discountAmt)}</span></div>
      <div class="d-flex justify-content-between"><span>Tax (GST):</span><span>+${money(bill.taxAmt)}</span></div>
      <div class="d-flex justify-content-between fw-bold border-top pt-1 mt-1"><span>TOTAL:</span><span>${money(bill.total)}</span></div>
    </div>
    <div class="text-center border-top pt-2 mt-2">
      <div>Scan Smart • Bill Fast • Print Easy</div><div>Thank you for shopping!</div>
    </div>`;
  document.getElementById('receipt-modal').classList.remove('d-none');
}

function closeReceiptModal() {
  document.getElementById('receipt-modal').classList.add('d-none');
}

// ---------- Printing ----------
const BLE_SERVICE = '000018f0-0000-1000-8000-00805f9b34fb';
const BLE_CHARACTERISTIC = '00002af1-0000-1000-8000-00805f9b34fb';

// In the APK, load the vendored Capacitor BLE plugin only after the native
// bridge has injected @capacitor/core. Browsers never load this file.
async function ensureNativeBle() {
  if (!isNativeApp) return null;
  if (nativeBle) return nativeBle;
  await new Promise((resolve, reject) => {
    if (window.capacitorCommunityBluetoothLe) return resolve();
    const script = document.createElement('script');
    script.src = 'vendor/capacitor-bluetooth-le.js';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Bluetooth plugin could not be loaded'));
    document.head.appendChild(script);
  });
  const ble = window.capacitorCommunityBluetoothLe;
  await ble.BleClient.initialize({ androidNeverForLocation: true });
  nativeBle = ble;
  return ble;
}

function receiptEscpos(receipt) {
  let escpos = '\x1B\x40\x1B\x61\x01SMARTPOS RETAIL STORE\n';
  escpos += `${receipt.invoiceNo}\n--------------------------------\n\x1B\x61\x00`;
  receipt.items.forEach(i => {
    escpos += `${i.name} x${i.qty}  Rs.${(i.price * i.qty).toFixed(2)}\n`;
  });
  escpos += `--------------------------------\nTOTAL: Rs.${receipt.total.toFixed(2)}\n\n\n`;
  return new TextEncoder().encode(escpos);
}

async function connectBluetoothPrinter() {
  if (isNativeApp) {
    try {
      const ble = await ensureNativeBle();
      const device = await ble.BleClient.requestDevice({});
      await ble.BleClient.connect(device.deviceId, id => {
        if (id === nativeDeviceId) nativeDeviceId = null;
      });
      nativeDeviceId = device.deviceId;
      bluetoothCharacteristic = null;
      document.getElementById('bt-status-text').textContent = device.name || 'Printer connected';
    } catch (err) {
      alert('Bluetooth error: ' + err.message);
    }
    return;
  }
  if (!navigator.bluetooth) {
    alert('Web Bluetooth is not available here. Use Chrome/Edge on desktop or the Browser Print option.');
    return;
  }
  try {
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [BLE_SERVICE]
    });
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(BLE_SERVICE);
    bluetoothCharacteristic = await service.getCharacteristic(BLE_CHARACTERISTIC);
    document.getElementById('bt-status-text').textContent = device.name || 'Connected';
  } catch (err) {
    alert('Bluetooth error: ' + err.message);
  }
}

async function printViaWebBluetooth() {
  if (!currentReceiptData) return alert('Generate a bill first.');
  const bytes = receiptEscpos(currentReceiptData);
  try {
    if (isNativeApp && nativeBle && nativeDeviceId) {
      await nativeBle.BleClient.write(
        nativeDeviceId, BLE_SERVICE, BLE_CHARACTERISTIC,
        nativeBle.numbersToDataView(Array.from(bytes))
      );
    } else if (!isNativeApp && bluetoothCharacteristic) {
      await bluetoothCharacteristic.writeValue(bytes);
    } else {
      return alert('Connect a Bluetooth Thermal Printer first, or use Browser Print.');
    }
    alert('Receipt printed via Bluetooth!');
  } catch (err) {
    alert('Print failed: ' + err.message);
  }
}

// ---------- Product catalog / reports ----------
function renderQuickProducts() {
  const q = (document.getElementById('pos-search')?.value || '').toLowerCase();
  const filtered = products.filter(p =>
    (p.name || '').toLowerCase().includes(q) || String(p.barcode).includes(q));
  document.getElementById('quick-product-grid').innerHTML = filtered.map(p => `
    <div class="col-6 col-md-4">
      <div onclick="scanBarcode(this.dataset.barcode)" data-barcode="${esc(p.barcode)}" class="product-tile">
        <span class="badge bg-light text-dark border">${esc(p.barcode)}</span>
        <div class="fw-semibold small mt-2 text-truncate">${esc(p.name)}</div>
        <div class="text-success fw-bold small">${money(p.price)}</div>
        <div class="text-muted" style="font-size:10px;">Stock: ${p.stock ?? 0}</div>
      </div>
    </div>`).join('');
}

async function addNewProduct(e) {
  e.preventDefault();
  const product = {
    barcode: document.getElementById('new-prod-barcode').value.trim(),
    name: document.getElementById('new-prod-name').value.trim(),
    price: parseFloat(document.getElementById('new-prod-price').value),
    stock: parseInt(document.getElementById('new-prod-stock').value, 10) || 0
  };
  const res = await api('/products', { method: 'POST', body: JSON.stringify(product) });
  if (!res.ok) return alert(res.data?.error || res.error || 'Could not save product.');
  products.push(res.data);
  localStorage.setItem('smartpos_products_cache', JSON.stringify(products));
  e.target.reset();
  renderInventoryTable();
  renderQuickProducts();
}

function renderInventoryTable() {
  document.getElementById('inventory-table-body').innerHTML = products.map(p => `
    <tr>
      <td><code>${esc(p.barcode)}</code></td>
      <td>${esc(p.name)}</td>
      <td>${money(p.price)}</td>
      <td>${p.stock ?? 0}</td>
      <td class="text-end"><button onclick="deleteProduct(this.dataset.barcode)" data-barcode="${esc(p.barcode)}" class="btn btn-sm btn-outline-danger">Delete</button></td>
    </tr>`).join('');
}

async function deleteProduct(barcode) {
  if (!confirm('Delete this product?')) return;
  await api('/products/' + encodeURIComponent(barcode), { method: 'DELETE' });
  products = products.filter(p => p.barcode !== barcode);
  localStorage.setItem('smartpos_products_cache', JSON.stringify(products));
  renderInventoryTable();
  renderQuickProducts();
}

function renderReports() {
  const totalBills = transactions.length;
  const totalRev = transactions.reduce((s, t) => s + Number(t.total || 0), 0);
  document.getElementById('report-total-bills').textContent = totalBills;
  document.getElementById('report-total-revenue').textContent = money(totalRev);
  document.getElementById('report-avg-bill').textContent = money(totalBills ? totalRev / totalBills : 0);
  document.getElementById('history-table-body').innerHTML = transactions.map((t, i) => `
    <tr>
      <td class="fw-bold">${esc(t.invoiceNo)}</td>
      <td class="small text-muted">${esc(new Date(t.date).toLocaleString())}</td>
      <td>${t.items.length} item(s)</td>
      <td class="fw-bold text-success">${money(t.total)}</td>
      <td class="text-end"><button onclick='showReceiptModal(transactions[${i}])' class="btn btn-sm btn-outline-primary">View</button></td>
    </tr>`).join('');
}

// ---------- Settings ----------
function openSettings() {
  $('api-url-input').value = getApiBase();
  $('settings-modal').classList.remove('d-none');
}
function closeSettings() { $('settings-modal').classList.add('d-none'); }
async function testApiConnection() {
  const base = $('api-url-input').value.trim().replace(/\/+$/, '');
  localStorage.setItem('smartpos_api_base', base);
  const res = await api('/health');
  $('settings-result').innerHTML = res.ok
    ? `<span class="text-success">Connected: ${res.data?.service || 'OK'}</span>`
    : `<span class="text-danger">Failed: ${res.error || res.status}</span>`;
}
function saveApiUrl() {
  localStorage.setItem('smartpos_api_base', $('api-url-input').value.trim().replace(/\/+$/, ''));
  closeSettings();
  initApp();
}

// ---------- Startup ----------
let initialized = false;
async function initApp() {
  if (initialized) { await loadProducts(); await syncQueuedBills(); await loadTransactions(); return; }
  initialized = true;
  $('tax-input').value = CFG.defaultTaxPercent ?? 5;
  await loadProducts();
  renderCart();
  await syncQueuedBills();
  await loadTransactions();
}

window.addEventListener('online', () => { syncQueuedBills(); loadProducts(); });
window.addEventListener('offline', () => setConnectionBadge(false, 'Offline'));

// In the native APK there is no same-origin backend, so ask for the public URL once.
isNativeApp = !!(window.Capacitor &&
  (typeof window.Capacitor.isNativePlatform === 'function'
    ? window.Capacitor.isNativePlatform()
    : window.Capacitor.isNative));
if (isNativeApp && !localStorage.getItem('smartpos_api_base') && !(CFG.apiBase || '').trim()) {
  setTimeout(openSettings, 600);
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
