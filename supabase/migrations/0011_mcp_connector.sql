-- 筆記連接器：讓 Claude（MCP 自訂連接器）用個人專屬網址唯讀地搜尋、讀取自己的筆記
-- 需要先執行 0003、0006、0008
-- 在 Supabase Dashboard → SQL Editor 貼上執行，或使用 `supabase db push`
--
-- 連接器網址裡帶一把隨機金鑰（只在建立時顯示一次），資料庫只存它的 SHA-256。
-- 連接器的請求沒有登入 session，所以下面的 mcp_* 函式開放給 anon 呼叫：
-- 每個函式都先用金鑰找出使用者，找不到就什麼都不回傳，而且只能讀、不能改。

create table if not exists public.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists mcp_tokens_user_idx on public.mcp_tokens (user_id, created_at desc);

-- 用戶端可以列出、建立（只存雜湊）、撤銷自己的金鑰；不能修改
alter table public.mcp_tokens enable row level security;
drop policy if exists "own mcp tokens: select" on public.mcp_tokens;
drop policy if exists "own mcp tokens: insert" on public.mcp_tokens;
drop policy if exists "own mcp tokens: delete" on public.mcp_tokens;
create policy "own mcp tokens: select" on public.mcp_tokens
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "own mcp tokens: insert" on public.mcp_tokens
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own mcp tokens: delete" on public.mcp_tokens
  for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.mcp_tokens from anon;
revoke update on public.mcp_tokens from authenticated;
grant select, insert, delete on public.mcp_tokens to authenticated;

-- 金鑰雜湊 → 使用者（順便記錄最後使用時間，最多每分鐘寫一次）。只給下面的 mcp_* 函式用。
create or replace function public.mcp_token_user(p_token_hash text)
returns uuid
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  t public.mcp_tokens;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  select * into t from public.mcp_tokens where token_hash = p_token_hash;
  if not found then
    return null;
  end if;
  if t.last_used_at is null or t.last_used_at < now() - interval '1 minute' then
    update public.mcp_tokens set last_used_at = now() where id = t.id;
  end if;
  return t.user_id;
end;
$$;

-- 金鑰是否有效（連接器連線時先檢查）
create or replace function public.mcp_check(p_token_hash text)
returns boolean
language sql volatile
security definer
set search_path = ''
as $$
  select public.mcp_token_user(p_token_hash) is not null
$$;

-- 搜尋：沿用 search_notes（相關度排序、摘要）。在這次交易內把身分設成金鑰的主人，
-- search_notes 裡的 auth.uid() 就會是這個使用者（也會排除垃圾桶裡的筆記）。
create or replace function public.mcp_search_notes(
  p_token_hash text,
  terms text[],
  excluded text[] default '{}',
  p_tags text[] default '{}',
  p_type text default null,
  p_limit int default 20
)
returns table (
  id uuid,
  type text,
  title text,
  tags text[],
  pinned boolean,
  updated_at timestamptz,
  snippet text,
  score real,
  total bigint
)
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_user(p_token_hash);
  old_sub text := current_setting('request.jwt.claim.sub', true);
  old_claims text := current_setting('request.jwt.claims', true);
begin
  if uid is null then
    return;
  end if;
  perform set_config('request.jwt.claim.sub', uid::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  return query
    select * from public.search_notes(
      coalesce(terms, '{}'), coalesce(excluded, '{}'), p_type, null,
      coalesce(p_tags, '{}'), false, least(greatest(coalesce(p_limit, 20), 1), 50));
  -- 查完就換回原本的身分
  perform set_config('request.jwt.claim.sub', coalesce(old_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(old_claims, ''), true);
end;
$$;

-- 讀取筆記全文（一次最多 10 則）
create or replace function public.mcp_get_notes(p_token_hash text, p_ids uuid[])
returns table (
  id uuid,
  type text,
  title text,
  content text,
  tags text[],
  notebook text,
  journal_date date,
  source_url text,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_user(p_token_hash);
begin
  if uid is null then
    return;
  end if;
  return query
    select n.id, n.type, n.title, n.content, n.tags, nb.name, n.journal_date, n.source_url, n.created_at, n.updated_at
    from public.notes n
    left join public.notebooks nb on nb.id = n.notebook_id
    where n.user_id = uid
      and n.deleted_at is null
      and n.id = any ((coalesce(p_ids, '{}'::uuid[]))[1:10])
    order by n.updated_at desc;
end;
$$;

-- 列出筆記（最近修改的在前），可依類型、標籤、筆記本名稱篩選
create or replace function public.mcp_list_notes(
  p_token_hash text,
  p_type text default null,
  p_tag text default null,
  p_notebook text default null,
  p_limit int default 20,
  p_offset int default 0
)
returns table (
  id uuid,
  type text,
  title text,
  tags text[],
  notebook text,
  journal_date date,
  updated_at timestamptz,
  excerpt text
)
language plpgsql volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := public.mcp_token_user(p_token_hash);
begin
  if uid is null then
    return;
  end if;
  return query
    select n.id, n.type, n.title, n.tags, nb.name, n.journal_date, n.updated_at,
           left(regexp_replace(public.markdown_plain(n.content), '\s+', ' ', 'g'), 160)
    from public.notes n
    left join public.notebooks nb on nb.id = n.notebook_id
    where n.user_id = uid
      and n.deleted_at is null
      and (p_type is null or n.type = p_type)
      and (p_tag is null or n.tags @> array[p_tag])
      and (p_notebook is null or lower(nb.name) = lower(btrim(p_notebook)))
    order by n.pinned desc, n.updated_at desc
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

-- 概覽：各類型筆記數、筆記本、常用標籤
create or replace function public.mcp_overview(p_token_hash text)
returns json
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
  return json_build_object(
    'types', (
      select coalesce(json_object_agg(type, c), '{}'::json)
      from (select type, count(*) as c from public.notes
            where user_id = uid and deleted_at is null group by type) t),
    'notebooks', (
      select coalesce(json_agg(json_build_object('name', nb.name, 'count', c) order by nb.name), '[]'::json)
      from public.notebooks nb
      cross join lateral (select count(*) as c from public.notes n
                          where n.notebook_id = nb.id and n.deleted_at is null) x
      where nb.user_id = uid),
    'tags', (
      select coalesce(json_agg(json_build_object('tag', tag, 'count', c) order by c desc, tag), '[]'::json)
      from (select tg as tag, count(*) as c
            from public.notes n, unnest(n.tags) as tg
            where n.user_id = uid and n.deleted_at is null
            group by tg order by count(*) desc, tg limit 100) t)
  );
end;
$$;

revoke execute on function public.mcp_token_user(text) from public, anon, authenticated;
revoke execute on function public.mcp_check(text) from public;
revoke execute on function public.mcp_search_notes(text, text[], text[], text[], text, int) from public;
revoke execute on function public.mcp_get_notes(text, uuid[]) from public;
revoke execute on function public.mcp_list_notes(text, text, text, text, int, int) from public;
revoke execute on function public.mcp_overview(text) from public;
grant execute on function public.mcp_check(text) to anon, authenticated;
grant execute on function public.mcp_search_notes(text, text[], text[], text[], text, int) to anon, authenticated;
grant execute on function public.mcp_get_notes(text, uuid[]) to anon, authenticated;
grant execute on function public.mcp_list_notes(text, text, text, text, int, int) to anon, authenticated;
grant execute on function public.mcp_overview(text) to anon, authenticated;

notify pgrst, 'reload schema';
