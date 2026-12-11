-- Sets in der Verbrauchsmaterial-Preisliste, z. B. „Bomb Set“ = 1 Acid Bottle + 1 Bottle Grenade.
-- Ein Set ist nur eine Eingabehilfe: Im Run erhöht „N × Set“ jedes enthaltene Item um N. Gespeichert und
-- abgerechnet wird weiter pro Item (run_consumption), die Einzelmengen bleiben änderbar.

create table public.party_consumable_sets (
  id         bigint generated always as identity primary key,
  party_id   bigint not null references public.parties on delete cascade,
  name       text not null check (length(trim(name)) > 0),
  item_ids   integer[] not null check (cardinality(item_ids) >= 2),
  created_at timestamptz not null default now(),
  unique (party_id, name)
);

alter table public.party_consumable_sets enable row level security;

create policy "sets lesen" on public.party_consumable_sets for select to authenticated
  using (public.is_party_member(party_id));
create policy "set anlegen" on public.party_consumable_sets for insert to authenticated
  with check (public.is_party_leader(party_id));
create policy "set ändern" on public.party_consumable_sets for update to authenticated
  using (public.is_party_leader(party_id));
create policy "set entfernen" on public.party_consumable_sets for delete to authenticated
  using (public.is_party_leader(party_id));

revoke all on public.party_consumable_sets from anon, authenticated;
grant select, delete on public.party_consumable_sets to authenticated;
grant insert (party_id, name, item_ids), update (name, item_ids) on public.party_consumable_sets to authenticated;
grant select, insert, update, delete on public.party_consumable_sets to service_role;
