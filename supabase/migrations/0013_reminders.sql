-- 0013 提醒：每則筆記最多一個提醒。
-- 放在獨立的表，設定提醒不會改到筆記的「最後修改時間」，也不會產生版本紀錄。
-- 筆記在垃圾桶裡時，notes 的 RLS 讀不到它，所以列表用 inner join 自然會排除；永久刪除時一併刪除。
-- 可以重複執行。

create table if not exists public.note_reminders (
  note_id uuid primary key references public.notes (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  remind_at timestamptz not null,
  -- 按下「完成」的時間；null 表示還沒完成
  done_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists note_reminders_pending_idx
  on public.note_reminders (user_id, remind_at) where done_at is null;

alter table public.note_reminders enable row level security;
drop policy if exists "own note reminders" on public.note_reminders;
create policy "own note reminders" on public.note_reminders
  for all to authenticated
  using ((select auth.uid()) = user_id)
  -- 只能替自己的筆記（而且不在垃圾桶裡）設定提醒
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.notes n where n.id = note_id and n.user_id = (select auth.uid()))
  );
revoke all on public.note_reminders from anon;
grant select, insert, update, delete on public.note_reminders to authenticated;

notify pgrst, 'reload schema';
