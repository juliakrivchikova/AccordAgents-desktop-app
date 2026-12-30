import type { ResolvedLocale } from "../language";
import { DYNAMIC_RULES, translateStepSummary } from "./patternsDynamic";

interface PatternRule {
  pattern: RegExp;
  zhCN: (...groups: string[]) => string;
  zhTW: (...groups: string[]) => string;
}

export function translateByPattern(
  source: string,
  locale: Exclude<ResolvedLocale, "en">,
  lookup: (text: string) => string
): string | undefined {
  for (const rule of PATTERN_RULES) {
    const match = rule.pattern.exec(source);
    if (!match) continue;
    const args = match.slice(1).map((item) => item ?? "");
    return locale === "zh-CN" ? rule.zhCN(...args) : rule.zhTW(...args);
  }
  for (const [pattern, zhCN, zhTW] of DYNAMIC_RULES) {
    const match = pattern.exec(source);
    if (!match) continue;
    const args = match.slice(1).map((item) => item ?? "");
    return (locale === "zh-CN" ? zhCN : zhTW)(lookup, ...args);
  }
  const steps = translateStepSummary(source, locale === "zh-CN");
  if (steps !== undefined) return steps;
  if (source.includes(" · ")) {
    const parts = source.split(" · ");
    let changed = false;
    const mapped = parts.map((part) => {
      const next = lookup(part);
      if (next !== part) changed = true;
      return next;
    });
    if (changed) return mapped.join(" · ");
  }
  return undefined;
}

const PATTERN_RULES: readonly PatternRule[] = [
  {
    pattern: /^now$/,
    zhCN: () => "刚刚",
    zhTW: () => "剛剛"
  },
  {
    pattern: /^(\d+)s$/,
    zhCN: (n) => `${n}秒`,
    zhTW: (n) => `${n}秒`
  },
  {
    pattern: /^(\d+)m$/,
    zhCN: (n) => `${n}分钟`,
    zhTW: (n) => `${n}分鐘`
  },
  {
    pattern: /^(\d+)h$/,
    zhCN: (n) => `${n}小时`,
    zhTW: (n) => `${n}小時`
  },
  {
    pattern: /^(\d+)d$/,
    zhCN: (n) => `${n}天`,
    zhTW: (n) => `${n}天`
  },
  {
    pattern: /^(\d+)w$/,
    zhCN: (n) => `${n}周`,
    zhTW: (n) => `${n}週`
  },
  {
    pattern: /^(\d+)mo$/,
    zhCN: (n) => `${n}个月`,
    zhTW: (n) => `${n}個月`
  },
  {
    pattern: /^(\d+)y$/,
    zhCN: (n) => `${n}年`,
    zhTW: (n) => `${n}年`
  },
  {
    pattern: /^(\d+)m (\d+)s$/,
    zhCN: (m, s) => `${m}分${s}秒`,
    zhTW: (m, s) => `${m}分${s}秒`
  },
  {
    pattern: /^(\d+)h (\d+)m$/,
    zhCN: (h, m) => `${h}小时${m}分`,
    zhTW: (h, m) => `${h}小時${m}分`
  },
  {
    pattern: /^(\d+) of (\d+) ready$/,
    zhCN: (ready, total) => `已就绪 ${ready} / ${total}`,
    zhTW: (ready, total) => `已就緒 ${ready} / ${total}`
  },
  {
    pattern: /^Show (\d+) more$/,
    zhCN: (count) => `展开其余 ${count} 项`,
    zhTW: (count) => `顯示另外 ${count} 項`
  },
  {
    pattern: /^(\d+) selected$/,
    zhCN: (count) => `已选 ${count} 项`,
    zhTW: (count) => `已選取 ${count} 項`
  },
  {
    pattern: /^Open in (.+) \(not found\)$/,
    zhCN: (app) => `在 ${app} 中打开（未找到）`,
    zhTW: (app) => `在 ${app} 中開啟（找不到）`
  },
  {
    pattern: /^Open in (.+)$/,
    zhCN: (app) => app === "side panel" ? "在侧边面板中打开" : app === "terminal" ? "在终端中打开" : app === "chat" ? "在对话中打开" : `在 ${app} 中打开`,
    zhTW: (app) => app === "side panel" ? "在側邊面板中開啟" : app === "terminal" ? "在終端機中開啟" : app === "chat" ? "在對話中開啟" : `在 ${app} 中開啟`
  },
  {
    pattern: /^Clear (.+)$/,
    zhCN: (what) => `清除 ${what}`,
    zhTW: (what) => `清除 ${what}`
  },
  {
    pattern: /^New chat in (.+)$/,
    zhCN: (project) => `在 ${project} 中新建对话`,
    zhTW: (project) => `在 ${project} 中新增對話`
  },
  {
    pattern: /^(.+) folder$/,
    zhCN: (name) => `${name} 文件夹菜单`,
    zhTW: (name) => `${name} 資料夾選單`
  },
  {
    pattern: /^Update to (.+) \(restarts AccordAgents\)$/,
    zhCN: (ver) => `更新至 ${ver}（将重启 AccordAgents）`,
    zhTW: (ver) => `更新至 ${ver}（將重新啟動 AccordAgents）`
  },
  {
    pattern: /^“(.+)” and its saved messages will be permanently deleted\. This cannot be undone\.$/,
    zhCN: (title) => `“${title}”及其保存的消息将被永久删除，此操作无法撤销。`,
    zhTW: (title) => `「${title}」及其儲存的訊息將被永久刪除，此操作無法復原。`
  },
  {
    pattern: /^(.+) is not an allowed address$/,
    zhCN: (addr) => `${addr} 不在允许访问的地址列表中`,
    zhTW: (addr) => `${addr} 不在允許存取的位址清單中`
  },
  {
    pattern: /^Use (\d+) to ([\d,]+) hours\.$/,
    zhCN: (min, max) => `请输入 ${min} 到 ${max} 之间的小时数。`,
    zhTW: (min, max) => `請輸入 ${min} 到 ${max} 之間的小時數。`
  },
  {
    pattern: /^Use (\d+) to ([\d,]+) messages\.$/,
    zhCN: (min, max) => `请输入 ${min} 到 ${max} 之间的消息条数。`,
    zhTW: (min, max) => `請輸入 ${min} 到 ${max} 之間的訊息則數。`
  },
  {
    pattern: /^Use (\d+) to ([\d,]+) levels\.$/,
    zhCN: (min, max) => `请输入 ${min} 到 ${max} 之间的层数。`,
    zhTW: (min, max) => `請輸入 ${min} 到 ${max} 之間的層數。`
  },
  {
    pattern: /^Use (\d+) to ([\d,]+) runs\.$/,
    zhCN: (min, max) => `请输入 ${min} 到 ${max} 之间的次数。`,
    zhTW: (min, max) => `請輸入 ${min} 到 ${max} 之間的次數。`
  },
  {
    pattern: /^Use ([\d,]+) to ([\d,]+) characters\.$/,
    zhCN: (min, max) => `请输入 ${min} 到 ${max} 之间的字符数。`,
    zhTW: (min, max) => `請輸入 ${min} 到 ${max} 之間的字元數。`
  },
  {
    pattern: /^Low contrast \(([\d.]+):1, recommended 4\.5:1 or higher\)$/,
    zhCN: (ratio) => `对比度较低（${ratio}:1，建议达到 4.5:1 或更高）`,
    zhTW: (ratio) => `對比度偏低（${ratio}:1，建議達 4.5:1 以上）`
  },
  {
    pattern: /^Is (.+) still in use\?$/,
    zhCN: (name) => `${name} 是否仍在使用？`,
    zhTW: (name) => `${name} 是否仍在使用？`
  },
  {
    pattern: /^(.+), and (\d+) more (is|are) still running in the terminal\. Quitting stops (it|them)\.$/,
    zhCN: (names, more) => `${names} 等 ${more} 个命令仍在终端中运行，退出应用将终止这些命令。`,
    zhTW: (names, more) => `${names} 與另外 ${more} 個指令仍在終端機中執行，結束應用程式將中止這些指令。`
  },
  {
    pattern: /^(.+) and (\d+) more are still running in the terminal\. Quitting stops them\.$/,
    zhCN: (names, more) => `${names} 及另外 ${more} 个命令仍在终端中运行，退出应用将终止这些命令。`,
    zhTW: (names, more) => `${names} 及另外 ${more} 個指令仍在終端機中執行，結束應用程式將中止這些指令。`
  },
  {
    pattern: /^(.+) (is|are) still running in the terminal\. Quitting stops (it|them)\.$/,
    zhCN: (names) => `${names} 仍在终端中运行，退出应用将终止其运行。`,
    zhTW: (names) => `${names} 仍在終端機中執行，結束應用程式將中止其執行。`
  },
  {
    pattern: /^(.+) has no API key\. Add one under Local CLI setup in Settings\.$/,
    zhCN: (host) => `${host} 未配置 API 密钥，请在「设置 → 本地 CLI 配置」中添加。`,
    zhTW: (host) => `${host} 未設定 API 金鑰，請至「設定 → 本機 CLI 設定」中新增。`
  },
  {
    pattern: /^(.+) is not ready\.$/,
    zhCN: (name) => `${name} 尚未就绪。`,
    zhTW: (name) => `${name} 尚未就緒。`
  },
  {
    pattern: /^The server could not be updated(?:: (.+))?\. AccordAgents will try again later\.$/,
    zhCN: (reason) => `服务器更新失败${reason ? `：${reason}` : ""}。AccordAgents 将在稍后重试。`,
    zhTW: (reason) => `伺服器更新失敗${reason ? `：${reason}` : ""}。AccordAgents 將於稍後重試。`
  }
];
