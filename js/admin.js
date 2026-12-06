import { app, auth, db, creatorAuth, creatorDb } from "./firebase.js";
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, updatePassword, deleteUser, signOut, onAuthStateChanged, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, doc, getDoc, setDoc, onSnapshot, updateDoc, deleteDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";
import { saveFile } from "./importer.js";

const $ = id => document.getElementById(id);
const root = $("admin");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const DAY = 864e5;
document.body.classList.add("adm-page");
const COLORS = ["#2f6fed", "#1d4ed8", "#4f46e5", "#0284c7", "#0f766e", "#6366f1"];
const colorOf = n => COLORS[[...String(n || "?")].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const initial = n => esc(String(n || "?").trim().charAt(0).toUpperCase());

let shops = [], filter = "all", q = "", sel = null, unsub = null;

const created = s => s.createdAt && s.createdAt.toDate ? s.createdAt.toDate() : null;
const fmtD = d => d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "-";
const lastBill = s => s.lastBillAt ? new Date(s.lastBillAt) : null;
const fmtT = d => d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + ", " + d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "-";

function status(s) {
  if (s.blocked) return ["Blocked", "danger"];
  if (!s.billCount) return ["No bills yet", "neutral"];
  const l = lastBill(s);
  if (l && Date.now() - l.getTime() > 7 * DAY) return ["Idle 7d+", "warning"];
  return ["Active", "success"];
}

/* ---------- login ---------- */
function messageView(text) {
  root.innerHTML = `
  <div class="alogin">
    <div class="acard">
      <img src="icons/icon-192.png" alt="NaDukaan">
      <div class="appname">NaDukaan</div>
      <p class="error" style="text-align:center">${esc(text)}</p>
      <button id="a-back" class="btn primary big">Back to login</button>
    </div>
  </div>`;
  $("a-back").onclick = () => { location.href = "./"; };
}

/* ---------- dashboard ---------- */
function dashView(user) {
  root.innerHTML = `
  <div class="adm-nav">
    <div class="adm-brand"><img src="icons/icon-192.png" alt=""><span>NaDukaan</span><small>ADMIN</small></div>
    <div class="adm-user"><span class="em">${esc(user.email)}</span><span class="av-sm">${initial(user.email)}</span><button id="a-out">Sign out</button></div>
  </div>
  <div class="adm-main">
    <div class="ptitle"><div><h1 class="page-title">Shops</h1>
    <p class="page-sub">Every shop on NaDukaan. Tap a shop to manage it.</p></div>
    <button id="a-add" class="btn primary">+ Add shop</button></div>
    <div class="cards" id="a-stat"></div>
    <div class="tbar">
      <div class="search"><span>🔍</span><input id="a-q" placeholder="Search shop, mobile, email or code"></div>
      <div class="seg" id="a-seg">
        <button class="pill-f" data-f="all">All</button>
        <button class="pill-f" data-f="active">Active</button>
        <button class="pill-f" data-f="idle">Idle</button>
        <button class="pill-f" data-f="blocked">Blocked</button>
      </div>
      <button id="a-dl" class="dl">⬇ Download</button>
    </div>
    <div class="grid-md">
      <div class="tcard"><div class="twrap" id="a-table"></div></div>
      <div id="a-detail"></div>
    </div>
  </div>`;
  $("a-out").onclick = async () => {
    try { localStorage.removeItem("ms_admin_email"); } catch (e) {}
    try { await signOut(auth); } catch (e) {}
    location.replace("./");
  };
  $("a-q").oninput = e => { q = e.target.value.toLowerCase(); renderTable(); };
  document.querySelectorAll(".pill-f").forEach(b => b.onclick = () => { filter = b.dataset.f; renderTable(); });
  $("a-dl").onclick = download;
  $("a-add").onclick = renderAddForm;
  $("a-table").onclick = e => {
    const r = e.target.closest("[data-id]");
    if (r) { sel = r.dataset.id; renderTable(); renderDetail(); if (window.innerWidth <= 1000) $("a-detail").scrollIntoView({ behavior: "smooth", block: "start" }); }
  };
  renderAll();
}

const matchF = (s, f) => f === "all" ? true : f === "blocked" ? !!s.blocked : f === "active" ? status(s)[0] === "Active" : (!s.blocked && status(s)[0] !== "Active");

function list() {
  return shops
    .filter(s => matchF(s, filter))
    .filter(s => (String(s.name) + s.phone + s.email + (s.code || "")).toLowerCase().includes(q))
    .sort((a, b) => (created(b) || 0) - (created(a) || 0));
}

function renderStats() {
  if (!$("a-stat")) return;
  const today = new Date().toDateString();
  const wk = shops.filter(s => created(s) && Date.now() - created(s).getTime() < 7 * DAY).length;
  const act = shops.filter(s => lastBill(s) && lastBill(s).toDateString() === today).length;
  const bills = shops.reduce((n, s) => n + (s.billCount || 0), 0);
  const card = (ic, bg, n, l) => `<div class="scard"><div class="sicon" style="background:${bg}">${ic}</div><div><b>${n}</b><span>${l}</span></div></div>`;
  $("a-stat").innerHTML = card("🏪", "#e8efff", shops.length, "Total shops") + card("✨", "#e3f6e8", wk, "New this week") + card("⚡", "#fff1dc", act, "Active today") + card("🧾", "#f1e8ff", bills, "Total bills");
}

function renderTable() {
  if (!$("a-table")) return;
  document.querySelectorAll(".pill-f").forEach(b => {
    const n = shops.filter(s => matchF(s, b.dataset.f)).length;
    b.classList.toggle("on", b.dataset.f === filter);
    b.innerHTML = b.textContent.replace(/\d+$/, "").trim() + `<span class="cnt">${n}</span>`;
  });
  const rows = list().map(s => {
    const [t, c] = status(s);
    return `<tr data-id="${esc(s.id)}" class="${s.id === sel ? "sel" : ""}">
      <td><div class="shopc"><div class="av" style="background:${colorOf(s.name)}">${initial(s.name)}</div><div><b>${esc(s.name)}</b><span>${esc(s.address || "")}</span></div></div></td>
      <td class="hide-sm">${esc(s.phone)}</td><td><b>${s.code ? esc(s.code) : "-"}</b></td><td class="r">${s.billCount || 0}</td><td class="hide-sm">${fmtT(lastBill(s))}</td>
      <td><span class="bd ${c}">${t}</span></td></tr>`;
  });
  $("a-table").innerHTML = rows.length
    ? `<table class="at"><thead><tr><th>Shop</th><th class="hide-sm">Mobile</th><th>Code</th><th class="r">Bills</th><th class="hide-sm">Last bill</th><th>Status</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : `<div class="empty-t"><div>🔎</div>No shops found.</div>`;
}

function renderAll() { renderStats(); renderTable(); renderDetail(); }

function renderDetail() {
  const box = $("a-detail");
  const s = shops.find(x => x.id === sel);
  const sameLogin = !!(s && auth.currentUser && String(s.email).toLowerCase() === String(auth.currentUser.email).toLowerCase());
  if (!s) { box.innerHTML = `<div class="dcard empty"><div>👈</div>Select a shop to see its details</div>`; return; }
  box.innerHTML = `
  <div class="dcard">
    <div class="dhead"><div class="av" style="background:${colorOf(s.name)}">${initial(s.name)}</div><div><h3>${esc(s.name)}</h3><span id="d-status"></span></div></div>
    ${sameLogin ? `<p class="note err" style="margin:12px 18px 0">This shop uses the same login as your admin account. Resetting its code also changes your admin password. Create shops with a different email.</p>` : ""}
    <div class="dsec">
      <h4>Shop details</h4>
      <div class="f2">
        <div class="full"><span class="lab">Shop name</span><input id="d-name" value="${esc(s.name)}"></div>
        <div><span class="lab">Mobile</span><input id="d-phone" inputmode="numeric" maxlength="10" value="${esc(s.phone)}"></div>
        <div><span class="lab">GSTIN</span><input id="d-gstin" maxlength="15" value="${esc(s.gstin)}"></div>
        <div class="full"><span class="lab">Address</span><input id="d-addr" value="${esc(s.address)}"></div>
      </div>
    </div>
    <div class="dsec">
      <h4>Account</h4>
      <div class="kv">
        <div class="full"><span>Login code</span><b>${s.code ? esc(s.code) : "Not stored - use Reset code to create one"}</b></div>
        <div class="full"><span>Login</span>${s.noEmail ? "Code only (no email)" : esc(s.email)}</div>
        <div><span>Created</span>${fmtD(created(s))}</div>
        <div><span>Total bills</span><b id="d-bills"></b></div>
        <div class="full"><span>Last bill</span><div id="d-last"></div></div>
      </div>
    </div>
    <div class="acts" style="padding-bottom:12px">
      <button id="d-save" class="btn primary full">Save changes</button>
    </div>
    <p id="d-msg" class="note"></p>
    <div class="acts" style="padding-top:0">
      <button id="d-code" class="btn${s.noEmail ? " full" : ""}">Reset code</button>
      ${s.noEmail ? "" : `<button id="d-link" class="btn">Send reset link</button>`}
      <button id="d-block" class="btn full"></button>
    </div>
    <div id="d-codebox" hidden></div>
  </div>`;
  refreshMeta();
  const msg = (t, ok) => { $("d-msg").className = "note " + (ok ? "ok" : "err"); $("d-msg").textContent = t; };

  $("d-save").onclick = async () => {
    const d = { name: $("d-name").value.trim(), phone: $("d-phone").value.trim(), address: $("d-addr").value.trim(), gstin: $("d-gstin").value.trim().toUpperCase() };
    if (!d.name) return msg("Enter shop name.");
    if (!/^\d{10}$/.test(d.phone)) return msg("Enter 10-digit mobile.");
    if (d.gstin && d.gstin.length !== 15) return msg("GSTIN must be 15 characters.");
    try { await updateDoc(doc(db, "shops", s.id), d); msg("Saved.", true); } catch (e) { msg("Couldn't save: " + (e.code || e.message)); }
  };
  if ($("d-link")) $("d-link").onclick = async () => {
    if (!confirm("Send a code reset link to " + s.email + "?")) return;
    try { await sendPasswordResetEmail(auth, s.email); msg("Reset link sent to " + s.email, true); } catch (e) { msg("Couldn't send: " + (e.code || e.message)); }
  };
  $("d-code").onclick = async () => {
    const v = prompt("New 6-digit code for " + s.name + ".\nLeave empty for a random code. The old code will stop working.");
    if (v === null) return;
    let code = v.trim();
    if (!code) code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
    if (!/^\d{6}$/.test(code)) return msg("The code must be exactly 6 digits.");
    msg("Setting new code…", true);
    try {
      await relink(s, code);
      msg("New code created.", true);
      const wa = /^\d{10}$/.test(s.phone) ? `<a class="lnk" target="_blank" rel="noopener" href="https://wa.me/91${s.phone}?text=${encodeURIComponent("Your NaDukaan login code is " + code)}">Send on WhatsApp</a>` : "";
      $("d-codebox").hidden = false;
      $("d-codebox").innerHTML = `<div class="codebox">${esc(code)}</div><p class="muted" style="margin:0 18px 16px;text-align:center">Tell the shop owner this code. ${wa}</p>`;
    } catch (e) {
      msg("Couldn't reset: " + (e.message || e.code));
    }
  };
  $("d-block").onclick = async () => {
    const cur = shops.find(x => x.id === s.id);
    if (!confirm((cur.blocked ? "Unblock " : "Block ") + cur.name + "?")) return;
    try { await updateDoc(doc(db, "shops", s.id), { blocked: !cur.blocked }); msg(cur.blocked ? "Unblocked." : "Blocked.", true); } catch (e) { msg("Couldn't update: " + (e.code || e.message)); }
  };
}

function refreshMeta() {
  const s = shops.find(x => x.id === sel);
  if (!s || !$("d-status")) return;
  const [t, c] = status(s);
  $("d-status").innerHTML = `<span class="bd ${c}">${t}</span>`;
  $("d-last").textContent = fmtT(lastBill(s));
  $("d-bills").textContent = s.billCount || 0;
  $("d-block").textContent = s.blocked ? "Unblock shop" : "Block shop";
  $("d-block").className = "btn full" + (s.blocked ? "" : " dng");
}

/* ---------- add a shop (admin chooses the code) ---------- */
const sha = async t => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, "0")).join("");
const pseudoEmail = () => "nm" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + "@nadukaan.app";

async function createShop(d, code) {
  const h = await sha(code);
  if ((await getDoc(doc(db, "codeIndex", h))).exists()) throw Object.assign(new Error("code-taken"), { code: "code-taken" });
  const email = d.email || pseudoEmail();
  const cred = await createUserWithEmailAndPassword(creatorAuth, email, code);
  try {
    await setDoc(doc(creatorDb, "shops", cred.user.uid), { name: d.name, address: d.address, phone: d.phone, gstin: d.gstin, email, code, noEmail: !d.email, createdBy: "admin", createdAt: serverTimestamp() });
    await setDoc(doc(creatorDb, "codeIndex", h), { email, uid: cred.user.uid });
  } catch (e) {
    await deleteUser(cred.user).catch(() => {});
    throw e;
  }
  await signOut(creatorAuth).catch(() => {});
}

/* new login for an existing shop: no old password needed, shop data stays under the same shop id */
async function relink(s, code) {
  /* pre-checks, before anything is created */
  try { await getDoc(doc(db, "links", "_probe")); }
  catch (e) { throw new Error("Firestore RULES NOT UPDATED. In Firebase Console > Firestore Database > Rules (project msstores-d0c1a) paste the new rules and click Publish."); }
  try {
    const ad = await getDoc(doc(db, "admins", auth.currentUser.uid));
    if (!ad.exists()) throw 0;
  } catch (e) { throw new Error("This login (" + auth.currentUser.email + ") is not an admin: no document admins/" + auth.currentUser.uid + " in Firestore."); }
  const h = await sha(code);
  const ix = await getDoc(doc(db, "codeIndex", h));
  if (ix.exists()) {
    let oid = ix.data().uid;
    try { const l = await getDoc(doc(db, "links", oid)); if (l.exists()) oid = l.data().shopId; } catch (e) {}
    const o = shops.find(x => x.id === oid);
    if (oid !== s.id && o && (!o.code || o.code === code)) throw Object.assign(new Error("This code is already used by " + o.name + ". Choose another."), { code: "code-taken" });
  }
  const email = pseudoEmail();
  const cred = await createUserWithEmailAndPassword(creatorAuth, email, code);
  try {
    let step = "links";
    try {
      await setDoc(doc(db, "links", cred.user.uid), { shopId: s.id, createdAt: serverTimestamp() });
      step = "codeIndex";
      await setDoc(doc(db, "codeIndex", h), { email, uid: cred.user.uid });
      step = "shops";
      await updateDoc(doc(db, "shops", s.id), { code });
    } catch (e) {
      e.message = "Permission denied at '" + step + "'. Publish the latest firestore.rules in Firebase Console (Firestore > Rules) and make sure you are logged in as admin. (" + (e.code || e.message) + ")";
      throw e;
    }
  } catch (e) {
    await deleteUser(cred.user).catch(() => {});
    throw e;
  } finally { await signOut(creatorAuth).catch(() => {}); }
  if (s.code && s.code !== code) { try { await deleteDoc(doc(db, "codeIndex", await sha(s.code))); } catch (e) {} }
}

function renderAddForm() {
  sel = null; renderTable();
  const box = $("a-detail");
  box.innerHTML = `
  <div class="dcard">
    <div class="dhead"><div class="av" style="background:#2f6fed">+</div><div><h3>Add a shop</h3><span class="muted" style="font-size:13px">You choose the login code</span></div></div>
    <div class="dsec"><h4>Shop details</h4>
      <div class="f2">
        <div class="full"><span class="lab">Shop name *</span><input id="n-name"></div>
        <div><span class="lab">Mobile *</span><input id="n-phone" inputmode="numeric" maxlength="10"></div>
        <div><span class="lab">GSTIN</span><input id="n-gstin" maxlength="15"></div>
        <div class="full"><span class="lab">Address</span><input id="n-addr"></div>
      </div>
    </div>
    <div class="dsec"><h4>Login</h4>
      <div class="f2">
        <div class="full"><span class="lab">Email (optional)</span><input id="n-email" type="email" placeholder="Leave empty if the shop has no email"></div>
        <div class="full"><span class="lab">6-digit code *</span>
          <div class="row" style="margin:3px 0 0"><input id="n-code" inputmode="numeric" maxlength="6" placeholder="6 digits" style="flex:1;margin:0"><button id="n-gen" class="btn">Generate</button></div></div>
      </div>
      <p class="muted" style="font-size:12px;margin:8px 0 0">With no email, the shop logs in with the code only. If they forget it, use Reset code.</p>
    </div>
    <p id="n-msg" class="note"></p>
    <div class="acts" id="n-acts"><button id="n-create" class="btn primary full">Create shop</button><button id="n-cancel" class="btn full">Cancel</button></div>
    <div id="n-done" hidden></div>
  </div>`;
  const msg = (t, ok) => { $("n-msg").className = "note " + (ok ? "ok" : "err"); $("n-msg").textContent = t; };
  $("n-gen").onclick = () => { $("n-code").value = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000); };
  $("n-cancel").onclick = () => { $("a-detail").innerHTML = ""; renderDetail(); };
  $("n-create").onclick = async () => {
    const d = { name: $("n-name").value.trim(), phone: $("n-phone").value.trim(), address: $("n-addr").value.trim(), gstin: $("n-gstin").value.trim().toUpperCase(), email: $("n-email").value.trim() };
    const code = $("n-code").value.trim();
    if (!d.name) return msg("Enter shop name.");
    if (!/^\d{10}$/.test(d.phone)) return msg("Enter 10-digit mobile.");
    if (d.gstin && d.gstin.length !== 15) return msg("GSTIN must be 15 characters.");
    if (d.email && !/^\S+@\S+\.\S+$/.test(d.email)) return msg("Enter a valid email or leave it empty.");
    if (!/^\d{6}$/.test(code)) return msg("The code must be exactly 6 digits.");
    $("n-create").disabled = true; msg("Creating…", true);
    try {
      await createShop(d, code);
      msg("Shop created.", true);
      $("n-acts").hidden = true;
      const wa = `<a class="lnk" target="_blank" rel="noopener" href="https://wa.me/91${d.phone}?text=${encodeURIComponent("Your NaDukaan login code is " + code)}">Send on WhatsApp</a>`;
      $("n-done").hidden = false;
      $("n-done").innerHTML = `<div class="codebox">${esc(code)}</div><p class="muted" style="margin:0 18px 12px;text-align:center">Give this code to ${esc(d.name)}. It cannot be shown again. ${wa}</p><div class="acts" style="padding-top:0"><button id="n-again" class="btn full">Add another shop</button></div>`;
      $("n-again").onclick = renderAddForm;
    } catch (e) {
      $("n-create").disabled = false;
      const m = { "code-taken": "This code is already used by another shop. Choose a different one.", "auth/email-already-in-use": "This email already has a login. Use a different email or leave it empty.", "permission-denied": "Firestore rules not published. Publish the latest firestore.rules." };
      msg(m[e.code] || "Couldn't create: " + (e.code || e.message));
    }
  };
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

function download() {
  const rows = [["Shop", "Mobile", "Code", "Email", "Address", "GSTIN", "Created", "Bills", "Last bill", "Status"],
    ...list().map(s => [s.name, s.phone, s.code || "", s.noEmail ? "(code only)" : s.email, s.address, s.gstin, fmtD(created(s)), s.billCount || 0, fmtT(lastBill(s)), status(s)[0]])];
  saveFile("nadukaan-shops.csv", rows.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n"));
}

/* ---------- auth ---------- */
root.innerHTML = '<p class="muted" style="text-align:center;margin-top:60px">Loading…</p>';
onAuthStateChanged(auth, async u => {
  if (unsub) { unsub(); unsub = null; }
  if (!u) { location.replace("./"); return; }
  let a;
  try { a = await getDoc(doc(db, "admins", u.uid)); }
  catch (e) { messageView("Can't check admin access (" + (e.code || e.message) + "). Publish the latest firestore.rules."); return; }
  if (!a.exists()) { location.replace("./"); return; }
  dashView(u);
  unsub = onSnapshot(collection(db, "shops"), snap => {
    shops = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderStats(); renderTable(); refreshMeta();
    if (sel && !shops.find(x => x.id === sel)) { sel = null; renderDetail(); }
  }, () => { if ($("a-table")) $("a-table").innerHTML = `<p class="error" style="margin:0">Can't read shops. Publish the latest firestore.rules.</p>`; });
});
