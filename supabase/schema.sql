create extension if not exists pgcrypto;

create table if not exists public.machine_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name)
);

create table if not exists public.machines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  machine_name text not null,
  manufacturer text,
  launch_date date,
  machine_type text,
  operating_status text not null default '未確認',
  main_category text,
  main_reason text,
  public_install_count bigint check (public_install_count is null or public_install_count >= 0),
  public_activity numeric,
  install_trend text,
  category_confirmed_on date,
  classification_source_id uuid,
  image_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, machine_name),
  unique (id, user_id)
);

create table if not exists public.sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  source_name text not null,
  source_url text,
  source_type text not null check (source_type in ('official', 'analysis', 'measured')),
  acquired_on date,
  period_start date,
  period_end date,
  verification_status text not null default '未確認',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'machines_classification_source_user_fk'
  ) then
    alter table public.machines
      add constraint machines_classification_source_user_fk
      foreign key (classification_source_id, user_id)
      references public.sources(id, user_id) on delete restrict;
  end if;
end;
$$;

create table if not exists public.specifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  machine_id uuid not null,
  source_id uuid,
  spec_key text not null,
  value_text text not null,
  unit text,
  source_type text not null check (source_type in ('official', 'analysis', 'measured')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (machine_id, user_id) references public.machines(id, user_id) on delete cascade,
  foreign key (source_id, user_id) references public.sources(id, user_id) on delete restrict
);

create table if not exists public.observations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  machine_id uuid not null,
  source_id uuid not null,
  metric text not null,
  value numeric not null,
  unit text not null,
  observed_at date not null,
  sample_size bigint check (sample_size is null or sample_size >= 0),
  method text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (machine_id, user_id) references public.machines(id, user_id) on delete cascade,
  foreign key (source_id, user_id) references public.sources(id, user_id) on delete restrict
);

create table if not exists public.machine_sources (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  machine_id uuid not null,
  source_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (machine_id, source_id),
  foreign key (machine_id, user_id) references public.machines(id, user_id) on delete cascade,
  foreign key (source_id, user_id) references public.sources(id, user_id) on delete cascade
);

create table if not exists public.change_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  previous_value jsonb,
  new_value jsonb,
  reason text,
  changed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.user_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key text not null,
  value jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, key)
);

create or replace function public.validate_specification_source()
returns trigger language plpgsql as $$
declare recorded_type text;
begin
  select source_type into recorded_type
  from public.sources
  where id = new.source_id and user_id = new.user_id;
  if recorded_type is null or recorded_type <> new.source_type then
    raise exception 'Specification source type must match its selected source';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_specification_source on public.specifications;
create trigger validate_specification_source
before insert or update on public.specifications
for each row execute function public.validate_specification_source();

create index if not exists machines_user_name_idx on public.machines (user_id, machine_name);
create index if not exists machines_launch_date_idx on public.machines (user_id, launch_date);
create index if not exists sources_user_type_idx on public.sources (user_id, source_type);
create index if not exists observations_machine_date_idx on public.observations (machine_id, observed_at);
create index if not exists specifications_machine_idx on public.specifications (machine_id);

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare table_name text;
begin
  foreach table_name in array array['machine_categories','machines','sources','specifications','observations','user_settings'] loop
    execute format('drop trigger if exists set_updated_at on public.%I', table_name);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', table_name);
  end loop;
end;
$$;

alter table public.machine_categories enable row level security;
alter table public.machines enable row level security;
alter table public.sources enable row level security;
alter table public.specifications enable row level security;
alter table public.observations enable row level security;
alter table public.machine_sources enable row level security;
alter table public.change_logs enable row level security;
alter table public.user_settings enable row level security;

do $$
declare table_name text;
begin
  foreach table_name in array array['machine_categories','machines','sources','specifications','observations','machine_sources','change_logs','user_settings'] loop
    execute format('drop policy if exists "Users manage own rows" on public.%I', table_name);
    execute format('create policy "Users manage own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', table_name);
  end loop;
end;
$$;

grant select, insert, update, delete on public.machine_categories, public.machines, public.sources, public.specifications, public.observations, public.machine_sources, public.change_logs, public.user_settings to authenticated;

comment on table public.specifications is 'Every stored specification value is associated with a source type and may reference its source.';
comment on table public.observations is 'Observed statistics including unit, sample size, method, and source reference.';
