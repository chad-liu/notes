-- 筆記連接器可寫入：讓 Claude 新增筆記、在筆記或日誌後面補充內容（不能刪除、不能覆蓋）
-- 需要先執行 0011（以及它需要的 0003、0006、0007、0008）
-- 在 Supabase Dashboard → SQL Editor 貼上執行，或使用 `supabase db push`
--
-- 每個連接器網址各自決定能不能寫入（預設不能），使用者可以隨時在 App 裡切換。

alter table public.mcp_tokens add column if not exists can_write boolean not null default false;

-- 用戶端只能改自己金鑰的 can_write（其他欄位仍然不能改）
drop policy if exists "own mcp tokens: update" on public.mcp_tokens;
create policy "own mcp tokens: update" on public.mcp_tokens
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
grant update (can_write) on public.mcp_tokens to authenticated;

-- 金鑰的權限：'write'、'read'，無效就是 null（連接器用來決定要列出哪些工具）
create or replace function public.mcp_token_access(p_token_hash text)
returns text
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_user(p_token_hash);
begin
  if uid is null then
    return null;
  end if;
  return case when (select can_write from public.mcp_tokens where token_hash = p_token_hash) then 'write' else 'read' end;
end;
$$;

-- 可寫入的金鑰 → 使用者；唯讀或無效回傳 null。只給下面的函式用。
create or replace function public.mcp_token_writer(p_token_hash text)
returns uuid
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_user(p_token_hash);
begin
  if uid is null or not exists (select 1 from public.mcp_tokens where token_hash = p_token_hash and can_write) then
    return null;
  end if;
  return uid;
end;
$$;

-- 標籤整理：去空白、去重複、最多 20 個、每個最多 50 字
create or replace function public.mcp_clean_tags(p_tags text[])
returns text[]
language sql immutable
set search_path = ''
as $$
  select coalesce(array_agg(t order by first_pos), '{}')
  from (
    select left(btrim(tag), 50) as t, min(pos) as first_pos
    from unnest(coalesce(p_tags, '{}')) with ordinality as u(tag, pos)
    where btrim(tag) <> ''
    group by left(btrim(tag), 50)
    order by min(pos)
    limit 20
  ) x
$$;

-- 新增筆記（筆記或速記）。筆記本用名稱找（不分大小寫），沒有就建立。
create or replace function public.mcp_create_note(
  p_token_hash text,
  p_title text,
  p_content text,
  p_tags text[] default '{}',
  p_notebook text default null,
  p_type text default 'note'
)
returns table (id uuid, title text)
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_writer(p_token_hash);
  nb_id uuid;
  nb_name text := left(btrim(coalesce(p_notebook, '')), 100);
begin
  if uid is null then
    return;
  end if;
  if nb_name <> '' then
    select nb.id into nb_id from public.notebooks nb where nb.user_id = uid and lower(nb.name) = lower(nb_name) limit 1;
    if nb_id is null then
      insert into public.notebooks (user_id, name) values (uid, nb_name) returning notebooks.id into nb_id;
    end if;
  end if;
  return query
    insert into public.notes (user_id, type, title, content, tags, notebook_id)
    values (
      uid,
      case when p_type = 'quick' then 'quick' else 'note' end,
      left(btrim(coalesce(p_title, '')), 500),
      left(coalesce(p_content, ''), 200000),
      public.mcp_clean_tags(p_tags),
      nb_id
    )
    returning notes.id, notes.title;
end;
$$;

-- 在筆記最後面加上內容（空一行接在後面）。垃圾桶裡的筆記不能改。
create or replace function public.mcp_append_note(p_token_hash text, p_id uuid, p_text text)
returns table (id uuid, title text)
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_writer(p_token_hash);
  addition text := btrim(left(coalesce(p_text, ''), 100000), E' \t\r\n');
begin
  if uid is null or addition = '' then
    return;
  end if;
  return query
    update public.notes n
       set content = case when btrim(n.content) = '' then addition
                          else rtrim(n.content, E' \t\r\n') || E'\n\n' || addition end
     where n.id = p_id and n.user_id = uid and n.deleted_at is null
    returning n.id, n.title;
end;
$$;

-- 在某一天的日誌後面加上內容；那天還沒有日誌就建立（標題跟 App 一樣是「YYYY-MM-DD 日誌」）
create or replace function public.mcp_append_journal(p_token_hash text, p_date date, p_text text)
returns table (id uuid, title text, created boolean)
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_writer(p_token_hash);
  addition text := btrim(left(coalesce(p_text, ''), 100000), E' \t\r\n');
  jid uuid;
begin
  if uid is null or p_date is null or addition = '' then
    return;
  end if;
  select n.id into jid from public.notes n
   where n.user_id = uid and n.type = 'journal' and n.journal_date = p_date and n.deleted_at is null;
  if jid is null then
    return query
      insert into public.notes (user_id, type, title, content, journal_date)
      values (uid, 'journal', to_char(p_date, 'YYYY-MM-DD') || ' 日誌', addition, p_date)
      returning notes.id, notes.title, true;
  else
    return query
      update public.notes n
         set content = case when btrim(n.content) = '' then addition
                            else rtrim(n.content, E' \t\r\n') || E'\n\n' || addition end
       where n.id = jid
      returning n.id, n.title, false;
  end if;
end;
$$;

revoke execute on function public.mcp_token_writer(text) from public, anon, authenticated;
revoke execute on function public.mcp_token_access(text) from public;
revoke execute on function public.mcp_create_note(text, text, text, text[], text, text) from public;
revoke execute on function public.mcp_append_note(text, uuid, text) from public;
revoke execute on function public.mcp_append_journal(text, date, text) from public;
grant execute on function public.mcp_token_access(text) to anon, authenticated;
grant execute on function public.mcp_create_note(text, text, text, text[], text, text) to anon, authenticated;
grant execute on function public.mcp_append_note(text, uuid, text) to anon, authenticated;
grant execute on function public.mcp_append_journal(text, date, text) to anon, authenticated;

notify pgrst, 'reload schema';
