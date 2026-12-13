-- Mango purchase history: tables, security and functions
create extension if not exists pg_trgm;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  role text not null check (role in ('admin','worker')),
  email text not null,
  created_at timestamptz default now()
);

create table if not exists public.batches (
  id text primary key,
  file text,
  at timestamptz default now(),
  by_name text,
  rows int,
  d_from date,
  d_to date
);

create table if not exists public.sales (
  id bigserial primary key,
  batch text references public.batches(id) on delete cascade,
  rkey text not null unique,          -- receipt+line from VRP, prevents duplicates
  phone text not null,
  d date not null,
  item text not null,
  color text default '',
  size text default '',
  qty int default 1,
  name text default '',
  brand text default '',
  grp text default '',
  descr text default '',
  upc text default '',
  hay text generated always as (lower(coalesce(name,'')||' '||item||' '||coalesce(brand,'')||' '||coalesce(grp,'')||' '||coalesce(descr,'')||' '||coalesce(color,''))) stored
);
create index if not exists sales_phone on public.sales (phone);
create index if not exists sales_d on public.sales (d desc, id desc);
create index if not exists sales_grp on public.sales (grp);
create index if not exists sales_hay on public.sales using gin (hay gin_trgm_ops);
create index if not exists sales_phone_trgm on public.sales using gin (phone gin_trgm_ops);

create table if not exists public.catalog (
  key text primary key,
  title text,
  grp text,
  brand text,
  has_pic boolean default false
);
create table if not exists public.pics (
  key text primary key references public.catalog(key) on delete cascade,
  data text not null
);

-- who is who
create or replace function public.is_member() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from profiles where id = auth.uid()) $$;
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from profiles where id = auth.uid() and role = 'admin') $$;

alter table public.profiles enable row level security;
alter table public.batches  enable row level security;
alter table public.sales    enable row level security;
alter table public.catalog  enable row level security;
alter table public.pics     enable row level security;

drop policy if exists p_read on public.profiles;  create policy p_read on public.profiles for select to authenticated using (is_member());
drop policy if exists p_admin on public.profiles; create policy p_admin on public.profiles for all to authenticated using (is_admin()) with check (is_admin());
-- very first login becomes admin (only while no profiles exist)
drop policy if exists p_boot on public.profiles;  create policy p_boot on public.profiles for insert to authenticated
  with check (id = auth.uid() and role = 'admin' and not exists (select 1 from public.profiles));

do $$ declare t text; begin
  foreach t in array array['batches','sales','catalog','pics'] loop
    execute format('drop policy if exists r_%1$s on public.%1$s', t);
    execute format('create policy r_%1$s on public.%1$s for select to authenticated using (is_member())', t);
    execute format('drop policy if exists w_%1$s on public.%1$s', t);
    execute format('create policy w_%1$s on public.%1$s for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.profiles, public.batches, public.sales, public.catalog, public.pics to authenticated;
grant usage, select on sequence public.sales_id_seq to authenticated;

-- names for the login list (no passwords, no data)
create or replace function public.login_names() returns table(name text, email text) language sql stable security definer set search_path = public as
$$ select name, email from profiles order by name $$;
grant execute on function public.login_names() to anon, authenticated;

-- filters shared by the search functions
create or replace function public._match(s public.sales, q text, p_phone text, p_from date, p_to date, p_groups text[], p_brand text)
returns boolean language sql stable as $$
  select (p_phone is null or s.phone = p_phone)
     and (p_from is null or s.d >= p_from)
     and (p_to is null or s.d <= p_to)
     and (p_groups is null or cardinality(p_groups) = 0 or s.grp = any(p_groups))
     and (p_brand is null or p_brand = '' or s.brand = p_brand)
     and (q is null or q = '' or p_phone is not null or (
          case when regexp_replace(q,'\D','','g') ~ '^\d{3,}$' and q !~ '[A-Za-z]'
            then s.phone like '%'||regexp_replace(q,'\D','','g')||'%' or s.upc = regexp_replace(q,'\D','','g') or upper(s.item) like '%'||upper(q)||'%'
            else (select bool_and(s.hay like '%'||w||'%') from unnest(regexp_split_to_array(lower(trim(q)),'\s+')) w)
          end))
$$;

create or replace function public.search_sales(q text default null, p_phone text default null, p_from date default null, p_to date default null,
  p_groups text[] default null, p_brand text default null, p_limit int default 60, p_offset int default 0)
returns setof public.sales language sql stable security invoker as $$
  select s.* from public.sales s where public._match(s,q,p_phone,p_from,p_to,p_groups,p_brand)
  order by s.d desc, s.id desc limit p_limit offset p_offset
$$;

create or replace function public.search_summary(q text default null, p_phone text default null, p_from date default null, p_to date default null,
  p_groups text[] default null, p_brand text default null)
returns json language sql stable security invoker as $$
  with base as (select s.* from public.sales s where public._match(s,q,p_phone,p_from,p_to,null,null)),
       f as (select * from base b where (p_groups is null or cardinality(p_groups)=0 or b.grp = any(p_groups)) and (p_brand is null or p_brand='' or b.brand = p_brand))
  select json_build_object(
    'lines', (select count(*) from f),
    'items', (select coalesce(sum(qty),0) from f),
    'groups', (select coalesce(json_agg(json_build_object('g',g,'n',n) order by g),'[]') from (select coalesce(nullif(grp,''),'Other') g, sum(qty) n from base group by 1) x),
    'brands', (select coalesce(json_agg(b order by b),'[]') from (select distinct brand b from base where brand <> '') y),
    'customers', (select coalesce(json_agg(json_build_object('p',phone,'n',name,'c',c) order by c desc),'[]') from
        (select phone, max(name) name, sum(qty) c from f group by phone order by sum(qty) desc limit 41) z)
  )
$$;

create or replace function public.customer_info(p_phone text) returns json language sql stable security invoker as $$
  select json_build_object('name', max(nullif(name,'')), 'visits', count(distinct d), 'items', coalesce(sum(qty),0), 'last', max(d),
    'days', (select coalesce(json_object_agg(d, n),'{}') from (select d, sum(qty) n from public.sales where phone = p_phone group by d) t))
  from public.sales where phone = p_phone
$$;

create or replace function public.totals() returns json language sql stable security invoker as $$
  select json_build_object('customers', count(distinct phone), 'lines', count(*), 'last', max(d)) from public.sales
$$;

create or replace function public.missing_pics() returns table(item text, n bigint) language sql stable security invoker as $$
  select s.item, sum(s.qty) from public.sales s
  where not exists (select 1 from public.catalog c where c.has_pic and (c.key = upper(regexp_replace(s.item,'\s','','g'))))
  group by s.item order by 2 desc limit 400
$$;

-- admin tools for logins
create or replace function public.admin_set_password(p_user uuid, p_password text) returns void language plpgsql security definer set search_path = public, auth, extensions as $$
begin
  if not is_admin() then raise exception 'admins only'; end if;
  if length(p_password) < 6 then raise exception 'password must be 6+ characters'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = p_user;
end $$;
create or replace function public.admin_delete_user(p_user uuid) returns void language plpgsql security definer set search_path = public, auth as $$
begin
  if not is_admin() then raise exception 'admins only'; end if;
  if p_user = auth.uid() then raise exception 'you cannot remove yourself'; end if;
  delete from auth.users where id = p_user;
end $$;
revoke execute on function public.admin_set_password(uuid,text) from public, anon;
revoke execute on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_set_password(uuid,text) to authenticated;
grant execute on function public.admin_delete_user(uuid) to authenticated;
grant execute on function public.search_sales, public.search_summary, public.customer_info, public.totals, public.missing_pics, public.is_member, public.is_admin to authenticated;
-- brands list follows the selected group, with item counts
create or replace function public.search_summary(q text default null, p_phone text default null, p_from date default null, p_to date default null,
  p_groups text[] default null, p_brand text default null)
returns json language sql stable security invoker as $$
  with base as (select s.* from public.sales s where public._match(s,q,p_phone,p_from,p_to,null,null)),
       g as (select * from base b where (p_groups is null or cardinality(p_groups)=0 or coalesce(nullif(b.grp,''),'Other') = any(p_groups))),
       f as (select * from g where (p_brand is null or p_brand='' or g.brand = p_brand))
  select json_build_object(
    'lines', (select count(*) from f),
    'items', (select coalesce(sum(qty),0) from f),
    'groups', (select coalesce(json_agg(json_build_object('g',x.g,'n',x.n) order by x.g),'[]') from (select coalesce(nullif(grp,''),'Other') g, sum(qty) n from base group by 1) x),
    'brands', (select coalesce(json_agg(json_build_object('b',y.b,'n',y.n) order by y.n desc, y.b),'[]') from (select brand b, sum(qty) n from g where brand <> '' group by brand) y),
    'customers', (select coalesce(json_agg(json_build_object('p',z.phone,'n',z.name,'c',z.c) order by z.c desc),'[]') from
        (select phone, max(name) name, sum(qty) c from f group by phone order by sum(qty) desc limit 41) z)
  )
$$;
-- "Other" group button should match rows with no group
create or replace function public._match(s public.sales, q text, p_phone text, p_from date, p_to date, p_groups text[], p_brand text)
returns boolean language sql stable as $$
  select (p_phone is null or s.phone = p_phone)
     and (p_from is null or s.d >= p_from)
     and (p_to is null or s.d <= p_to)
     and (p_groups is null or cardinality(p_groups) = 0 or coalesce(nullif(s.grp,''),'Other') = any(p_groups))
     and (p_brand is null or p_brand = '' or s.brand = p_brand)
     and (q is null or q = '' or p_phone is not null or (
          case when regexp_replace(q,'\D','','g') ~ '^\d{3,}$' and q !~ '[A-Za-z]'
            then s.phone like '%'||regexp_replace(q,'\D','','g')||'%' or s.upc = regexp_replace(q,'\D','','g') or upper(s.item) like '%'||upper(q)||'%'
            else (select bool_and(s.hay like '%'||w||'%') from unnest(regexp_split_to_array(lower(trim(q)),'\s+')) w)
          end))
$$;
-- Fast customer lookup: one small row per customer
create table if not exists public.customers (
  phone text primary key,
  name text,
  items int,
  visits int,
  last date,
  hay text
);
create index if not exists customers_hay on public.customers using gin (hay gin_trgm_ops);
create index if not exists customers_last on public.customers (last desc);
alter table public.customers enable row level security;
drop policy if exists r_customers on public.customers; create policy r_customers on public.customers for select to authenticated using (is_member());
drop policy if exists w_customers on public.customers; create policy w_customers on public.customers for all to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on public.customers to authenticated;

create or replace function public.refresh_customers() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_admin() and auth.uid() is not null then raise exception 'admins only'; end if;
  delete from customers where true;
  insert into customers (phone, name, items, visits, last, hay)
    select phone, max(nullif(name,'')), sum(qty), count(distinct d), max(d),
           lower(coalesce(max(nullif(name,'')),'') || ' ' || phone)
    from sales group by phone;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.refresh_customers() from public, anon;
grant execute on function public.refresh_customers() to authenticated;

create or replace function public.find_customers(q text) returns setof public.customers language sql stable security invoker as $$
  select c.* from public.customers c
  where case when regexp_replace(q,'\D','','g') ~ '^\d{3,}$' and q !~ '[A-Za-z]'
          then c.phone like '%' || regexp_replace(q,'\D','','g') || '%'
          else (select bool_and(c.hay like '%' || w || '%') from unnest(regexp_split_to_array(lower(trim(q)), '\s+')) w)
        end
  order by c.last desc nulls last
  limit 30
$$;
grant execute on function public.find_customers(text) to authenticated;

select public.refresh_customers() as customers_built;
-- pictures straight from mangomens.com (image address stored, no copy)
alter table public.catalog add column if not exists img text;
create or replace function public.item_upcs() returns table(item text, upcs text[]) language sql stable security invoker as $$
  select upper(regexp_replace(item,'\s','','g')) as item,
         (array_agg(upc order by n desc))[1:5] as upcs
  from (select item, upc, sum(qty) n from public.sales where upc <> '' group by item, upc) t
  group by 1
$$;
grant execute on function public.item_upcs() to authenticated;
create or replace function public.missing_pics() returns table(item text, n bigint) language sql stable security invoker as $$
  select s.item, sum(s.qty) from public.sales s
  where not exists (select 1 from public.catalog c where (c.has_pic or c.img is not null) and c.key = upper(regexp_replace(s.item,'\s','','g')))
  group by s.item order by 2 desc limit 400
$$;
