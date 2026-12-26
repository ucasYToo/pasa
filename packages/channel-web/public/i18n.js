// The display language belongs to this browser. Keep model instructions, conversations,
// file names, settings values and transport identifiers in their original language.
const storageKey = "pasa.language";
const packsKey = "pasa.languagePacks";
const maxBytes = 1024 * 1024;

// A pack contains UI strings only. Do not interpret markup or execute translator code.
export function parsePack(json) {
  return validatePack(JSON.parse(json));
}
function validatePack(data) {
  const invalid = () => { throw new TypeError("Invalid language pack"); };
  if (data?.version !== 1 || typeof data.locale !== "string" || typeof data.name !== "string"
      || !data.name.trim() || data.name.length > 64 || !data.messages
      || typeof data.messages !== "object" || Array.isArray(data.messages)) invalid();
  const [locale] = Intl.getCanonicalLocales(data.locale);
  if (!locale || locale === "en" || locale === "zh" || !Intl.DateTimeFormat.supportedLocalesOf(locale).length) invalid();
  const messages = Object.create(null);
  const slots = text => (text.match(/\{\d+\}/g) || []).sort().join();
  for (const [key, value] of Object.entries(data.messages)) {
    if (typeof value !== "string") invalid();
    if (!value.trim()) continue;
    if (slots(key) !== slots(value)) invalid();
    messages[key] = value;
  }
  if (!Object.keys(messages).length) invalid();
  return { version: 1, locale, name: data.name.trim(), messages };
}

function stored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

const packs = new Map();
if (typeof window !== "undefined") {
  try {
    for (const data of JSON.parse(stored(packsKey) || "[]")) {
      try {
        const pack = validatePack(data);
        packs.set(pack.locale, pack);
      } catch { /* Ignore a corrupt entry, keeping the other languages available. */ }
    }
  } catch { /* Older or unavailable storage. */ }
}

// A non-browser consumer may use the original source strings.
export const languageFor = choice => choice === "zh" || packs.has(choice) ? choice : "en";
export const language = languageFor(typeof window === "undefined" ? "zh" : stored(storageKey));
export const isEnglish = language === "en";
const pack = packs.get(language);
export const locale = pack?.locale ?? (isEnglish ? "en-US" : "zh-CN");
const translated = key => pack?.messages[key] ?? key;
export function t(zh, en, ...values) {
  if (language === "zh") return zh;
  if (en === "{0}") return String(values[0]);
  const template = translated(en);
  return values.length ? template.replace(/\{(\d+)\}/g, (_, i) => values[i]) : template;
}

// Exact host diagnostics only. Never translate a user-provided path or model response.
const diagnostics = new Map(Object.entries({
  "当前从源码运行。自动升级仅适用于 npm 全局安装的 Pasa，不会改写开发目录。": "Running from source. Automatic updates require a global npm installation. Your checkout stays untouched.",
  "请使用 npm 全局安装的 Pasa，目前支持 macOS 和 Linux。": "Updates require a global npm installation on macOS or Linux.",
  "尚未指定可信 npm 更新源。请在启动环境设置 PASA_UPDATE_REGISTRY。": "Set PASA_UPDATE_REGISTRY to a trusted npm registry before starting Pasa.",
  "请为 PASA_UPDATE_REGISTRY 指定可信的 HTTPS 源。": "Use a trusted HTTPS origin for PASA_UPDATE_REGISTRY.",
  "请选择更新方式或明确的版本号。": "Choose an update mode or specify a version.",
  "请检查更新方式或指定已检查的完整版本号。": "Check the update mode or enter the full version from your latest check.",
  "请先检查更新并确认当前可用版本。": "Check for updates first and confirm the available version.",
  "有更新操作正在进行，请稍后再试。": "An update is in progress. Try again shortly.",
  "正在更新，请完成后重载。": "Wait for the update to finish before reloading.",
  "服务已切换，请刷新后再试。": "Pasa has restarted. Refresh the page and try again.",
  "服务正在重载或停止，请稍后再试。": "Pasa is reloading or stopping. Try again shortly.",
  "正在安装更新，请完成后再停止。": "Wait for the update to finish installing before stopping Pasa.",
  "服务正在停止。": "Pasa is stopping.",
  "无法停止服务。": "Unable to stop Pasa.",
  "新版本已安装，请重新启动服务。": "Update installed. Restart Pasa to use it.",
  "新版本已安装，请重新启动进程使其生效。": "Update installed. Restart Pasa to use it.",
  "候选版本或安装包已改变，请重新检查更新。": "The available version or package changed. Check for updates again.",
  "更新未完成，请检查服务与更新源。": "Update incomplete. Check the service and registry.",
  "更新未完成，请检查 npm、网络与安装目录权限。": "Update incomplete. Check npm, connectivity and installation folder permissions.",
  "请使用不含凭据的 HTTPS 更新地址。本机测试可用回环 HTTP。": "Use an HTTPS registry URL without credentials. HTTP is allowed for loopback tests.",
  "安装包与更新源不同源。": "The package URL must share the registry's origin.",
  "缺少有效的 SHA-512 安装包校验值。": "The package needs a valid SHA-512 integrity value.",
  "更新源响应过大。": "The registry response is too large.",
  "已取消更新。": "Update cancelled.",
  "更新源请求超时。": "The registry request timed out.",
  "无法访问更新源，请检查网络和地址。": "Can't reach the registry. Check your connection and the URL.",
  "更新源返回的版本信息无效。": "The registry returned invalid version information.",
  "更新源没有返回 Pasa 发行包。": "The registry did not return a Pasa release.",
  "Pasa 版本号无效。": "Invalid Pasa version.",
  "新版 Pasa 与本机 Node.js 版本不兼容。": "This Pasa release is incompatible with your Node.js version.",
  "安装包校验失败，已停止更新。": "Update stopped. Package integrity check failed.",
  "无法写入临时安装包。": "Could not write the temporary package.",
  "安装包与检查到的 Pasa 版本不一致，已保留当前版本。": "Package version mismatch. The current version was kept.",
  "新版启动验证失败，已保留当前版本。": "The new version failed its startup check. The current version was kept.",
  "安装目录已被其他进程更新，请重新启动 Pasa。": "Another process updated the installation. Restart Pasa.",

  "目录路径无效。": "Invalid folder path.",
  "请选择有效的工作目录。": "Choose a valid working directory.",
  "请重新选择工作目录。": "Choose the working directory again.",
  "请在 Worker 新会话中选择工作目录。": "Choose a working directory in a new Worker session.",
  "只能在 Worker 新会话中选择工作目录。": "Start a new Worker session to choose a working directory.",
  "此成员不支持选择工作目录。": "This Worker does not support selecting a working directory.",
  "此成员的运行时不支持选择工作目录。": "This Worker's runtime does not support selecting a working directory.",
  "当前运行时无法使用原工作目录。": "This runtime can't use the original working directory.",
  "工作目录不存在或无法访问，请重新选择目录。": "The working directory is missing or inaccessible. Choose another folder.",
  "无法创建默认 Worker 目录，请检查工作目录或手动指定目录。": "Could not create the default Worker folder. Check the workspace or choose a folder manually.",
  "无效的 Worker ID": "Invalid Worker ID.",
  "这里已经有同名文件或文件夹，请换个名字。": "A file or folder with this name already exists. Choose another name.",
  "Pasa 没有权限访问该目录。": "Pasa cannot access this folder. Check permissions.",
  "无法在这里创建文件夹，请检查写入权限。": "Check write permissions before creating a folder here.",
  "目录不存在或无法打开，请检查路径。": "Folder missing or inaccessible. Check the path.",
  "新建失败，请检查所在目录和文件夹名称。": "Could not create the folder. Check the parent folder and name.",
  "请输入单个文件夹名称，不能包含路径分隔符。": "Enter a single folder name without path separators.",
  "请检查 PA 运行时、工作目录和模型设置": "Check the PA runtime, workspace and model.",
  "请检查 PA 运行时和工作目录": "Check the PA runtime and working directory.",
  "当前启动模板不支持切换 PA 运行时": "This startup template doesn't support switching PA runtimes.",
  "仅真实内置 PA 运行时支持设置工作目录": "Choose a built-in, non-simulated PA runtime to set the working directory.",
  "此运行时没有提供模型设置": "This runtime has no model settings.",
  "请检查模型设置": "Check the model settings.",
  "模型和推理强度需要有效的标识符": "Use valid identifiers for the model and reasoning effort.",
  "请检查模型 ID": "Check the model ID.",
  "运行时不支持这个推理强度": "This runtime doesn't support the selected reasoning effort.",
  "请检查 Codex 模型和推理强度": "Check the Codex model and reasoning effort.",
  "请选择影子运行时或跟随 PA": "Choose a Shadow runtime or follow PA.",
  "请检查 Worker 的唯一 ID、名称、运行时、目录、超时及默认成员": "Check the Worker ID, name, runtime, folder, timeout and default Worker.",
  "请选择预置的头像": "Choose a built-in portrait.",
  "不能移除通用助手或更改其成员 ID": "The General assistant cannot be removed or assigned a different ID.",
  "请检查 Shadow 开关、超时、检查间隔、冷却和每日预算": "Check Shadow settings, timeout, interval, cooldown and daily budget.",
  "自动巡查间隔最短为 1 秒，填 0 仅手动检查": "Use an interval of at least one second, or zero for manual checks.",
  "仍有对话、任务或核实在进行，请等待结束后应用。": "Wait for active conversations, jobs and checks to finish before applying changes.",
  "新设置启动失败，已回到上一份可用配置。请检查目录、端口与运行时。": "Restored the last working settings. Check the folder, port and runtime.",
  "这项设置正在等待重载，请先完成或撤销已有修改": "Settings are pending reload. Apply or discard your changes first.",
  "还有独立连接的任务正在处理，请稍后重试": "An independent connection still has active jobs. Try again shortly.",
  "仍有网页消息排队，请等待处理完成。": "Wait for queued Web messages to finish.",
  "设置无效": "Invalid settings.",

  "请检查消息连接列表": "Check the list of messaging connections.",
  "请检查消息连接名称、标识与上下文选项": "Check the connection name, ID and context settings.",
  "请为这条连接选择聊天平台": "Choose a messaging platform for this connection.",
  "暂不支持此 IM 渠道": "This messaging channel is unsupported.",
  "暂不支持此 IM 插件": "This messaging plugin is unsupported.",
  "凭据栏只填写环境变量名，请勿输入密钥": "Enter environment variable names only. Keep secrets out of these fields.",
  "回调端口应为 0 到 65535 的整数": "Enter a callback port from 0 to 65535.",
  "请选择已连接并共享上下文的收件人": "Choose a connected recipient sharing this context.",
  "请选择有效的主动通知连接": "Choose a valid destination for notifications.",
  "这个机器人已添加。连接另一位成员请使用另一个机器人。": "This bot is already connected. Use a different bot for another member.",
  "每条推送连接需要不同的本机回调端口": "Each webhook needs its own callback port.",
  "微信连接失败，请重新扫码。": "WeChat connection failed. Scan the QR code again.",
  "微信返回的服务地址无效，请重新扫码。": "WeChat returned an invalid service URL. Scan again.",
  "微信请求路径无效。": "Invalid WeChat request path.",
  "微信登录信息不完整，请重新扫码。": "Incomplete WeChat sign-in details. Scan again.",
  "微信未返回有效凭据，请重新扫码。": "WeChat returned invalid credentials. Scan again.",
  "微信未接受这次绑定，请稍后重新扫码。": "WeChat declined pairing. Scan again later.",
  "没有找到此微信账号的有效凭据，请重新扫码。": "No valid credentials for this WeChat account. Scan again.",
  "微信凭据保存失败，请检查本机存储权限后重新扫码。": "Could not save WeChat credentials. Check local storage permissions and scan again.",
  "微信登录请求无效。": "Invalid WeChat sign-in request.",
  "正在检查扫码结果，请稍候。": "Checking the scan. Please wait.",
  "请根据微信提示输入数字验证码。": "Enter the numeric verification code shown in WeChat.",
  "此微信已绑定，未收到新凭据。请检查现有绑定。": "This WeChat account is already paired. No new credentials arrived. Check the existing connection.",
  "微信未返回有效的扫码状态，请重新扫码。": "WeChat returned an invalid scan status. Scan again.",

  "当前实例不支持定时任务": "This instance doesn't support schedules.",
  "请选择定时任务": "Choose a schedule.",
  "请选择要删除的定时任务": "Choose the schedule to delete.",
  "缺少定时设置": "Schedule settings are missing.",
  "定时任务和影子心跳需使用不同的 ID": "PA schedules and Shadow heartbeats need separate IDs.",
  "定时规则必须是列表": "Schedules must be a list.",
  "请检查定时规则的字段": "Check the schedule fields.",
  "定时规则 ID 须唯一，可用 1–64 位英文、数字、点、下划线和短横线": "Use a unique schedule ID of 1–64 letters, digits, periods, underscores or hyphens.",
  "请选择不重复的星期，周一至周日为 1–7": "Choose each day only once. Use 1 for Monday through 7 for Sunday.",
  "请检查定时规则的时间（HH:mm）、开关及提醒指令（1–16000 字）": "Check the time (HH:mm), enabled state and prompt (1–16,000 characters).",
  "定时任务通知方式须为 auto、always 或 quiet": "Choose auto, always or quiet for schedule notifications.",
  "只有 PA 定时任务可以指定接收人": "Only PA schedules can specify recipients.",
  "请使用不重复的消息连接 ID 指定接收人": "Choose recipients using unique connection IDs.",
  "重复提醒需要 1–1439 的整分钟间隔和晚于开始时间的当日结束时间（HH:mm）": "Enter a whole number of minutes from 1 to 1439 and an end time (HH:mm) later on the same day.",

  "无法保存记忆": "Could not save memory.",
  "请检查记忆整理设置": "Check the memory review settings.",
  "当前运行时不支持立即整理": "The active runtime does not support manual memory reviews.",
  "记忆整理时间须使用 24 小时制（HH:mm）": "Use 24-hour time (HH:mm) for the memory review.",
  "记忆整理要求须为最多 4000 个字符的文本": "Enter up to 4,000 characters for review instructions.",
  "Expected a memory directory / 记忆目录无效": "Invalid memory folder.",
  "Expected an ordinary file / 记忆文件不能是链接": "Use a regular memory file without links.",
  "Invalid Worker / 无效的 Worker": "Invalid Worker.",
  "记忆文件格式不正确": "Invalid memory file format.",
  "记忆所属成员无效": "Invalid memory owner.",
  "请输入 120 字符以内的相对文件名，例如 notes/MEMORY.md": "Enter a relative file name up to 120 characters, such as notes/MEMORY.md.",
  "基础版本号无效": "Invalid base revision.",
  "请选择要恢复的历史版本，不要同时提交正文": "Select the revision to restore and omit the file content.",
  "文件已变更，请刷新后再保存": "The file changed. Refresh before saving.",
  "找不到指定的历史版本": "Revision not found.",
  "批量保存需要唯一的记忆文件、正文和基础版本": "Each batch entry needs a distinct memory file, its content and a base revision.",
  "调试服务不可用": "Debug service unavailable.",
  "调试历史清理失败，将在下次清理时重试。": "Could not clear debug history. Pasa will retry at the next cleanup.",
  "读取调试记录失败。": "Could not load the debug record.",
  "调试设置未能保存，请检查本机服务。": "Could not save debug settings. Check the local service.",
  "当前没有可中断的前台对话": "There is no active conversation to interrupt.",
  "请先中断当前对话": "Interrupt the active conversation first.",
  "已中断当前对话": "Current conversation interrupted.",
  "原会话正在其他进程中使用，未能从历史继续。这条消息尚未提交给模型，请稍后重试。": "Another process is using this session. Pasa couldn't continue from history. Your message hasn't reached the model. Try again shortly.",
  "未知命令，输入 /help 查看用法": "Unknown command. Enter /help for instructions.",
  "用法 /remember 名称 内容": "Use /remember NAME VALUE.",
  "只能取消待核实的请求": "Only pending checks can be cancelled.",
  "请先在配置中启用 shadow-goals": "Enable shadow-goals in the configuration first.",
  "用法 /watch 工作区内文件 关键词": "Use /watch FILE KEYWORD with a file in the workspace.",
  "请输入单行关键词": "Enter a keyword on one line.",
  "来源不能经过符号链接": "Choose a file whose path contains no symbolic links.",
  "仅支持 1 MiB 以内的普通文件": "Choose a regular file no larger than 1 MiB.",
  "文件正在变化，请稍后重试": "The file is changing. Try again shortly.",
  "不支持二进制文件": "Binary files are unsupported.",
  "请指定工作区相对路径": "Enter a path relative to the workspace.",
  "来源必须在授权工作区内": "Choose a file inside the authorized workspace.",
  "本次请求失败，请检查输入或本机运行状态。": "Request failed. Check the input and local service.",
}));

export function errorText(value) {
  if (language === "zh" || typeof value !== "string" || !/\p{Script=Han}/u.test(value)) return value;
  if (diagnostics.has(value)) return translated(diagnostics.get(value));
  // Keep dynamic values intact. Only match complete, known host message formats.
  const invalidSettings = "本地设置无效，已回到模板。请检查 ";
  if (value.startsWith(invalidSettings)) return t(value, "Invalid local settings. Using the template. Check {0}", value.slice(invalidSettings.length));
  let m;
  if ((m = /^(PA|Worker) 工作目录不存在或不可访问$/.exec(value))) return t(value, "{0} workspace is missing or inaccessible.", m[1]);
  if ((m = /^(PA|Shadow|Worker) 工作指令必须为文本，最多 16000 个字符，不能包含 NUL$/.exec(value))) return t(value, "{0} instructions must be text up to 16,000 characters without NUL.", m[1]);
  if ((m = /^更新源请求失败（HTTP (\d{3})）。$/.exec(value))) return t(value, "Registry request failed (HTTP {0}).", m[1]);
  if ((m = /^找不到任务 (j\d+)$/.exec(value))) return t(value, "Job {0} not found.", m[1]);
  if ((m = /^找不到关注目标 (g\d+)$/.exec(value))) return t(value, "Watch {0} not found.", m[1]);
  if ((m = /^IM 配置字段缺失或类型错误 (\w+)$/.exec(value))) return t(value, "Missing or invalid messaging setting ‘{0}’.", m[1]);
  if ((m = /^请设置环境变量并重启服务 ([\w、]+)$/.exec(value))) return t(value, "Set {0} and restart Pasa.", m[1].replaceAll("、", ", "));
  if ((m = /^记忆正文应为不超过 (\d+) 字符的文本$/.exec(value))) return t(value, "Memory content must be text up to {0} characters.", m[1]);
  if ((m = /^每个成员的常驻记忆正文总计不能超过 (\d+) 字符$/.exec(value))) return t(value, "Keep each member's always-loaded memory within {0} characters.", m[1]);
  if ((m = /^Check the size and encoding of (.+) \/ 请检查记忆文件大小和编码$/.exec(value))) return t(value, "Check the size and encoding of {0}.", m[1]);
  if ((m = /^每个成员的记忆正文总计不能超过 (\d+) 字符$/.exec(value))) return t(value, "Keep each member's total memory content within {0} characters.", m[1]);
  return value;
}

// Translate only the initial document, before any host or user content is mounted.
const shell = {
  "Pasa · 概览": "Pasa · Overview", "Pasa 概览": "Pasa overview", "主导航": "Main navigation",
  "概览": "Overview", "任务中心": "Tasks", "设置": "Settings", "快速查找": "Quick search",
  "快速查找 · ⌘ K / Ctrl K": "Quick search · ⌘ K / Ctrl K", "本地服务与主运行时": "Service and PA runtime",
  "连接中": "Connecting", "IM 未配置": "IM not configured", "主会话运行轨迹": "PA trace",
  "完整请求": "Full request", "运行轨迹 · 技术事件": "Execution trace · Technical events",
  "查看模型、工具和交付事件。展开运行时轮次可查看已记录的输入与输出。": "Inspect model, tool and delivery events. Expand a turn to see recorded inputs and outputs.",
  "轨迹日期": "Trace date", "全部日期": "All dates", "轨迹 ID": "Trace ID", "会话 ID": "Session ID",
  "任务编号": "Task ID", "运行时": "Runtime", "清空": "Clear", "时间线": "Timeline", "调用树": "Call tree",
  "回放": "Replay", "实时": "Live", "回放进度": "Replay position", "启动 Prompt": "Startup prompt",
  "消息渠道": "Channels", "Shadow 策略": "Shadow policy", "工作区与运行时": "Workspace & runtime",
  "记忆整理": "Memory review",
  "关注与研究": "Watches & research", "Shadow 只在关键词相关内容变化时主动提醒。": "Shadow sends alerts only when content related to the keyword changes.",
  "立即检查": "Check now", "添加关注": "Add watch", "文件路径": "File path", "例如 release.md": "e.g. release.md",
  "关键词": "Keyword", "例如 stable": "e.g. stable", "开始关注": "Start watching",
  "仅支持工作区内不含空格的相对路径，文件需为 1 MiB 以内的 UTF-8 文本。首次读取用于比较后续变化。": "Use a relative workspace path without spaces. Choose a UTF-8 text file up to 1 MiB. The first read sets the baseline.",
  "我的关注": "My watches", "研究记录": "Research history", "快捷偏好": "Quick preferences",
  "按名称保存偏好，供 PA 在之后的对话中使用。": "Save named preferences for PA to use in future conversations.",
  "添加或更新记忆": "Add or update memory", "名称": "Name", "例如 回复风格": "e.g. Style",
  "内容": "Content", "例如 先说结论，再解释原因": "e.g. Lead with the answer, then explain why.",
  "保存记忆": "Save memory", "名称不含空格。同名保存会更新原有内容，请勿填写密码、密钥等敏感信息。": "Use a name without spaces. The same name updates an existing entry. Keep passwords, keys and other secrets out.",
  "已保存": "Saved", "运行时与插件": "Runtimes & plugins", "当前配置中已加载的运行时与插件。": "Runtimes and plugins loaded by this profile.",
};

export function initializeLanguage(hasDraft, onReload) {
  document.documentElement.lang = locale;
  if (language !== "zh") {
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (Object.hasOwn(shell, node.data)) node.data = translated(shell[node.data]);
    }
    for (const node of document.querySelectorAll("[title],[aria-label],[placeholder]")) {
      for (const key of ["title", "aria-label", "placeholder"]) {
        const value = node.getAttribute(key);
        if (Object.hasOwn(shell, value)) node.setAttribute(key, translated(shell[value]));
      }
    }
  }
  const toggle = document.querySelector("#language");
  toggle.textContent = isEnglish ? "中文" : "EN";
  toggle.lang = isEnglish ? "zh-CN" : "en";
  toggle.title = isEnglish ? "切换到简体中文" : "Switch to English";
  toggle.setAttribute("aria-label", toggle.title);
  function change(next, updated) {
    if ((hasDraft() || document.querySelector(".club-compose-inner textarea")?.value) && !confirm(t(
      "切换语言会刷新页面并丢弃未保存的修改，继续吗？",
      "Switching languages reloads this page and discards unsaved changes. Continue?"))) return;
    try {
      if (updated) savePacks(updated);
      localStorage.setItem(storageKey, next);
    }
    catch { alert(t("请允许浏览器使用本地存储。", "Enable local storage to save your language.")); return; }
    onReload?.();
    location.reload();
  }
  toggle.onclick = () => change(isEnglish ? "zh" : "en");
  const menu = document.getElementById?.("languages");
  if (menu) {
    menu.title = t("语言与语言包", "Languages and language packs");
    menu.setAttribute("aria-label", menu.title);
    menu.onclick = () => languageMenu(change);
  }
}

function savePacks(updated) {
  localStorage.setItem(packsKey, JSON.stringify([...updated.values()]));
}

function languageMenu(change) {
  const dialog = document.createElement("dialog");
  dialog.className = "studio-dialog language-dialog";
  dialog.setAttribute("aria-labelledby", "language-title");
  dialog.onclose = () => dialog.remove();
  function element(tag, text = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function button(text, action) {
    const node = element("button", text);
    node.type = "button";
    node.onclick = action;
    return node;
  }
  const title = element("h2", t("界面语言", "Display language"));
  title.id = "language-title";
  const list = element("div");
  const notice = element("p");
  notice.setAttribute("role", "status");
  function render() {
    list.replaceChildren();
    for (const { locale: code, name } of [
      { locale: "en", name: "English" }, { locale: "zh", name: "简体中文" }, ...packs.values(),
    ]) {
      const row = element("div");
      const label = button(name, () => code === language ? dialog.close() : change(code));
      label.lang = code;
      label.setAttribute("aria-pressed", String(code === language));
      row.append(label);
      if (packs.has(code)) row.append(button(t("移除", "Remove"), () => {
        const next = new Map(packs);
        next.delete(code);
        if (code === language) return change("en", next);
        try {
          savePacks(next);
          packs.delete(code);
          render();
        } catch { notice.textContent = t("无法移除语言包。", "Unable to remove this pack."); }
      }));
      list.append(row);
    }
  }
  const input = element("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.hidden = true;
  input.onchange = async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    if (file.size > maxBytes) {
      notice.textContent = t("语言包不能超过 1 MB。", "Choose a pack smaller than 1 MB.");
      return;
    }
    let added;
    try { added = parsePack(await file.text()); }
    catch {
      notice.textContent = t("请检查 JSON 格式、语言标记和占位符，并填写至少一条翻译。", "Check the JSON, locale and placeholders. Include at least one translation.");
      return;
    }
    if (!dialog.open) return;
    if (packs.has(added.locale) && !confirm(t("要替换之前导入的同语言包吗？", "Replace the pack for this locale?"))) return;
    change(added.locale, new Map(packs).set(added.locale, added));
  };
  const actions = element("footer");
  const add = button(t("导入语言包", "Import language pack"), () => input.click());
  add.className = "primary";
  actions.append(add, button(t("关闭", "Close"), () => dialog.close()));
  dialog.append(title, list, element("p", t("选择可信的 JSON 文件。只在当前浏览器生效，缺少的翻译使用英文。", "Choose a trusted JSON file. Packs stay in this browser. Missing translations use English.")), input, notice, actions);
  render();
  document.body.append(dialog);
  dialog.showModal();
}
