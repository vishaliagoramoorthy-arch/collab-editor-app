-- ============================================================================
-- Collaborative Document Editor — Supabase schema
-- Run this in the Supabase SQL editor (Dashboard > SQL).
-- ============================================================================

-- Documents. `ystate` holds the encoded Yjs CRDT state as base64 text.
create table if not exists public.documents (
  id          uuid primary key default gen_random_uuid(),
  title       text not null default 'Untitled',
  owner_id    uuid not null references auth.users (id) on delete cascade,
  ystate      text,                               -- base64-encoded Yjs update
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Membership: who is allowed to open a document.
create table if not exists public.document_members (
  document_id uuid not null references public.documents (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  role        text not null default 'editor',
  added_at    timestamptz not null default now(),
  primary key (document_id, user_id)
);

-- Periodic snapshots → powers "document history".
create table if not exists public.document_snapshots (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  ystate      text not null,
  created_at  timestamptz not null default now()
);

create index if not exists idx_members_user on public.document_members (user_id);
create index if not exists idx_snapshots_doc on public.document_snapshots (document_id, created_at desc);

-- When a document is created, make the owner a member automatically.
create or replace function public.add_owner_as_member()
returns trigger language plpgsql security definer as $$
begin
  insert into public.document_members (document_id, user_id, role)
  values (new.id, new.owner_id, 'owner')
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists trg_add_owner_member on public.documents;
create trigger trg_add_owner_member
  after insert on public.documents
  for each row execute function public.add_owner_as_member();

-- ============================================================================
-- Row Level Security
-- ============================================================================
alter table public.documents          enable row level security;
alter table public.document_members   enable row level security;
alter table public.document_snapshots enable row level security;

-- documents: a user can see/update a doc they are a member of; create their own.
drop policy if exists "members read documents" on public.documents;
create policy "members read documents" on public.documents
  for select using (
    exists (
      select 1 from public.document_members m
      where m.document_id = documents.id and m.user_id = auth.uid()
    )
  );

drop policy if exists "owner creates documents" on public.documents;
create policy "owner creates documents" on public.documents
  for insert with check (owner_id = auth.uid());

drop policy if exists "members update documents" on public.documents;
create policy "members update documents" on public.documents
  for update using (
    exists (
      select 1 from public.document_members m
      where m.document_id = documents.id and m.user_id = auth.uid()
    )
  );

drop policy if exists "owner deletes documents" on public.documents;
create policy "owner deletes documents" on public.documents
  for delete using (owner_id = auth.uid());

-- members: you can see membership rows for docs you belong to; owner manages.
drop policy if exists "read own membership" on public.document_members;
create policy "read own membership" on public.document_members
  for select using (
    user_id = auth.uid()
    or exists (
      select 1 from public.documents d
      where d.id = document_members.document_id and d.owner_id = auth.uid()
    )
  );

drop policy if exists "owner adds members" on public.document_members;
create policy "owner adds members" on public.document_members
  for insert with check (
    exists (
      select 1 from public.documents d
      where d.id = document_members.document_id and d.owner_id = auth.uid()
    )
    or user_id = auth.uid()  -- allow joining by id (simple "join document" flow)
  );

-- snapshots: members may read history. Writes happen via the service-role
-- server only, so no insert policy is needed for normal users.
drop policy if exists "members read snapshots" on public.document_snapshots;
create policy "members read snapshots" on public.document_snapshots
  for select using (
    exists (
      select 1 from public.document_members m
      where m.document_id = document_snapshots.document_id and m.user_id = auth.uid()
    )
  );
