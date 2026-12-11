-- Verbrauchsmaterialien: Preisliste pro Party und Verbrauch pro Teilnehmer und Run.
-- Der Verbrauch (Menge × Preis) wird dem Teilnehmer in der Abrechnung aus der Kasse erstattet; der Rest der
-- Kasse wird wie bisher geteilt (Berechnung im Frontend).
--
-- Preise: gepflegt von Admins in party_consumables. run_consumption.price hält den Stückpreis fest; ein neuer
-- oder geänderter Listenpreis wird in alle Runs übernommen, die noch nicht in „auszahlung“/„beendet“ sind.
-- Eintragen: jeder Teilnehmer für sich selbst, Admins und Verkäufer für alle – bis zur Auszahlung.

create table public.party_consumables (
  party_id   bigint not null references public.parties on delete cascade,
  item_id    integer not null references public.items,
  price      bigint not null check (price >= 0),
  updated_at timestamptz not null default now(),
  primary key (party_id, item_id)
);

alter table public.party_consumables enable row level security;

create policy "verbrauchspreise lesen" on public.party_consumables for select to authenticated
  using (public.is_party_member(party_id));
create policy "verbrauchspreis anlegen" on public.party_consumables for insert to authenticated
  with check (public.is_party_leader(party_id));
create policy "verbrauchspreis ändern" on public.party_consumables for update to authenticated
  using (public.is_party_leader(party_id));
create policy "verbrauchspreis entfernen" on public.party_consumables for delete to authenticated
  using (public.is_party_leader(party_id));

revoke all on public.party_consumables from anon, authenticated;
grant select, delete on public.party_consumables to authenticated;
grant insert (party_id, item_id, price), update (price) on public.party_consumables to authenticated;
grant select, insert, update, delete on public.party_consumables to service_role;

create table public.run_consumption (
  run_id     bigint not null references public.runs on delete cascade,
  user_id    uuid not null references public.profiles on delete cascade,
  item_id    integer not null references public.items,
  amount     integer not null check (amount > 0),
  price      bigint not null default 0 check (price >= 0),   -- Stückpreis, aus party_consumables
  updated_by uuid default auth.uid() references public.profiles on delete set null,
  updated_at timestamptz not null default now(),
  primary key (run_id, user_id, item_id)
);

create index on public.run_consumption (user_id);

-- Darf den Verbrauch von p_user im Run ändern? Selbst als Teilnehmer oder als Admin/Verkäufer, bis zur Auszahlung
create or replace function public.can_edit_consumption(p_run bigint, p_user uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.runs r
                 where r.id = p_run and r.status in ('offen', 'muell', 'abholung', 'verkauf'))
     and public.is_run_participant(p_run, p_user)
     and (p_user = auth.uid() or public.is_party_seller(public.run_party(p_run)));
$$;

alter table public.run_consumption enable row level security;

create policy "verbrauch lesen" on public.run_consumption for select to authenticated
  using (public.is_party_member(public.run_party(run_id)));
create policy "verbrauch eintragen" on public.run_consumption for insert to authenticated
  with check (public.can_edit_consumption(run_id, user_id)
              and exists (select 1 from public.party_consumables c
                          where c.party_id = public.run_party(run_id) and c.item_id = run_consumption.item_id));
create policy "verbrauch ändern" on public.run_consumption for update to authenticated
  using (public.can_edit_consumption(run_id, user_id))
  with check (public.can_edit_consumption(run_id, user_id));
create policy "verbrauch entfernen" on public.run_consumption for delete to authenticated
  using (public.can_edit_consumption(run_id, user_id));

revoke all on public.run_consumption from anon, authenticated;
grant select, delete on public.run_consumption to authenticated;
grant insert (run_id, user_id, item_id, amount), update (amount) on public.run_consumption to authenticated;
grant select, insert, update, delete on public.run_consumption to service_role;

-- Stückpreis beim Eintragen aus der Preisliste übernehmen
create or replace function public.consumption_price()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  select c.price into new.price
  from public.party_consumables c
  where c.party_id = public.run_party(new.run_id) and c.item_id = new.item_id;
  new.price := coalesce(new.price, 0);
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end;
$$;

create trigger consumption_price
  before insert or update on public.run_consumption
  for each row execute function public.consumption_price();

-- Geänderter Listenpreis gilt für alle Runs der Party, die noch nicht in der Auszahlung sind
create or replace function public.consumable_price_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- AFTER-Trigger: die Preisliste hat schon den neuen Preis, consumption_price liest ihn für jede Zeile neu
  update public.run_consumption rc
  set price = new.price
  from public.runs r
  where r.id = rc.run_id and r.party_id = new.party_id
    and r.status in ('offen', 'muell', 'abholung', 'verkauf')
    and rc.item_id = new.item_id;
  return null;
end;
$$;

create trigger consumable_price_changed
  after update of price on public.party_consumables
  for each row execute function public.consumable_price_changed();

revoke all on function public.consumption_price(), public.consumable_price_changed() from public, anon, authenticated;
revoke all on function public.can_edit_consumption(bigint, uuid) from public, anon;
grant execute on function public.can_edit_consumption(bigint, uuid) to authenticated;
