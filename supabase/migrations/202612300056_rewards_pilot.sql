-- Simulation only. A server-owned versioned ledger, never accessible through browser roles.
create table app.reward_records (
  key text primary key check(length(key) between 1 and 160),
  version bigint not null default 1,
  value jsonb,
  touched_at timestamptz not null default now()
);
alter table app.reward_records enable row level security;
revoke all on app.reward_records from public, anon, authenticated;

create function public.reward_record(k text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('version',version,'value',value)
  from app.reward_records where key=k
$$;

-- A delivered slot commits capacity until that owner actually uses it.
create function app.reward_search_load() returns bigint language sql volatile security definer set search_path='' as $$
 select (select count(*) from app.saved_searches)+count(*) from app.reward_records r
 where left(r.key,2)='u:' and r.value->'receipts' @> '[{"item":"slot","status":"delivered"}]'
 and (select count(*) from app.saved_searches s where 'u:'||s.user_id::text=r.key)<6
$$;
revoke all on function app.reward_search_load() from public,anon,authenticated;
-- Check the read set as well as writes so stock, guest transfers and simultaneous
-- claims cannot race. Never hold a lock while waiting for an external provider.
create function public.commit_reward_records(changes jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare c jsonb; current_version bigint; owner_id uuid;
begin
 if jsonb_array_length(changes) not between 1 and 32 then raise exception 'Unexpected transaction size'; end if;
 for c in select v from jsonb_array_elements(changes) v order by v->>'key' loop
  perform pg_advisory_xact_lock(48026,hashtext(c->>'key'));
  select version into current_version from app.reward_records where key=c->>'key';
  if coalesce(current_version,0) is distinct from (c->>'version')::bigint then return false; end if;
 end loop;
 for c in select v from jsonb_array_elements(changes) v where v?'value' loop
  if left(c->>'key',2)='u:' then
   owner_id:=substring(c->>'key' from 3)::uuid;
   perform 1 from app.profiles where id=owner_id for key share;
   if not found then raise exception 'Unknown account'; end if;
   if c->'value'->'receipts' @> '[{"item":"slot","status":"delivered"}]' and
      not exists(select 1 from app.reward_records where key=c->>'key' and value->'receipts' @> '[{"item":"slot","status":"delivered"}]') then
    perform pg_advisory_xact_lock(731041);
    if (select count(*) from app.saved_searches where user_id=owner_id)<>5 then raise exception 'Five saved searches required'; end if;
    if app.reward_search_load()>=1000 then raise exception 'Saved search capacity reached'; end if;
   end if;
  end if;
  insert into app.reward_records(key,value) values (c->>'key',nullif(c->'value','null'::jsonb))
  on conflict(key) do update set version=app.reward_records.version+1,value=excluded.value,touched_at=now();
 end loop;
 delete from app.reward_records where key in (
   select key from app.reward_records where key like 'g:%' and touched_at<now()-interval '90 days'
   or key like 'code:%' and (value is null or (value->>'expires')::timestamptz<=now())
   or key like 'rate:%' and touched_at<now()-interval '1 day'
   limit 25 for update skip locked
 );
 return true;
end $$;

create function public.reward_owned_property(p_owner uuid,p_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from app.properties p join app.listings l on p.id=l.property_id
  where p.owner_id=p_owner and p.id=p_id and l.status='published')
$$;

create or replace function app.limit_saved_searches() returns trigger language plpgsql security definer set search_path='' as $$
declare slots integer:=5;
begin
 perform pg_advisory_xact_lock(731041);
 if exists(select 1 from app.reward_records where key='u:'||new.user_id::text and value->'receipts' @> '[{"item":"slot","status":"delivered"}]') then slots:=6; end if;
 if (select count(*) from app.saved_searches where user_id=new.user_id)>=slots then raise exception 'Saved search limit reached'; end if;
 if app.reward_search_load()>=1000 and not (slots=6 and (select count(*) from app.saved_searches where user_id=new.user_id)=5) then raise exception 'Saved search capacity reached'; end if;
 return new;
end $$;

create function app.reward_forget() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from app.reward_records where key='u:'||old.id::text or
 (key like 'invite:%' and value->>'owner'='u:'||old.id::text);
 return old;
end $$;
create trigger reward_forget after delete on app.profiles for each row execute function app.reward_forget();
revoke all on function app.reward_forget(), public.reward_record(text), public.commit_reward_records(jsonb),public.reward_owned_property(uuid,uuid) from public,anon,authenticated;
grant execute on function public.reward_record(text),public.commit_reward_records(jsonb),public.reward_owned_property(uuid,uuid) to service_role;
