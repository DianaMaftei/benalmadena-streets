-- Shared map storage. Run once in the Supabase SQL editor.
-- Nobody can read or write the tables directly: everything goes through the sm_* functions,
-- which require the secret code from an edit link or a view link.

create table if not exists public.maps (
  edit_token text primary key default replace(gen_random_uuid()::text, '-', ''),
  view_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  rev bigint not null default 0                      -- bumped by every change
);
create table if not exists public.pieces (
  key text primary key check (length(key) < 60),     -- a short piece of street
  colour text check (colour ~ '^#[0-9a-f]{6}$'),     -- null means erased
  rev bigint not null
);
create table if not exists public.pins (
  id uuid primary key,
  data jsonb not null,                               -- position, note, rating, photo ids
  deleted boolean not null default false,
  rev bigint not null
);
create table if not exists public.photos (
  id uuid primary key,
  pin uuid not null,
  data text not null check (length(data) < 3000000 and data like 'data:image/jpeg;base64,%')
);

alter table public.maps enable row level security;
alter table public.pieces enable row level security;
alter table public.pins enable row level security;
alter table public.photos enable row level security;
revoke all on public.maps, public.pieces, public.pins, public.photos from anon, authenticated;

insert into public.maps (rev) select 0 where not exists (select 1 from public.maps);

-- Changes queue on the single maps row, so revision numbers become visible in order.
create or replace function public.sm_next_rev(token text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare new_rev bigint;
begin
  update public.maps set rev = rev + 1 where edit_token = token returning rev into new_rev;
  if new_rev is null then raise exception 'not allowed' using errcode = '42501'; end if;
  return new_rev;
end $$;

create or replace function public.sm_pull(token text, since bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'role', case when m.edit_token = token then 'edit' else 'view' end,
    'view_token', m.view_token,
    'rev', m.rev,
    'pieces', coalesce((select jsonb_agg(jsonb_build_array(p.key, p.colour)) from public.pieces p where p.rev > since), '[]'::jsonb),
    'pins', coalesce((select jsonb_agg(n.data || jsonb_build_object('id', n.id, 'deleted', n.deleted)) from public.pins n where n.rev > since), '[]'::jsonb))
  from public.maps m where token in (m.edit_token, m.view_token)
$$;

create or replace function public.sm_push_pieces(token text, changes jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare new_rev bigint := public.sm_next_rev(token);
begin
  if jsonb_array_length(changes) > 5000 then raise exception 'too many changes'; end if;
  insert into public.pieces (key, colour, rev)
    select c->>0, c->>1, new_rev from jsonb_array_elements(changes) c
  on conflict (key) do update set colour = excluded.colour, rev = excluded.rev;
end $$;

create or replace function public.sm_put_photo(token text, photo uuid, pin uuid, data text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.sm_next_rev(token);
  insert into public.photos (id, pin, data) values (photo, sm_put_photo.pin, sm_put_photo.data)
  on conflict (id) do nothing;
end $$;

create or replace function public.sm_push_pin(token text, pin uuid, body jsonb, gone boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare new_rev bigint := public.sm_next_rev(token);
begin
  if length(body::text) > 20000 then raise exception 'note too long'; end if;
  insert into public.pins (id, data, deleted, rev) values (pin, body, gone, new_rev)
  on conflict (id) do update set data = excluded.data, deleted = excluded.deleted, rev = excluded.rev;
  -- Drop photos that were removed from the note.
  delete from public.photos f where f.pin = sm_push_pin.pin
    and (gone or not coalesce(body->'photoIds', '[]'::jsonb) ? f.id::text);
end $$;

create or replace function public.sm_get_photo(token text, photo uuid) returns text
language sql stable security definer set search_path = '' as $$
  select f.data from public.photos f
  where f.id = photo and exists (select 1 from public.maps m where token in (m.edit_token, m.view_token))
$$;

revoke execute on function public.sm_next_rev(text) from public, anon, authenticated;
grant execute on function
  public.sm_pull(text, bigint), public.sm_push_pieces(text, jsonb), public.sm_put_photo(text, uuid, uuid, text),
  public.sm_push_pin(text, uuid, jsonb, boolean), public.sm_get_photo(text, uuid)
  to anon;
