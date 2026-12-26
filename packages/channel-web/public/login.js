// This page runs before the console and its language packs are available.
const form = document.querySelector("form");
const password = document.querySelector("#password");
const submit = document.querySelector("button[type=submit]");
const language = document.querySelector("#language");
const reveal = document.querySelector("#reveal");
const warning = document.querySelector("#warning");
const error = document.querySelector("#error");
let zh = false, failure, retryAfter;
try { zh = localStorage.getItem("pasa.language") === "zh"; } catch { /* Use English. */ }

document.querySelector("#host").textContent = location.host;
const loopback = /^(localhost\.?|127(?:\.\d+){3}|\[::1\])$/.test(location.hostname);
warning.hidden = loopback || location.protocol === "https:";

function update() {
  document.documentElement.lang = zh ? "zh-CN" : "en";
  document.title = document.querySelector("h1").textContent = zh ? "登录 Pasa" : "Sign in to Pasa";
  language.textContent = zh ? "EN" : "中文";
  language.lang = zh ? "en" : "zh-CN";
  language.setAttribute("aria-label", zh ? "Switch to English" : "切换到简体中文");
  document.querySelector("label").textContent = zh ? "控制台密码" : "Console password";
  const masked = password.type === "password";
  reveal.textContent = masked ? (zh ? "显示" : "Show") : (zh ? "隐藏" : "Hide");
  reveal.setAttribute("aria-label", masked ? (zh ? "显示密码" : "Show password") : (zh ? "隐藏密码" : "Hide password"));
  submit.textContent = submit.disabled ? (zh ? "正在登录…" : "Signing in…") : (zh ? "登录" : "Sign in");
  if (!warning.hidden) warning.textContent = zh ? "当前连接未加密，密码将以明文传输。请仅在可信内网使用，或改用 HTTPS。"
    : "This connection sends your password in plain text. Use only on a trusted private network or switch to HTTPS.";
  error.textContent = failure ? message() : "";
  password.setAttribute("aria-invalid", String(failure === 401));
}

function message() {
  if (failure === 401) return zh ? "密码不正确，请重新输入。" : "Incorrect password. Please try again.";
  if (failure === 403) return zh ? "访问来源与服务地址不匹配，请检查控制台网址。" : "The request origin does not match this server. Check the console URL.";
  if (failure === 429) {
    if (retryAfter > 0) return zh ? "尝试次数过多，请在 " + retryAfter + " 秒后重试。" : "Too many attempts. Try again in " + retryAfter + " seconds.";
    return zh ? "尝试次数过多，请稍后再试。" : "Too many attempts. Please wait before trying again.";
  }
  return zh ? "登录失败，请检查网络和 Pasa 服务后重试。" : "Sign-in failed. Check your connection and the Pasa service, then try again.";
}

language.onclick = () => {
  zh = !zh;
  try { localStorage.setItem("pasa.language", zh ? "zh" : "en"); } catch { /* Keep this page usable. */ }
  update();
};
reveal.onclick = () => {
  password.type = password.type === "password" ? "text" : "password";
  update();
  password.focus();
};
password.oninput = () => {
  if (failure) { failure = undefined; update(); }
};
form.onsubmit = async event => {
  event.preventDefault();
  if (submit.disabled || !password.value) return;
  failure = undefined;
  submit.disabled = reveal.disabled = password.disabled = true;
  password.type = "password";
  update();
  try {
    const response = await fetch("/api/login", {
      method: "POST", credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: password.value }),
    });
    if (response.status === 200) {
      location.reload();
      return;
    }
    failure = response.status;
    if (failure === 429) retryAfter = Number(response.headers.get("Retry-After"));
  } catch {
    failure = "network";
  }
  submit.disabled = reveal.disabled = password.disabled = false;
  update();
  password.focus();
  if (failure === 401) password.select();
};
submit.disabled = false;
update();
