type Translate = (text: string) => string;
type Render = (tr: Translate, ...groups: string[]) => string;

/** Sentences the shared modules build from values: matched whole, their variable parts translated on their own. */
export type DynamicRule = readonly [RegExp, Render, Render];

const days = (cn: boolean): Record<string, string> => ({
  Sunday: cn ? "周日" : "週日", Monday: cn ? "周一" : "週一", Tuesday: cn ? "周二" : "週二", Wednesday: cn ? "周三" : "週三",
  Thursday: cn ? "周四" : "週四", Friday: cn ? "周五" : "週五", Saturday: cn ? "周六" : "週六"
});

/** "today 14:02", "yesterday at 09:10", "12 Nov, 14:02". */
export function translateWhen(when: string): string {
  const today = /^today (?:at )?(.+)$/.exec(when);
  if (today) return `今天 ${today[1]}`;
  const yesterday = /^yesterday (?:at )?(.+)$/.exec(when);
  if (yesterday) return `昨天 ${yesterday[1]}`;
  const dated = /^(\d+) ([A-Za-z]{3}),? (?:at )?(.+)$/.exec(when);
  if (dated) {
    const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(dated[2]!) + 1;
    if (month > 0) return `${month}月${dated[1]}日 ${dated[3]}`;
  }
  return when;
}

const unitCN: Record<string, string> = { days: "天", hours: "小时", minutes: "分钟", seconds: "秒" };
const unitTW: Record<string, string> = { days: "天", hours: "小時", minutes: "分鐘", seconds: "秒" };
const zone = (z: string | undefined): string => (z ? `（${z}）` : "");

/** "Read 2 files, ran 1 shell command" (claudeStepSummary). */
export function translateStepSummary(text: string, cn: boolean): string | undefined {
  if (!/^(Thought for|Searched for|Read \d|Listed \d|Called |Ran \d)/.test(text)) return undefined;
  const clauses = text.split(/, (?=(?:thought for|searched for|read \d|listed \d|called |ran \d))/i);
  const out: string[] = [];
  for (const clause of clauses) {
    let m: RegExpExecArray | null;
    if ((m = /^thought for (.+)$/i.exec(clause))) out.push(`思考了 ${m[1]}`);
    else if ((m = /^searched for (\d+) patterns?$/i.exec(clause))) out.push(cn ? `搜索了 ${m[1]} 个模式` : `搜尋了 ${m[1]} 個模式`);
    else if ((m = /^read (\d+) files?$/i.exec(clause))) out.push(cn ? `读取了 ${m[1]} 个文件` : `讀取了 ${m[1]} 個檔案`);
    else if ((m = /^listed (\d+) director(?:y|ies)$/i.exec(clause))) out.push(cn ? `列出了 ${m[1]} 个目录` : `列出了 ${m[1]} 個目錄`);
    else if ((m = /^called (.+?)(?: (\d+) times)?$/i.exec(clause))) out.push(m[2] ? (cn ? `调用 ${m[1]} ${m[2]} 次` : `呼叫 ${m[1]} ${m[2]} 次`) : (cn ? `调用了 ${m[1]}` : `呼叫了 ${m[1]}`));
    else if ((m = /^ran (\d+) shell commands?$/i.exec(clause))) out.push(cn ? `运行了 ${m[1]} 条命令` : `執行了 ${m[1]} 個指令`);
    else return undefined;
  }
  return out.join("，");
}

export const DYNAMIC_RULES: readonly DynamicRule[] = [
  // Project tree, browser panel.
  [/^Show the next ([\d,]+) \(([\d,]+) left\)$/, (_, n, l) => `继续显示 ${n} 项（剩余 ${l} 项）`, (_, n, l) => `繼續顯示 ${n} 項（剩餘 ${l} 項）`],
  [/^The page did not open \((.+)\)\.$/, (_, f) => `页面无法打开（${f}）。`, (_, f) => `頁面無法開啟（${f}）。`],
  [/^Cannot open: (.+)$/, (tr, r) => `无法打开：${tr(r)}`, (tr, r) => `無法開啟：${tr(r)}`],
  // Activity and the sessions view.
  [/^1 step$/, () => "1 个步骤", () => "1 個步驟"],
  [/^(\d+) steps$/, (_, n) => `${n} 个步骤`, (_, n) => `${n} 個步驟`],
  [/^Thought for (.+)$/, (_, d) => `思考了 ${d}`, (_, d) => `思考了 ${d}`],
  [/^Delegated (\d+) tasks?$/, (_, n) => `已委派 ${n} 项任务`, (_, n) => `已委派 ${n} 項工作`],
  [/^Stop requested — waiting for (.+)$/, (tr, x) => `已请求停止，正在等待 ${tr(x)}`, (tr, x) => `已要求停止，正在等待 ${tr(x)}`],
  [/^Answer saved\. Waiting for (.+) to confirm it\.$/, (tr, x) => `回复已保存，等待 ${tr(x)} 确认。`, (tr, x) => `回覆已儲存，等待 ${tr(x)} 確認。`],
  [/^Waiting for (.+) and your decision$/, (tr, x) => `等待 ${tr(x)} 及你的决定`, (tr, x) => `等待 ${tr(x)} 及你的決定`],
  [/^Waiting for (.+)$/, (tr, x) => `等待 ${tr(x)}`, (tr, x) => `等待 ${tr(x)}`],
  [/^Message from “(.+)”$/, (_, x) => `来自“${x}”的消息`, (_, x) => `來自「${x}」的訊息`],
  [/^Message from the main session$/, () => "来自主会话的消息", () => "來自主工作階段的訊息"],
  [/^Message from another session$/, () => "来自其他会话的消息", () => "來自其他工作階段的訊息"],
  // Documents.
  [/^(\d+)\/(\d+) submitted$/, (_, a, b) => `已提交 ${a}/${b}`, (_, a, b) => `已送出 ${a}/${b}`],
  [/^(\d+)\/(\d+) signed$/, (_, a, b) => `已签署 ${a}/${b}`, (_, a, b) => `已簽署 ${a}/${b}`],
  // Plan usage and context.
  [/^(\d+)% used$/, (_, n) => `已用 ${n}%`, (_, n) => `已用 ${n}%`],
  [/^Last (\d+)%, awaiting reset confirmation$/, (_, n) => `上次 ${n}%，等待重置确认`, (_, n) => `上次 ${n}%，等待重設確認`],
  [/^(.+): not used yet$/, (tr, x) => `${tr(x)}：尚未使用`, (tr, x) => `${tr(x)}：尚未使用`],
  [/^Resets (.+)$/, (_, x) => `${x} 重置`, (_, x) => `${x} 重設`],
  [/^(\d+) min ago$/, (_, n) => `${n} 分钟前`, (_, n) => `${n} 分鐘前`],
  [/^(\d+) h ago$/, (_, n) => `${n} 小时前`, (_, n) => `${n} 小時前`],
  [/^(\d+) days? ago$/, (_, n) => `${n} 天前`, (_, n) => `${n} 天前`],
  [/^(\d+)% left \(([^)]+) used \/ ([^)]+) tokens\)$/, (_, p, u, tot) => `剩余 ${p}%（已用 ${u} / 共 ${tot} 个 token）`, (_, p, u, tot) => `剩餘 ${p}%（已用 ${u} / 共 ${tot} 個 token）`],
  [/^~([\d,.]+k?) tokens$/, (_, n) => `约 ${n} 个 token`, (_, n) => `約 ${n} 個 token`],
  [/^Not word for word: (.+)\.$/, (tr, x) => `非逐字内容：${tr(x)}。`, (tr, x) => `非逐字內容：${tr(x)}。`],
  [/^(.+) runs an older program: Settings → Machines → Upgrade runtime\.$/, (_, x) => `${x} 运行的程序版本过旧：请前往「设置 → 机器 → 升级运行时」。`, (_, x) => `${x} 執行的程式版本過舊：請前往「設定 → 機器 → 升級執行環境」。`],
  [/^Not above the chat's mode \((.+)\)\.$/, (tr, x) => `不能高于对话的模式（${tr(x)}）。`, (tr, x) => `不能高於對話的模式（${tr(x)}）。`],
  // Scheduled tasks (describeScriptSchedule).
  [/^Every (\d+) (days|hours|minutes|seconds)$/, (_, n, u) => `每 ${n} ${unitCN[u!]}`, (_, n, u) => `每 ${n} ${unitTW[u!]}`],
  [/^Every day at (\d{2}:\d{2})(?: \((.+)\))?$/, (_, t, z) => `每天 ${t}${zone(z)}`, (_, t, z) => `每天 ${t}${zone(z)}`],
  [/^Weekdays at (\d{2}:\d{2})(?: \((.+)\))?$/, (_, t, z) => `工作日 ${t}${zone(z)}`, (_, t, z) => `平日 ${t}${zone(z)}`],
  [/^Weekends at (\d{2}:\d{2})(?: \((.+)\))?$/, (_, t, z) => `周末 ${t}${zone(z)}`, (_, t, z) => `週末 ${t}${zone(z)}`],
  [/^((?:(?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day(?:, )?)+) at (\d{2}:\d{2})(?: \((.+)\))?$/,
    (_, d, t, z) => `${d!.split(", ").map((x) => days(true)[x] ?? x).join("、")} ${t}${zone(z)}`,
    (_, d, t, z) => `${d!.split(", ").map((x) => days(false)[x] ?? x).join("、")} ${t}${zone(z)}`],
  [/^Cron "(.+)"(?: \((.+)\))?$/, (_, e, z) => `Cron 表达式 "${e}"${zone(z)}`, (_, e, z) => `Cron 運算式 "${e}"${zone(z)}`],
  [/^Every day \((.+)\)$/, (_, z) => `每天${zone(z)}`, (_, z) => `每天${zone(z)}`],
  // Alerts (urgentAlertSettings).
  [/^The last test call failed: (.+)$/, (_, e) => `上次测试呼叫失败：${e}`, (_, e) => `上次測試來電失敗：${e}`],
  [/^(.+) Calls still work\.$/, (_, e) => `${e} 电话呼叫仍可正常使用。`, (_, e) => `${e} 電話來電仍可正常使用。`],
  [/^(.+) Telegram still works\.$/, (_, e) => `${e} Telegram 仍可正常使用。`, (_, e) => `${e} Telegram 仍可正常使用。`],
  [/^The first call comes (\d+) min after an alert\. Connect Telegram to get the message at once\.$/, (_, n) => `首次呼叫将在提醒发出 ${n} 分钟后拨出。连接 Telegram 可立即收到消息。`, (_, n) => `首次來電將於警示發出 ${n} 分鐘後撥出。連結 Telegram 可立即收到訊息。`],
  [/^Calling (.+)… Press 1 after the message\.$/, (_, x) => `正在呼叫 ${x}… 请在语音播报后按 1。`, (_, x) => `正在撥打給 ${x}… 請在語音播放後按 1。`],
  [/^1 pressed at (.+)\. Calls work\.$/, (_, x) => `已于 ${x} 按下 1，电话呼叫可正常使用。`, (_, x) => `已於 ${x} 按下 1，電話來電可正常使用。`],
  [/^Answered at (.+), but calls now ask for 1\. Call again\?$/, (_, x) => `已于 ${x} 接听，但现在呼叫需要按 1 确认。是否再次呼叫？`, (_, x) => `已於 ${x} 接聽，但現在來電需要按 1 確認。是否再次撥打？`],
  [/^The call didn't go through: (.+) Call again\?$/, (_, e) => `呼叫未能接通：${e} 是否再次呼叫？`, (_, e) => `來電未能接通：${e} 是否再次撥打？`],
  [/^Tested (.+) · Got it pressed$/, (_, w) => `已于 ${translateWhen(w!)} 测试 · 已按下“收到”`, (_, w) => `已於 ${translateWhen(w!)} 測試 · 已按下「收到」`],
  [/^Test message sent (.+) · press Got it on it$/, (_, w) => `测试消息已于 ${translateWhen(w!)} 发送 · 请在消息上按“收到”`, (_, w) => `測試訊息已於 ${translateWhen(w!)} 傳送 · 請在訊息上按「收到」`],
  [/^Tested (.+) · 1 pressed$/, (_, w) => `已于 ${translateWhen(w!)} 测试 · 已按下 1`, (_, w) => `已於 ${translateWhen(w!)} 測試 · 已按下 1`],
  [/^Tested (.+) by answering · calls now ask for 1, so test again$/, (_, w) => `已于 ${translateWhen(w!)} 接听测试 · 现在呼叫需要按 1，请重新测试`, (_, w) => `已於 ${translateWhen(w!)} 接聽測試 · 現在來電需要按 1，請重新測試`],
  [/^Test (.+): its result never came\. Call again$/, (_, w) => `${translateWhen(w!)} 的测试未返回结果，请再次呼叫`, (_, w) => `${translateWhen(w!)} 的測試未傳回結果，請再次撥打`],
  [/^Test (.+): answered, but 1 wasn't pressed$/, (_, w) => `${translateWhen(w!)} 的测试：已接听，但未按 1`, (_, w) => `${translateWhen(w!)} 的測試：已接聽，但未按 1`],
  [/^Test (.+): no answer$/, (_, w) => `${translateWhen(w!)} 的测试：无人接听`, (_, w) => `${translateWhen(w!)} 的測試：無人接聽`],
  [/^Test (.+): the line was busy$/, (_, w) => `${translateWhen(w!)} 的测试：线路忙`, (_, w) => `${translateWhen(w!)} 的測試：線路忙碌`],
  [/^Test (.+) failed(?:: (.+))?$/, (_, w, e) => `${translateWhen(w!)} 的测试失败${e ? `：${e}` : ""}`, (_, w, e) => `${translateWhen(w!)} 的測試失敗${e ? `：${e}` : ""}`],
  // Machines.
  [/^Remove “(.+)”\?$/, (_, x) => `确定移除“${x}”？`, (_, x) => `確定移除「${x}」？`],
  [/^Confirm the start of “(.+)”\?$/, (_, x) => `确认启动“${x}”？`, (_, x) => `確認啟動「${x}」？`],
  [/^“(.+)” is waiting for start confirmation$/, (_, x) => `“${x}”正在等待启动确认`, (_, x) => `「${x}」正在等待啟動確認`],
  [/^Last connected to the server (.+)$/, (_, w) => `上次连接服务器：${translateWhen(w!)}`, (_, w) => `上次連線伺服器：${translateWhen(w!)}`],
  [/^Requested at (.+) from (.+)$/, (_, t, a) => `${t} 由 ${a} 发起请求`, (_, t, a) => `${t} 由 ${a} 發出請求`],
  [/^(today|yesterday) (?:at )?(\d{1,2}:\d{2})$/, (_, d, t) => `${d === "today" ? "今天" : "昨天"} ${t}`, (_, d, t) => `${d === "today" ? "今天" : "昨天"} ${t}`],
  [/^(\d+) items? stayed: (.+)\.$/, (tr, n, r) => `${n} 项保留：${r!.split("; ").map(tr).join("；")}。`, (tr, n, r) => `${n} 項保留：${r!.split("; ").map(tr).join("；")}。`],
  [/^(\d+) items? could not be removed: (.+)\.$/, (tr, n, r) => `${n} 项无法移除：${r!.split("; ").map(tr).join("；")}。`, (tr, n, r) => `${n} 項無法移除：${r!.split("; ").map(tr).join("；")}。`],
  [/^Needs about (.+) free on the machine while copying · (.+) free there\.$/, (_, a, b) => `复制期间机器需约 ${a} 可用空间 · 当前可用 ${b}。`, (_, a, b) => `複製期間機器需約 ${a} 可用空間 · 目前可用 ${b}。`],
  [/^Needs about (.+) free on the machine while copying\.$/, (_, a) => `复制期间机器需约 ${a} 可用空间。`, (_, a) => `複製期間機器需約 ${a} 可用空間。`],
  [/^Not enough room on the machine: these need about (.+) while copying and it has (.+) free\. Remove a project to go on\.$/, (_, a, b) => `机器空间不足：复制这些项目约需 ${a}，当前仅剩 ${b}。请移除一个项目后继续。`, (_, a, b) => `機器空間不足：複製這些專案約需 ${a}，目前僅剩 ${b}。請移除一個專案後繼續。`],
  [/^Runtime update to (.+) waits for the machine to be idle; a member started work while the update was being staged\.$/, (_, v) => `运行时更新至 ${v} 需等待机器空闲：更新准备期间有成员开始了工作。`, (_, v) => `執行環境更新至 ${v} 需等待機器閒置：更新準備期間有成員開始了工作。`],
  [/^Runtime update to (.+) pending; it starts when the machine is connected and idle\.$/, (_, v) => `运行时更新至 ${v} 待执行，将在机器连接且空闲时开始。`, (_, v) => `執行環境更新至 ${v} 待執行，將於機器連線且閒置時開始。`],
  [/^Runtime (update|setup) failed: (.+)$/, (_, k, e) => `运行时${k === "update" ? "更新" : "安装"}失败：${e}`, (_, k, e) => `執行環境${k === "update" ? "更新" : "安裝"}失敗：${e}`],
  [/^The sign-in finished, but (.+) on the machine says it is not signed in\.$/, (_, x) => `登录流程已完成，但机器上的 ${x} 显示尚未登录。`, (_, x) => `登入流程已完成，但機器上的 ${x} 顯示尚未登入。`],
  [/^Copying the project to the cloud · (\d+)%$/, (_, n) => `正在将项目复制到云端 · ${n}%`, (_, n) => `正在將專案複製到雲端 · ${n}%`],
  [/^Worker terminated with (\d+) cleanup warning\(s\)\.$/, (_, n) => `工作实例已终止，清理时产生 ${n} 条警告。`, (_, n) => `工作執行個體已終止，清理時產生 ${n} 則警告。`],
  // Validation messages.
  [/^([A-Za-z0-9_]+) is managed by AccordAgents or the operating system and cannot be configured manually\.$/, (_, n) => `${n} 由 AccordAgents 或操作系统管理，无法手动配置。`, (_, n) => `${n} 由 AccordAgents 或作業系統管理，無法手動設定。`],
  [/^(.+) is offline\.$/, (_, x) => `${x} 处于离线状态。`, (_, x) => `${x} 處於離線狀態。`],
  [/^(.+) is not available through (.+)\.$/, (_, a, b) => `${a} 无法通过 ${b} 使用。`, (_, a, b) => `${a} 無法透過 ${b} 使用。`]
];
