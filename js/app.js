import { auth, db } from "./firebase.js";
import { signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, deleteUser, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const VERSION = "2026-12-05 v14";
let lastCode = "";
let adminIntent = false;
let lastEmail = "";
const sha = async t => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, "0")).join("");
const $ = id => document.getElementById(id);
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: k => { try { localStorage.removeItem(k); } catch {} }
};

let creating = false;
let notice = "";
export const state = { uid: null, shop: null };

function view(id) {
  ["v-login", "v-create", "v-code"].forEach(v => $(v).hidden = v !== id);
}

function setupLogin() {
  $("login-title").textContent = "Welcome";
  $("login-sub").textContent = "Enter your code";
  $("login-error").textContent = notice;
  notice = "";
  $("pin").value = "";
  lastEmail = "";
  lastCode = "";
  view("v-login");
}

function maskEmail(e) {
  const [a, b] = e.split("@");
  return a.slice(0, 2) + "***@" + b;
}

let showing = null;
async function showApp(user) {
  if (showing === user.uid) return;
  showing = user.uid;
  try { await showAppInner(user); }
  catch (e) {
    notice = "Couldn't open the app (" + (e.code || e.message) + "). Check internet and try again.";
    try { await signOut(auth); } catch (x) {}
  }
  showing = null;
}

async function showAppInner(user) {
  if (adminIntent) {
    try {
      const a = await getDoc(doc(db, "admins", user.uid));
      if (a.exists()) { store.set("ms_admin_email", user.email); location.href = "admin.html"; return; }
    } catch (e) {}
  }
  let sid = user.uid;
  try { const l = await getDoc(doc(db, "links", user.uid)); if (l.exists()) sid = l.data().shopId; } catch (e) {}
  const snap = await getDoc(doc(db, "shops", sid));
  if (snap.exists() && snap.data().blocked) {
    notice = "Your account is blocked. Contact admin.";
    await signOut(auth);
    return;
  }
  if (!snap.exists()) {
    let adm = null;
    try { adm = await getDoc(doc(db, "admins", user.uid)); } catch (e) {}
    if (adm && adm.exists()) { store.set("ms_admin_email", user.email); location.href = "admin.html"; return; }
    notice = "This login is not a shop account. Enter your shop code.";
    await signOut(auth);
    return;
  }
  state.uid = sid;
  state.shop = snap.data();
  store.set("ms_email", user.email);
  renderProfile();
  $("login").hidden = true;
  $("app").hidden = false;
  document.dispatchEvent(new CustomEvent("signedin", { detail: state }));
}

onAuthStateChanged(auth, user => {
  if (creating) return;
  if (user) showApp(user);
  else { $("app").hidden = true; $("login").hidden = false; setupLogin(); }
});

const doLogin = async () => {
  const code = $("pin").value.trim();
  lastCode = code;
  const err = $("login-error");
  err.textContent = "";
  lastEmail = "";
  if (!/^[A-Za-z0-9]{6}$/.test(code)) { err.textContent = "Enter your 6-character code."; return; }
  const isAdmin = /[A-Za-z]/.test(code);
  adminIntent = isAdmin;
  const key = isAdmin ? "ms_admin_email" : "ms_email";
  const wrong = () => Object.assign(new Error("wrong"), { code: "auth/invalid-credential" });
  try {
    const idx = doc(db, "codeIndex", await sha(code));
    let email = store.get(key), cred = null, firstErr = null;
    lastEmail = email || "";
    if (email) {
      try { cred = await signInWithEmailAndPassword(auth, email, code); }
      catch (e) { if (e.code === "auth/too-many-requests") throw e; firstErr = e; }
    }
    if (!cred) {
      const s = await getDoc(idx);
      if (s.exists()) {
        const idxEmail = s.data().email;
        if (idxEmail === email) {
          // same login as the saved one: a real failure (network etc.) must be shown as is
          if (firstErr && firstErr.code !== "auth/invalid-credential" && firstErr.code !== "auth/wrong-password") throw firstErr;
          throw wrong();
        }
        email = idxEmail;
        lastEmail = email;
      } else if (isAdmin) {
        email = (prompt("Admin email (first time only)") || "").trim();
        if (!email) { $("pin").value = ""; return; }
        lastEmail = email;
      } else {
        if (firstErr && firstErr.code !== "auth/invalid-credential" && firstErr.code !== "auth/wrong-password" && firstErr.code !== "auth/user-not-found" && firstErr.code !== "auth/invalid-email") throw firstErr;
        store.del(key);
        err.textContent = "Code not found. Use Forgot code or Create new shop.";
        $("pin").value = "";
        return;
      }
      cred = await signInWithEmailAndPassword(auth, email, code);
    }
    store.set(key, email);
    // auth listener does not fire again if this same user is still signed in from before
    showApp(cred.user);
    getDoc(idx).then(s => { if (!s.exists()) setDoc(idx, { email, uid: cred.user.uid }); }).catch(() => {});
  } catch (e) {
    err.textContent = e.code === "auth/too-many-requests" ? "Too many tries. Wait a few minutes."
      : (e.code || "").startsWith("auth/") ? "Wrong code. Try again. (" + e.code + ")"
      : "Couldn't check the code (" + (e.code || e.message) + "). Check internet and try again.";
    $("pin").value = "";
  }
};
$("login-btn").onclick = doLogin;
$("pin").addEventListener("input", e => {
  if (e.inputType === "insertText" && $("pin").value.length === 6) doLogin();
});
$("pin").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });

$("forgot").onclick = async () => {
  const email = (lastEmail || prompt("Enter your email. No email? Ask your admin to reset your code.", store.get("ms_email") || store.get("ms_admin_email") || "") || "").trim();
  if (!email) return;
  try {
    await sendPasswordResetEmail(auth, email);
    $("login-error").innerHTML = '<span class="ok">Reset link sent to ' + maskEmail(email) + '. Open it in Chrome or Safari and set a new code.</span>';
  } catch (e) {
    $("login-error").textContent = "Couldn't send link. Check the email.";
  }
};

$("ver").textContent = "Version " + VERSION;
$("new-shop").onclick = () => { $("create-error").textContent = ""; view("v-create"); };
$("back-login").onclick = setupLogin;

$("create-btn").onclick = async () => {
  const d = {
    name: $("c-name").value.trim(),
    address: $("c-address").value.trim(),
    phone: $("c-phone").value.trim(),
    gstin: $("c-gstin").value.trim().toUpperCase(),
    email: $("c-email").value.trim()
  };
  const err = $("create-error");
  err.textContent = "";
  if (!d.name) return err.textContent = "Enter shop name.";
  if (!/^\d{10}$/.test(d.phone)) return err.textContent = "Enter 10-digit mobile number.";
  if (!/^\S+@\S+\.\S+$/.test(d.email)) return err.textContent = "Enter a valid email.";
  if (d.gstin && d.gstin.length !== 15) return err.textContent = "GSTIN must be 15 characters.";

  creating = true;
  let cred = null;
  try {
    let code, h;
    for (let i = 0; i < 10; i++) {
      code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
      h = await sha(code);
      if (!(await getDoc(doc(db, "codeIndex", h))).exists()) break;
    }
    cred = await createUserWithEmailAndPassword(auth, d.email, code);
    await setDoc(doc(db, "shops", cred.user.uid), { ...d, code, createdAt: serverTimestamp() });
    await setDoc(doc(db, "codeIndex", h), { email: d.email, uid: cred.user.uid });
    $("new-code").textContent = code;
    view("v-code");
  } catch (e) {
    creating = false;
    if (cred) { await deleteUser(cred.user).catch(() => {}); }
    const m = {
      "auth/email-already-in-use": "This email already has a shop. Use Forgot code.",
      "auth/operation-not-allowed": "Turn on Email/Password in Firebase Authentication.",
      "auth/network-request-failed": "No internet. Try again.",
      "permission-denied": "Firestore rules not published. Publish firestore.rules."
    };
    err.textContent = (m[e.code] || "Couldn't create shop. Try again.") + " (" + (e.code || e.message) + ")";
  }
};

$("code-done").onclick = () => {
  creating = false;
  $("new-code").textContent = "";
  showApp(auth.currentUser);
};

async function logout() {
  store.del("ms_email");
  store.del("ms_shop");
  try { await signOut(auth); } catch (e) {}
  location.reload();
}

/* ---------- shop profile (top right icon) ---------- */
const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const PCOLORS = ["#0f8a5f", "#16a34a", "#d97706", "#7c3aed", "#db2777", "#0891b2"];
const pcolor = () => "#0f8a5f";
const initialOf = n => String(n || "?").trim().charAt(0).toUpperCase() || "?";

function renderProfile() {
  const s = state.shop || {};
  $("shop-name").textContent = s.name || "NaDukaan";
  $("profile-btn").textContent = initialOf(s.name);
  $("profile-btn").style.background = pcolor(s.name);
}

function profileView(msgHtml) {
  const s = state.shop || {};
  const login = s.noEmail ? "Code only" : (s.email || (auth.currentUser && auth.currentUser.email) || "-");
  $("profile-panel").innerHTML = `
    <div class="pf-head"><div class="pf-av" style="background:${pcolor(s.name)}">${esc(initialOf(s.name))}</div><div><b>${esc(s.name || "")}</b><span>Shop profile</span></div></div>
    <div class="pf-body">
      <div class="pf-kv"><span>Mobile</span>${esc(s.phone || "-")}</div>
      <div class="pf-kv"><span>Address</span>${esc(s.address || "-")}</div>
      <div class="pf-kv"><span>GSTIN</span>${esc(s.gstin || "-")}</div>
      <div class="pf-kv"><span>Login</span>${esc(login)}</div>
      ${msgHtml || ""}
      <button id="pf-edit" class="btn">Edit details</button>
      <button id="pf-out" class="btn dng">Sign out</button>
    </div>`;
  $("pf-edit").onclick = profileEdit;
  $("pf-out").onclick = logout;
}

function profileEdit() {
  const s = state.shop || {};
  $("profile-panel").innerHTML = `
    <div class="pf-head"><div class="pf-av" style="background:${pcolor(s.name)}">${esc(initialOf(s.name))}</div><div><b>Edit details</b><span>Printed on every bill</span></div></div>
    <div class="pf-body">
      <input id="pf-name" placeholder="Shop name" value="${esc(s.name)}">
      <input id="pf-phone" inputmode="numeric" maxlength="10" placeholder="Mobile" value="${esc(s.phone)}">
      <input id="pf-addr" placeholder="Address" value="${esc(s.address)}">
      <input id="pf-gstin" maxlength="15" placeholder="GSTIN (optional)" value="${esc(s.gstin)}">
      <p id="pf-err" class="error"></p>
      <button id="pf-save" class="btn primary">Save</button>
      <button id="pf-cancel" class="btn ghost">Cancel</button>
    </div>`;
  $("pf-cancel").onclick = () => profileView();
  $("pf-save").onclick = async () => {
    const d = { name: $("pf-name").value.trim(), phone: $("pf-phone").value.trim(), address: $("pf-addr").value.trim(), gstin: $("pf-gstin").value.trim().toUpperCase() };
    const err = $("pf-err");
    if (!d.name) { err.textContent = "Enter shop name."; return; }
    if (!/^\d{10}$/.test(d.phone)) { err.textContent = "Enter 10-digit mobile."; return; }
    if (d.gstin && d.gstin.length !== 15) { err.textContent = "GSTIN must be 15 characters."; return; }
    try {
      await updateDoc(doc(db, "shops", state.uid), d);
      Object.assign(state.shop, d);
      renderProfile();
      profileView('<p class="ok" style="margin:0 0 8px">Saved.</p>');
    } catch (e) { err.textContent = "Couldn't save. Check internet and try again."; }
  };
}

$("profile-btn").onclick = e => {
  e.stopPropagation();
  const p = $("profile-panel");
  p.hidden = !p.hidden;
  if (!p.hidden) profileView();
};
document.addEventListener("click", e => {
  const p = $("profile-panel");
  if (!p.hidden && !e.composedPath().includes(p) && e.target.id !== "profile-btn") p.hidden = true;
});

function go(t) {
  document.querySelectorAll(".bottomnav button").forEach(x => x.classList.toggle("active", x.dataset.tab === t));
  document.querySelectorAll(".tab").forEach(x => x.hidden = x.id !== "tab-" + t);
  window.scrollTo(0, 0);
  document.dispatchEvent(new CustomEvent("tabchange", { detail: t }));
}
document.querySelectorAll(".bottomnav button").forEach(b => b.onclick = () => go(b.dataset.tab));
document.addEventListener("goto", e => go(e.detail));
document.addEventListener("signedin", () => go("home"));
