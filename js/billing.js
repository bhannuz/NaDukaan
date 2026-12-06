import { auth, db } from "./firebase.js";
import { state } from "./app.js";
import { printBill, billText, fmtQty } from "./print.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, doc, onSnapshot, runTransaction, serverTimestamp, increment } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const root = document.getElementById("tab-bill");
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r2 = n => Math.round(n * 100) / 100;
const rupee = n => "₹" + r2(n).toLocaleString("en-IN");

let customers = [], unsub2 = null, products = [], cart = [], unsub = null, q = "", last = null, saving = false;

let recvEdited = false, builtFor = null;

const dkey = () => "nd_draft_" + state.uid;
function saveDraft() {
  if (!state.uid || !$("b-cname") || ($("b-done") && !$("b-done").hidden)) return;
  try {
    const empty = !cart.length && !$("b-cname").value && !$("b-cphone").value && !$("b-caddr").value;
    if (empty) { localStorage.removeItem(dkey()); return; }
    localStorage.setItem(dkey(), JSON.stringify({
      cart: cart.map(({ editRate, ...x }) => x),
      n: $("b-cname").value, p: $("b-cphone").value, a: $("b-caddr").value,
      recv: $("b-recv").value, re: recvEdited, t: Date.now()
    }));
  } catch (e) {}
}
function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(dkey()) || "null");
    if (d && Date.now() - d.t < 864e5 && Array.isArray(d.cart)) return d;
  } catch (e) {}
  return null;
}
const clearDraft = () => { try { localStorage.removeItem(dkey()); } catch (e) {} };

function build() {
  root.innerHTML = `
  <div id="b-main">
    <button id="b-back" class="btn ghost" style="margin-bottom:6px">← Home</button>
    <div class="card cust">
      <div class="two"><input id="b-cname" autocomplete="off" placeholder="Customer name"><input id="b-cphone" type="tel" inputmode="numeric" maxlength="10" placeholder="Mobile"></div>
      <div id="b-sug" class="sug" hidden></div>
      <input id="b-caddr" placeholder="Address (optional)">
    </div>
    <div class="card srchcard" style="margin-top:10px">
      <input id="b-search" autocomplete="off" placeholder="Search item (type name)">
      <div id="b-tiles" class="tiles"></div>
    </div>
    <div class="card rcpt" style="margin-top:10px">
      <div class="rhead"><b id="b-shop"></b><span id="b-date"></span></div>
      <div class="chead"><span>Items</span><b id="b-count">0</b></div>
      <div id="b-cart"></div>
      <div class="totalrow"><span>Total <small id="b-count2"></small></span><b id="b-total">₹0</b></div>
      <p id="b-err" class="error"></p>
      <div class="recvrow"><label for="b-recv">Received ₹</label><input id="b-recv" type="number" inputmode="decimal" step="any"></div>
      <div class="qk"><button id="b-full" class="btn pillb" type="button">Full amount</button><button id="b-allk" class="btn pillb" type="button">All on khata</button></div>
      <div id="b-bal" class="stat"></div>
    </div>
    <div class="zz"></div>
    <button id="b-save" class="btn primary big">Save bill</button>
    <button id="b-savep" class="btn big">Save and print</button>
  </div>
  <div id="b-done" class="card" hidden>
    <h2 class="ok">Bill saved</h2>
    <p id="b-doneinfo" class="muted"></p>
    <button id="b-print" class="btn primary big">Print bill</button>
    <button id="b-wa" class="btn big">Send on WhatsApp</button>
    <button id="b-new" class="btn ghost big">New bill</button>
    <button id="b-home" class="btn ghost big">Back to home</button>
  </div>`;

  $("b-search").oninput = e => { q = e.target.value.toLowerCase(); renderTiles(); };
  $("b-tiles").onclick = e => {
    const t = e.target.closest("[data-id]");
    if (!t) return;
    const p = products.find(x => x.id === t.dataset.id);
    const line = cart.find(l => l.id === p.id);
    if (line) line.qty = r2(line.qty + 1);
    else cart.push({ id: p.id, name: p.name, unit: p.unit, price: p.price, qty: 1, du: p.unit });
    renderCart();
    $("b-search").value = ""; q = ""; renderTiles(); $("b-search").focus();
  };
  $("b-cart").oninput = e => {
    const row = e.target.closest("[data-i]");
    if (!row) return;
    const l = cart[+row.dataset.i];
    const v = parseFloat(e.target.value) || 0;
    if (e.target.classList.contains("q")) l.qty = fromDisp(l, v);
    if (e.target.classList.contains("p")) l.price = v;
    row.querySelector(".amt").textContent = rupee(l.qty * l.price);
    updateTotal();
  };
  $("b-cart").onchange = e => {
    if (!e.target.classList.contains("du")) return;
    const row = e.target.closest("[data-i]");
    const l = cart[+row.dataset.i];
    const v = parseFloat(row.querySelector(".q").value) || 0;
    l.du = e.target.value;
    l.qty = fromDisp(l, v);
    row.querySelector(".amt").textContent = rupee(l.qty * l.price);
    updateTotal();
  };
  $("b-cart").addEventListener("focusout", e => {
    if (!e.target.classList.contains("p")) return;
    const l = cart[+e.target.closest("[data-i]").dataset.i];
    setTimeout(() => { if (l) { l.editRate = false; renderCart(); } }, 120);
  });
  $("b-cart").onclick = e => {
    const row = e.target.closest("[data-i]");
    if (!row) return;
    const i = +row.dataset.i, l = cart[i];
    if (e.target.classList.contains("x")) { cart.splice(i, 1); renderCart(); }
    else if (e.target.classList.contains("rate")) {
      l.editRate = true; renderCart();
      const inp = $("b-cart").querySelector(`[data-i="${i}"] .p`);
      if (inp) { inp.focus(); inp.select(); }
    }
  };
  $("b-cphone").oninput = e => {
    const v = e.target.value.trim();
    const c = /^\d{10}$/.test(v) && customers.find(x => x.id === v);
    if (c) { if (!$("b-cname").value) $("b-cname").value = c.name; if (!$("b-caddr").value) $("b-caddr").value = c.address || ""; }
  };
  $("b-cname").oninput = suggest;
  $("b-cname").onfocus = suggest;
  $("b-sug").onclick = e => {
    const r = e.target.closest("[data-id]");
    const c = r && customers.find(x => x.id === r.dataset.id);
    if (!c) return;
    $("b-cname").value = c.name;
    $("b-cphone").value = c.phone;
    $("b-caddr").value = c.address || "";
    $("b-sug").hidden = true;
  };
  $("b-recv").oninput = () => { recvEdited = true; updateBal(); };
  $("b-save").onclick = () => save();
  $("b-allk").onclick = () => { $("b-recv").value = 0; recvEdited = true; updateBal(); };
  $("b-full").onclick = () => { recvEdited = false; updateTotal(); };
  $("b-savep").onclick = async () => { await save(); if (last && !$("b-done").hidden) printBill(last, state.shop); };
  $("b-print").onclick = () => printBill(last, state.shop);
  $("b-wa").onclick = whatsapp;
  $("b-new").onclick = newBill;
  $("b-back").onclick = () => document.dispatchEvent(new CustomEvent("goto", { detail: "home" }));
  $("b-home").onclick = () => { newBill(); document.dispatchEvent(new CustomEvent("goto", { detail: "home" })); };
  $("b-main").addEventListener("input", saveDraft);
  $("b-main").addEventListener("change", saveDraft);
  setHead();
  renderTiles();
  renderCart();
}

function setHead() {
  $("b-shop").textContent = (state.shop && state.shop.name) || "NaDukaan";
  $("b-date").textContent = new Date().toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function suggest() {
  const box = $("b-sug");
  const v = $("b-cname").value.trim().toLowerCase();
  if (!v) { box.hidden = true; return; }
  const m = customers
    .filter(c => v.length === 1 ? c.name.toLowerCase().startsWith(v) : (c.name.toLowerCase().includes(v) || c.phone.includes(v)))
    .sort((a, b) => {
      const x = a.name.toLowerCase().startsWith(v), y = b.name.toLowerCase().startsWith(v);
      return x === y ? a.name.localeCompare(b.name) : x ? -1 : 1;
    }).slice(0, 8);
  if (!m.length) { box.hidden = true; return; }
  box.innerHTML = m.map(c => `<div class="sg" data-id="${esc(c.id)}"><b>${esc(c.name)}</b><span>${esc(c.phone)}${c.address ? " · " + esc(c.address) : ""}</span></div>`).join("");
  box.hidden = false;
}

function renderTiles() {
  const box = $("b-tiles");
  if (!q) { box.innerHTML = ""; box.hidden = true; return; }
  box.hidden = false;
  const list = products.filter(p => p.name.toLowerCase().includes(q))
    .sort((a, b) => {
      const x = a.name.toLowerCase().startsWith(q), y = b.name.toLowerCase().startsWith(q);
      return x === y ? a.name.localeCompare(b.name) : x ? -1 : 1;
    }).slice(0, 8);
  box.innerHTML = list.length ? list.map(p => `
    <div class="irow" data-id="${esc(p.id)}"><b>${esc(p.name)}</b><span>₹${p.price}/${esc(p.unit)} · <i class="${p.stock <= 5 ? "lowtxt" : ""}">${esc(fmtQty(p.stock, p.unit))}</i></span></div>`).join("")
    : `<p class="muted" style="margin:8px 0 0">No item found.</p>`;
}

const isW = u => u === "kg" || u === "L";
const small = u => u === "kg" ? "g" : "ml";
const toDisp = l => (isW(l.unit) && l.du === small(l.unit)) ? Math.round(l.qty * 1000 * 1000) / 1000 : l.qty;
const fromDisp = (l, v) => Math.round(((isW(l.unit) && l.du === small(l.unit)) ? v / 1000 : v) * 10000) / 10000;

function renderCart() {
  $("b-cart").innerHTML = cart.length ? cart.map((l, i) => {
    const w = isW(l.unit);
    const sm = small(l.unit);
    const unit = w
      ? `<select class="du"><option value="${l.unit}"${l.du !== sm ? " selected" : ""}>${l.unit}</option><option value="${sm}"${l.du === sm ? " selected" : ""}>${sm}</option></select>`
      : `<span class="unit">${esc(l.unit)}</span>`;
    const rate = l.editRate
      ? `<span class="lab">₹</span><input class="p" type="number" inputmode="decimal" step="any" value="${l.price}"><span class="lab">/${esc(l.unit)}</span>`
      : `<button class="rate" type="button">₹${l.price}/${esc(l.unit)} ✎</button>`;
    return `
    <div class="line c" data-i="${i}">
      <div class="nm"><b>${esc(l.name)}</b>${rate}</div>
      <div class="ctl"><input class="q" type="number" inputmode="decimal" step="any" value="${toDisp(l)}">${unit}</div>
      <div class="ra"><b class="amt">${rupee(l.qty * l.price)}</b><button class="x btn ghost" aria-label="Remove">✕</button></div>
    </div>`;
  }).join("") : `<p class="muted" style="margin:0">Search an item above and tap it to add.</p>`;
  updateTotal();
  saveDraft();
}

const total = () => r2(cart.reduce((s, l) => s + l.qty * l.price, 0));
function updateTotal() {
  const t = total();
  $("b-total").textContent = rupee(t);
  $("b-count").textContent = cart.length;
  $("b-count2").textContent = cart.length ? "· " + cart.length + (cart.length === 1 ? " item" : " items") : "";
  if (!recvEdited) $("b-recv").value = t;
  updateBal();
}
function updateBal() {
  const t = total(), r = parseFloat($("b-recv").value) || 0, b = r2(t - r);
  const bal = $("b-bal");
  if (r > t) { bal.className = "stat bad"; bal.textContent = "Received is more than the total"; }
  else if (b > 0) { bal.className = "stat kh"; bal.innerHTML = `${rupee(b)} will be added to khata`; }
  else { bal.className = "stat ok"; bal.textContent = "Fully paid"; }
}

async function save() {
  if (saving) return;
  const err = $("b-err");
  err.textContent = "";
  const lines = cart.filter(l => l.qty > 0).map(l => { const { du, custom, editRate, ...x } = l; return { ...x, amount: r2(l.qty * l.price) }; });
  if (!lines.length) return err.textContent = "Add at least one item.";
  const customer = { name: $("b-cname").value.trim(), phone: $("b-cphone").value.trim(), address: $("b-caddr").value.trim() };
  const t = r2(lines.reduce((s, l) => s + l.amount, 0));
  const paid = recvEdited ? (parseFloat($("b-recv").value) || 0) : t;
  if (paid < 0 || paid > t) return err.textContent = "Received amount can't be more than the total.";
  const bal = r2(t - paid);
  const mode = bal > 0 ? "khata" : "cash";
  if (mode === "khata" && (!customer.name || !/^\d{10}$/.test(customer.phone)))
    return err.textContent = "Balance goes on khata, so enter customer name and 10-digit mobile.";
  if (customer.phone && !/^\d{10}$/.test(customer.phone)) return err.textContent = "Mobile must be 10 digits.";

  const uid = state.uid;
  const counterRef = doc(db, "shops", uid, "meta", "counter");
  const billRef = doc(collection(db, "shops", uid, "bills"));
  const custRef = mode === "khata" ? doc(db, "shops", uid, "customers", customer.phone) : null;
  const date = new Date().toISOString();
  saving = true;
  $("b-save").textContent = "Saving…";
  try {
    const no = await runTransaction(db, async tx => {
      const c = await tx.get(counterRef);
      const prods = await Promise.all(lines.map(l => tx.get(doc(db, "shops", uid, "products", l.id))));
      const cust = custRef ? await tx.get(custRef) : null;
      const n = (c.exists() ? c.data().bill : 0) + 1;
      tx.set(counterRef, { bill: n });
      tx.update(doc(db, "shops", uid), { billCount: increment(1), lastBillAt: date });
      prods.forEach((p, i) => { if (p.exists()) tx.update(p.ref, { stock: Math.round((p.data().stock - lines[i].qty) * 1000) / 1000 }); });
      if (custRef) tx.set(custRef, { ...customer, balance: r2((cust.exists() ? cust.data().balance || 0 : 0) + bal), updatedAt: serverTimestamp() }, { merge: true });
      tx.set(billRef, { no: n, date, customer, lines, total: t, paid, balance: bal, mode, createdAt: serverTimestamp() });
      return n;
    });
    last = { no, date, customer, lines, total: t, paid, balance: bal, mode };
    clearDraft();
    $("b-doneinfo").textContent = `Bill ${no} · ${lines.length} ${lines.length === 1 ? "item" : "items"} · ${rupee(t)}` + (bal > 0 ? ` · balance ${rupee(bal)} on khata` : " · paid");
    $("b-main").hidden = true;
    $("b-done").hidden = false;
  } catch (e) {
    err.textContent = "Couldn't save. Check internet and try again.";
  }
  saving = false;
  $("b-save").textContent = "Save bill";
}

function whatsapp() {
  const b = last;
  const ph = /^\d{10}$/.test(b.customer.phone) ? "91" + b.customer.phone : "";
  window.open(`https://wa.me/${ph}?text=${encodeURIComponent(billText(b, state.shop))}`, "_blank");
}

function newBill() {
  cart = []; last = null; recvEdited = false;
  ["b-cname", "b-cphone", "b-caddr", "b-search"].forEach(id => $(id).value = "");
  q = "";
  $("b-err").textContent = "";
  $("b-done").hidden = true;
  $("b-main").hidden = false;
  setHead();
  renderTiles(); renderCart();
}

function start() {
  if (!state.uid) return;
  if (builtFor === state.uid && $("b-main")) return;
  if (unsub) unsub();
  if (unsub2) unsub2();
  const d = loadDraft();
  cart = d ? d.cart : []; last = null; recvEdited = false;
  build();
  builtFor = state.uid;
  if (d) {
    $("b-cname").value = d.n || ""; $("b-cphone").value = d.p || ""; $("b-caddr").value = d.a || "";
    recvEdited = !!d.re;
    renderCart();
    if (recvEdited) { $("b-recv").value = d.recv; updateBal(); }
  }
  unsub = onSnapshot(collection(db, "shops", state.uid, "products"), snap => {
    products = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if ($("b-tiles")) renderTiles();
  });
  unsub2 = onSnapshot(collection(db, "shops", state.uid, "customers"), snap => {
    customers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  });
}

document.addEventListener("tabchange", e => { if (e.detail === "bill" && last) newBill(); });
document.addEventListener("click", e => { const b = $("b-sug"); if (b && !e.target.closest(".cust")) b.hidden = true; });
document.addEventListener("signedin", start);
if (state.uid) start();
onAuthStateChanged(auth, u => { if (!u && unsub) { unsub(); if (unsub2) unsub2(); unsub = unsub2 = null; products = []; customers = []; cart = []; builtFor = null; } });
