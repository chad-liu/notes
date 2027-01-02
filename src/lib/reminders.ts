// 提醒的時間計算（伺服器與瀏覽器共用）。一律以台北時間（UTC+8，沒有日光節約）計算與顯示。

export type Reminder = { note_id: string; remind_at: string; done_at: string | null };
export type ActiveReminder = { note_id: string; remind_at: string; title: string; type: string };

const OFFSET = 8 * 3600_000;
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** 台北時間的年月日時分與星期（0 = 週日） */
function parts(ms: number) {
  const d = new Date(ms + OFFSET);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    min: d.getUTCMinutes(),
    wd: d.getUTCDay(),
  };
}

/** 台北時間的某日某時 → 時間戳（日期可以超出當月，會自動進位） */
function at(y: number, m: number, d: number, h: number, min = 0) {
  return Date.UTC(y, m - 1, d, h, min) - OFFSET;
}

const pad = (n: number) => String(n).padStart(2, "0");

export type Preset = { label: string; at: string };

/** 快速選項：1 小時後、今晚 8 點（還來得及才顯示）、明天早上、下週一早上 */
export function reminderPresets(now = Date.now()): Preset[] {
  const p = parts(now);
  const list: Preset[] = [];
  // 1 小時後，取整到 5 分鐘
  const hour = Math.ceil((now + 3600_000) / 300_000) * 300_000;
  list.push({ label: "1 小時後", at: new Date(hour).toISOString() });
  if (p.h < 19) list.push({ label: "今晚 20:00", at: new Date(at(p.y, p.m, p.d, 20)).toISOString() });
  list.push({ label: "明天 09:00", at: new Date(at(p.y, p.m, p.d + 1, 9)).toISOString() });
  const toMonday = (8 - p.wd) % 7 || 7;
  list.push({ label: `下週一 09:00`, at: new Date(at(p.y, p.m, p.d + toMonday, 9)).toISOString() });
  return list;
}

/** 延後的選項 */
export function snoozePresets(now = Date.now()): Preset[] {
  const p = parts(now);
  return [
    { label: "10 分鐘", at: new Date(now + 600_000).toISOString() },
    { label: "1 小時", at: new Date(now + 3600_000).toISOString() },
    { label: "明天 09:00", at: new Date(at(p.y, p.m, p.d + 1, 9)).toISOString() },
  ];
}

/** ISO → <input type="datetime-local"> 的值（台北時間） */
export function toLocalInput(iso: string) {
  const p = parts(new Date(iso).getTime());
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.min)}`;
}

/** <input type="datetime-local"> 的值（當作台北時間）→ ISO；格式不對回傳 null */
export function fromLocalInput(value: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, min] = m.slice(1).map(Number);
  const ms = at(y, mo, d, h, min);
  const back = parts(ms);
  // 擋掉 2/30、25:00 這類不存在的時間
  if (back.y !== y || back.m !== mo || back.d !== d || back.h !== h || back.min !== min) return null;
  return new Date(ms).toISOString();
}

/** 顯示用：「今天 20:00」「明天 09:00」「昨天 …」「1/5（一）09:00」，不同年加上年份 */
export function formatReminder(iso: string, now: number) {
  const t = parts(new Date(iso).getTime());
  const n = parts(now);
  const dayDiff = Math.round((Date.UTC(t.y, t.m - 1, t.d) - Date.UTC(n.y, n.m - 1, n.d)) / 86400_000);
  const time = `${pad(t.h)}:${pad(t.min)}`;
  if (dayDiff === 0) return `今天 ${time}`;
  if (dayDiff === 1) return `明天 ${time}`;
  if (dayDiff === -1) return `昨天 ${time}`;
  const date = `${t.m}/${t.d}（${WEEKDAYS[t.wd]}）`;
  return `${t.y !== n.y ? `${t.y}/` : ""}${date}${time}`;
}

/** 提醒列表分組用：過期、今天、之後 */
export function reminderGroup(iso: string, now: number): "overdue" | "today" | "later" {
  const ms = new Date(iso).getTime();
  if (ms <= now) return "overdue";
  const n = parts(now);
  return ms < at(n.y, n.m, n.d + 1, 0) ? "today" : "later";
}

export const isOverdue = (iso: string, now: number) => new Date(iso).getTime() <= now;
