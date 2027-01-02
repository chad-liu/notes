import type { Metadata } from "next";
import { loadReminderPage } from "@/lib/reminders-server";
import { requireUser } from "@/lib/supabase/server";
import NotificationPermission from "@/components/notification-permission";
import ReminderList from "@/components/reminder-list";

export const metadata: Metadata = { title: "提醒" };

export default async function RemindersPage() {
  const { supabase } = await requireUser();
  const { reminders, done, now } = await loadReminderPage(supabase);

  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <h1 className="mb-1 text-2xl font-bold">⏰ 提醒</h1>
      <p className="mb-3 text-sm text-stone-500">
        在筆記上方按「⏰ 提醒」設定時間。時間到了，App 開著時會在畫面角落跳出提醒。
      </p>
      <div className="mb-6">
        <NotificationPermission />
      </div>
      <ReminderList reminders={reminders} done={done} serverNow={now} />
    </div>
  );
}
