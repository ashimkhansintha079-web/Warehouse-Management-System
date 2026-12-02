/* ===== Warehouse Manager - frontend logic (vanilla JS) ===== */
"use strict";

/* ---------------------------------------------------------------- helpers */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

const money = (n) =>
  Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const pad = (n) => String(n).padStart(2, "0");
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => dateStr(new Date());
const monthStartStr = () => { const d = new Date(); d.setDate(1); return dateStr(d); };

async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: { "Content-Type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new Error("Cannot reach the server. Is server.py running?");
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(message, type = "ok") {
  const t = document.createElement("div");
  t.className = `toast ${type}`;
  t.textContent = message;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 4000);
}

/* cols: [{h:"Header", num:true}], rows: [[html, html, ...]], foot: [html, ...] */
function tableHTML(cols, rows, { foot = null, empty = "No records found." } = {}) {
  if (!rows.length) return `<p class="empty">${esc(empty)}</p>`;
  const head = cols.map((c) => `<th class="${c.num ? "num" : ""}">${esc(c.h)}</th>`).join("");
  const body = rows
    .map((r) => `<tr>${r.map((cell, i) => `<td class="${cols[i].num ? "num" : ""}">${cell}</td>`).join("")}</tr>`)
    .join("");
  const footer = foot
    ? `<tfoot><tr>${foot.map((cell, i) => `<td class="${cols[i].num ? "num" : ""}">${cell}</td>`).join("")}</tr></tfoot>`
    : "";
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${footer}</table></div>`;
}

const badge = (text, kind) => `<span class="badge ${kind}">${esc(text)}</span>`;
const statusBadge = (s) => badge(s, s === "Paid" ? "ok" : "danger");
const stockBadge = (r) =>
  r.current <= 0 ? badge("Out of stock", "danger") : r.is_low ? badge("Low", "warn") : badge("OK", "ok");

function filterBar({ withStatus = false, start = "", end = "" } = {}) {
  return `
    <div class="filters">
      <label>From <input type="date" id="fStart" value="${esc(start)}"></label>
      <label>To <input type="date" id="fEnd" value="${esc(end)}"></label>
      ${withStatus ? `<label>Status
        <select id="fStatus"><option value="">All</option><option>Paid</option><option>Unpaid</option></select></label>` : ""}
      <button class="btn primary" id="fApply" type="button">Filter</button>
      <button class="btn" id="fClear" type="button">Clear</button>
    </div>`;
}

function readFilters() {
  const params = new URLSearchParams();
  const start = $("#fStart")?.value, end = $("#fEnd")?.value, status = $("#fStatus")?.value;
  if (start) params.set("start", start);
  if (end) params.set("end", end);
  if (status) params.set("status", status);
  return params.toString();
}

function productOptions(products, { showStock = false } = {}) {
  return products
    .map((p) => {
      const out = showStock && p.current <= 0;
      const label = `${p.sku} — ${p.name}${showStock ? ` (stock: ${p.current})` : ""}${out ? " — out of stock" : ""}`;
      return `<option value="${esc(p.sku)}" ${out ? "disabled" : ""}>${esc(label)}</option>`;
    })
    .join("");
}

async function refreshLowBadge() {
  try {
    const { rows } = await api("/api/low-stock");
    const b = $("#lowBadge");
    b.textContent = rows.length;
    b.hidden = rows.length === 0;
  } catch { /* ignore */ }
}

/* ---------------------------------------------------------------- Dashboard */
async function viewDashboard(el) {
  const d = await api("/api/dashboard");
  const pu = d.paid_unpaid;
  el.innerHTML = `
    <div class="page-head"><h1>Dashboard</h1></div>
    <div class="stats">
      <div class="stat"><div class="label">Total products</div><div class="value">${d.total_products}</div></div>
      <div class="stat"><div class="label">Total current stock</div><div class="value">${d.total_units}</div><div class="sub">units across all products</div></div>
      <div class="stat ok"><div class="label">Total stock value</div><div class="value">${money(d.stock_value)}</div><div class="sub">quantity × unit price</div></div>
      <div class="stat ${d.low_stock_count ? "warn" : ""}"><div class="label">Low stock items</div><div class="value">${d.low_stock_count}</div></div>
      <div class="stat"><div class="label">Today's stock out</div><div class="value">${money(d.today.amount)}</div>
        <div class="sub">${d.today.transactions} transactions · ${d.today.quantity} units</div></div>
      <div class="stat ${pu.unpaid.amount ? "danger" : ""}"><div class="label">Total unpaid</div><div class="value">${money(pu.unpaid.amount)}</div>
        <div class="sub">${pu.unpaid.count} transactions</div></div>
    </div>

    <div class="card">
      <h2>Paid vs Unpaid (all time)</h2>
      ${pu.total_count ? `
        <div class="bar" title="${pu.paid_pct}% paid"><span style="width:${pu.paid_pct}%"></span></div>
        ${tableHTML(
          [{ h: "Status" }, { h: "Transactions", num: true }, { h: "Amount", num: true }],
          [[statusBadge("Paid"), pu.paid.count, money(pu.paid.amount)],
           [statusBadge("Unpaid"), pu.unpaid.count, money(pu.unpaid.amount)]],
          { foot: ["Total", pu.total_count, money(pu.total_amount)] })}`
        : `<p class="empty">No stock-out transactions yet.</p>`}
    </div>

    <div class="card">
      <h2>Low stock items</h2>
      ${tableHTML(
        [{ h: "SKU" }, { h: "Product" }, { h: "Current", num: true }, { h: "Limit", num: true }, { h: "Status" }],
        d.low_stock.map((r) => [esc(r.sku), esc(r.name), r.current, r.low_stock_limit, stockBadge(r)]),
        { empty: "All products have enough stock. ✔" })}
    </div>`;
}

/* ---------------------------------------------------------------- Products */
let editingSku = null;

function openProductDialog(product) {
  const form = $("#productForm");
  form.reset();
  $("#productFormError").hidden = true;
  editingSku = product ? product.sku : null;
  $("#productDialogTitle").textContent = product ? "Edit Product" : "Add Product";
  const f = form.elements;
  f["sku"].readOnly = !!product;
  if (product) {
    f["name"].value = product.name;
    f["sku"].value = product.sku;
    f["unit_price"].value = product.unit_price;
    f["low_stock_limit"].value = product.low_stock_limit;
    f["description"].value = product.description || "";
  }
  $("#productDialog").showModal();
}

async function viewProducts(el) {
  const { products } = await api("/api/products");
  el.innerHTML = `
    <div class="page-head">
      <h1>Products</h1>
      <div class="actions">
        <input id="prodSearch" type="search" placeholder="Search by name or code…" style="width:260px;margin:0">
        <button class="btn primary" id="addProduct">+ Add Product</button>
      </div>
    </div>
    <div class="card" id="prodTable"></div>`;

  const box = $("#prodTable");
  const draw = () => {
    const q = $("#prodSearch").value.trim().toLowerCase();
    const list = products.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q));
    box.innerHTML = tableHTML(
      [{ h: "SKU" }, { h: "Name" }, { h: "Unit Price", num: true }, { h: "In Stock", num: true },
       { h: "Low Limit", num: true }, { h: "Description" }, { h: "" }],
      list.map((p) => [
        `<b>${esc(p.sku)}</b>`, esc(p.name), money(p.unit_price), p.current, p.low_stock_limit,
        esc(p.description || "—"),
        `<div class="row-actions">
           <button class="btn small" data-act="edit" data-sku="${esc(p.sku)}">Edit</button>
           <button class="btn small danger" data-act="delete" data-sku="${esc(p.sku)}">Delete</button>
         </div>`,
      ]),
      { empty: products.length ? "No product matches your search." : "No products yet. Click “+ Add Product”." }
    );
  };
  draw();

  $("#prodSearch").addEventListener("input", draw);
  $("#addProduct").addEventListener("click", () => openProductDialog(null));
  box.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const product = products.find((p) => p.sku === btn.dataset.sku);
    if (!product) return;
    if (btn.dataset.act === "edit") return openProductDialog(product);
    const msg = `Delete “${product.name}” (${product.sku})?\n\nIts old stock in/out records stay in the history.`;
    if (!confirm(msg)) return;
    try {
      await api(`/api/products/${encodeURIComponent(product.sku)}`, { method: "DELETE" });
      toast("Product deleted");
      render();
    } catch (err) { toast(err.message, "err"); }
  });
}

function setupProductDialog() {
  const dialog = $("#productDialog");
  $("#productCancel").addEventListener("click", () => dialog.close());
  $("#productForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const body = {
      name: f["name"].value,
      sku: f["sku"].value,
      unit_price: f["unit_price"].value,
      low_stock_limit: f["low_stock_limit"].value,
      description: f["description"].value,
    };
    if (editingSku && body.low_stock_limit === "") delete body.low_stock_limit;
    try {
      if (editingSku) {
        await api(`/api/products/${encodeURIComponent(editingSku)}`, { method: "PUT", body });
        toast("Product updated");
      } else {
        await api("/api/products", { method: "POST", body });
        toast("Product added");
      }
      dialog.close();
      render();
    } catch (err) {
      const box = $("#productFormError");
      box.textContent = err.message;
      box.hidden = false;
    }
  });
}

/* ---------------------------------------------------------------- Stock In */
async function viewStockIn(el) {
  const { products } = await api("/api/products");
  el.innerHTML = `
    <div class="page-head"><h1>Stock In</h1></div>
    <div class="grid-2">
      <div class="card">
        <h2>Receive stock</h2>
        ${products.length ? `
        <form id="inForm" autocomplete="off">
          <label>Product *
            <select name="sku" required><option value="">Select product…</option>${productOptions(products, { showStock: true })}</select>
          </label>
          <label>Quantity *<input name="quantity" type="number" min="1" step="1" required></label>
          <label>Date<input name="date" type="date" value="${todayStr()}"></label>
          <label>Supplier (optional)<input name="supplier" maxlength="100"></label>
          <label>Notes (optional)<input name="notes" maxlength="300"></label>
          <button class="btn primary full" type="submit">Add Stock</button>
        </form>` : `<p class="empty">Add a product first.</p>`}
      </div>
      <div class="card">
        <h2>Stock In history</h2>
        ${filterBar()}
        <div id="history"></div>
      </div>
    </div>`;

  const loadHistory = async () => {
    try {
      const { records } = await api(`/api/stock-in?${readFilters()}`);
      $("#history").innerHTML = tableHTML(
        [{ h: "ID" }, { h: "Date" }, { h: "Product" }, { h: "Qty", num: true }, { h: "Supplier" }, { h: "Notes" }],
        records.map((r) => [esc(r.id), esc(r.date), `${esc(r.product_name)} <small>(${esc(r.sku)})</small>`,
                            r.quantity, esc(r.supplier || "—"), esc(r.notes || "—")]),
        { foot: ["", "", `${records.length} records`, records.reduce((s, r) => s + r.quantity, 0), "", ""],
          empty: "No stock-in records found." });
    } catch (err) { toast(err.message, "err"); }
  };
  $("#fApply").addEventListener("click", loadHistory);
  $("#fClear").addEventListener("click", () => { $("#fStart").value = ""; $("#fEnd").value = ""; loadHistory(); });
  loadHistory();

  const form = $("#inForm");
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      try {
        const r = await api("/api/stock-in", { method: "POST", body });
        toast(`Added ${r.quantity} × ${r.product_name}. Current stock: ${r.current_stock}`);
        render();
      } catch (err) { toast(err.message, "err"); }
    });
  }
}

/* ---------------------------------------------------------------- Stock Out */
async function viewStockOut(el) {
  const { products } = await api("/api/products");
  el.innerHTML = `
    <div class="page-head"><h1>Stock Out</h1></div>
    <div class="grid-2">
      <div class="card">
        <h2>Send out stock</h2>
        ${products.length ? `
        <form id="outForm" autocomplete="off">
          <label>Product *
            <select name="sku" id="outSku" required><option value="">Select product…</option>${productOptions(products, { showStock: true })}</select>
            <div class="hint" id="outHint"></div>
          </label>
          <label>Quantity *<input name="quantity" id="outQty" type="number" min="1" step="1" required></label>
          <label>Date<input name="date" type="date" value="${todayStr()}"></label>
          <label>Customer / Party name *<input name="customer" required maxlength="100"></label>
          <label>Payment status *
            <select name="status"><option value="Paid">Paid</option><option value="Unpaid">Unpaid</option></select>
          </label>
          <label>Notes (optional)<input name="notes" maxlength="300"></label>
          <button class="btn primary full" type="submit">Record Stock Out</button>
        </form>` : `<p class="empty">Add a product first.</p>`}
      </div>
      <div class="card">
        <h2>Stock Out history</h2>
        ${filterBar({ withStatus: true })}
        <div id="history"></div>
      </div>
    </div>`;

  const loadHistory = async () => {
    try {
      const { records } = await api(`/api/stock-out?${readFilters()}`);
      $("#history").innerHTML = tableHTML(
        [{ h: "ID" }, { h: "Date" }, { h: "Product" }, { h: "Qty", num: true }, { h: "Customer" },
         { h: "Amount", num: true }, { h: "Status" }],
        records.map((r) => [esc(r.id), esc(r.date), `${esc(r.product_name)} <small>(${esc(r.sku)})</small>`,
                            r.quantity, esc(r.customer), money(r.total_amount), statusBadge(r.status)]),
        { foot: ["", "", `${records.length} records`, records.reduce((s, r) => s + r.quantity, 0), "",
                 money(records.reduce((s, r) => s + r.total_amount, 0)), ""],
          empty: "No stock-out records found." });
    } catch (err) { toast(err.message, "err"); }
  };
  $("#fApply").addEventListener("click", loadHistory);
  $("#fClear").addEventListener("click", () => {
    $("#fStart").value = ""; $("#fEnd").value = ""; $("#fStatus").value = ""; loadHistory();
  });
  loadHistory();

  const form = $("#outForm");
  if (!form) return;
  $("#outSku").addEventListener("change", (e) => {
    const p = products.find((x) => x.sku === e.target.value);
    $("#outHint").textContent = p ? `Available: ${p.current} · Unit price: ${money(p.unit_price)}` : "";
    $("#outQty").max = p ? p.current : "";
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    try {
      const r = await api("/api/stock-out", { method: "POST", body });
      toast(`Stock out recorded: ${r.quantity} × ${r.product_name} = ${money(r.total_amount)} (${r.status})`);
      if (r.is_low) toast(`⚠ Low stock: ${r.product_name} now has ${r.current_stock} left`, "warn");
      render();
    } catch (err) { toast(err.message, "err"); }
  });
}

/* ---------------------------------------------------------------- Current stock */
async function viewStock(el) {
  const d = await api("/api/stock");
  el.innerHTML = `
    <div class="page-head"><h1>Current Stock</h1></div>
    <div class="stats">
      <div class="stat"><div class="label">Total current stock</div><div class="value">${d.total_units}</div></div>
      <div class="stat ok"><div class="label">Total stock value</div><div class="value">${money(d.total_value)}</div></div>
    </div>
    <div class="card">
      <h2>Product-wise stock report</h2>
      ${tableHTML(
        [{ h: "SKU" }, { h: "Product" }, { h: "Total In", num: true }, { h: "Total Out", num: true },
         { h: "Current", num: true }, { h: "Unit Price", num: true }, { h: "Value", num: true }, { h: "Status" }],
        d.rows.map((r) => [`<b>${esc(r.sku)}</b>`, esc(r.name), r.total_in, r.total_out, `<b>${r.current}</b>`,
                           money(r.unit_price), money(r.value), stockBadge(r)]),
        { foot: ["", "Total", "", "", d.total_units, "", money(d.total_value), ""],
          empty: "No products yet." })}
    </div>`;
}

/* ---------------------------------------------------------------- Reports */
async function viewReports(el) {
  el.innerHTML = `
    <div class="page-head"><h1>Stock Out Report</h1></div>
    <div class="card">
      <div class="filters">
        <label>From <input type="date" id="rStart" value="${todayStr()}"></label>
        <label>To <input type="date" id="rEnd" value="${todayStr()}"></label>
        <button class="btn primary" id="rShow" type="button">Show report</button>
        <button class="btn" id="rToday" type="button">Today</button>
        <button class="btn" id="rMonth" type="button">This month</button>
        <button class="btn" id="rAll" type="button">All time</button>
      </div>
    </div>
    <div id="reportOut"></div>`;

  const load = async () => {
    const params = new URLSearchParams();
    if ($("#rStart").value) params.set("start", $("#rStart").value);
    if ($("#rEnd").value) params.set("end", $("#rEnd").value);
    try {
      const r = await api(`/api/reports/stock-out?${params}`);
      const pu = r.paid_unpaid;
      $("#reportOut").innerHTML = `
        <div class="stats">
          <div class="stat"><div class="label">Transactions</div><div class="value">${pu.total_count}</div></div>
          <div class="stat"><div class="label">Units sent out</div><div class="value">${r.total_quantity}</div></div>
          <div class="stat ok"><div class="label">Total amount</div><div class="value">${money(r.total_amount)}</div></div>
          <div class="stat ok"><div class="label">Paid</div><div class="value">${money(pu.paid.amount)}</div><div class="sub">${pu.paid.count} transactions</div></div>
          <div class="stat ${pu.unpaid.amount ? "danger" : ""}"><div class="label">Unpaid</div><div class="value">${money(pu.unpaid.amount)}</div><div class="sub">${pu.unpaid.count} transactions</div></div>
        </div>
        <div class="card"><h2>Daily stock out summary</h2>
          ${tableHTML(
            [{ h: "Date" }, { h: "Transactions", num: true }, { h: "Quantity", num: true },
             { h: "Amount", num: true }, { h: "Paid", num: true }, { h: "Unpaid", num: true }],
            r.daily.map((d) => [esc(d.date), d.transactions, d.quantity, money(d.amount), money(d.paid), money(d.unpaid)]),
            { empty: "No stock-out in this period." })}
        </div>
        <div class="card"><h2>Transactions</h2>
          ${tableHTML(
            [{ h: "ID" }, { h: "Date" }, { h: "Product" }, { h: "Qty", num: true }, { h: "Customer" },
             { h: "Amount", num: true }, { h: "Status" }],
            r.records.map((t) => [esc(t.id), esc(t.date), `${esc(t.product_name)} <small>(${esc(t.sku)})</small>`,
                                  t.quantity, esc(t.customer), money(t.total_amount), statusBadge(t.status)]),
            { empty: "No transactions in this period." })}
        </div>`;
    } catch (err) { toast(err.message, "err"); }
  };

  $("#rShow").addEventListener("click", load);
  $("#rToday").addEventListener("click", () => { $("#rStart").value = $("#rEnd").value = todayStr(); load(); });
  $("#rMonth").addEventListener("click", () => { $("#rStart").value = monthStartStr(); $("#rEnd").value = todayStr(); load(); });
  $("#rAll").addEventListener("click", () => { $("#rStart").value = ""; $("#rEnd").value = ""; load(); });
  load();
}

/* ---------------------------------------------------------------- Unpaid */
async function viewUnpaid(el) {
  const d = await api("/api/unpaid");
  el.innerHTML = `
    <div class="page-head"><h1>Unpaid Transactions</h1></div>
    <div class="stats">
      <div class="stat ${d.total_due ? "danger" : "ok"}"><div class="label">Total due</div><div class="value">${money(d.total_due)}</div>
        <div class="sub">${d.records.length} unpaid transactions</div></div>
    </div>
    <div class="card" id="unpaidTable">
      <h2>All unpaid transactions</h2>
      ${tableHTML(
        [{ h: "ID" }, { h: "Date" }, { h: "Customer" }, { h: "Product" }, { h: "Qty", num: true },
         { h: "Amount", num: true }, { h: "" }],
        d.records.map((r) => [esc(r.id), esc(r.date), esc(r.customer), `${esc(r.product_name)} <small>(${esc(r.sku)})</small>`,
                              r.quantity, money(r.total_amount),
                              `<button class="btn small primary" data-pay="${esc(r.id)}">Mark as Paid</button>`]),
        { empty: "🎉 No unpaid transactions." })}
    </div>
    <div class="card">
      <h2>Party-wise due</h2>
      ${tableHTML(
        [{ h: "Customer" }, { h: "Transactions", num: true }, { h: "Due", num: true }],
        d.parties.map((p) => [esc(p.customer), p.count, money(p.due)]),
        { empty: "Nothing due." })}
    </div>`;

  $("#unpaidTable").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-pay]");
    if (!btn) return;
    const date = prompt("Payment date (YYYY-MM-DD):", todayStr());
    if (date === null) return;
    try {
      await api(`/api/stock-out/${encodeURIComponent(btn.dataset.pay)}/pay`, { method: "POST", body: { paid_date: date } });
      toast(`${btn.dataset.pay} marked as Paid`);
      render();
    } catch (err) { toast(err.message, "err"); }
  });
}

/* ---------------------------------------------------------------- Low stock */
async function viewLowStock(el) {
  const { rows } = await api("/api/low-stock");
  el.innerHTML = `
    <div class="page-head"><h1>Low Stock Alert</h1></div>
    <div class="card">
      <p class="hint" style="margin-top:0">A product is listed here when its current stock is at or below its own “Low Stock Limit”.</p>
      ${tableHTML(
        [{ h: "SKU" }, { h: "Product" }, { h: "Current", num: true }, { h: "Limit", num: true }, { h: "Status" }],
        rows.map((r) => [`<b>${esc(r.sku)}</b>`, esc(r.name), r.current, r.low_stock_limit, stockBadge(r)]),
        { empty: "✔ All products have enough stock." })}
    </div>`;
}

/* ---------------------------------------------------------------- Router */
const routes = {
  dashboard: viewDashboard,
  products: viewProducts,
  "stock-in": viewStockIn,
  "stock-out": viewStockOut,
  stock: viewStock,
  reports: viewReports,
  unpaid: viewUnpaid,
  "low-stock": viewLowStock,
};

async function render() {
  const requested = location.hash.replace(/^#\//, "") || "dashboard";
  const name = routes[requested] ? requested : "dashboard";
  $$("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === name));
  const el = $("#view");
  try {
    await routes[name](el);
  } catch (err) {
    el.innerHTML = `<div class="card"><p class="empty">${esc(err.message)}</p></div>`;
  }
  refreshLowBadge();
}

window.addEventListener("hashchange", render);
setupProductDialog();
render();
