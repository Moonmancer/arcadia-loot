-- Alle Party-Mitglieder dürfen neue Verbrauchsmaterialien in die Preisliste aufnehmen, aber nur ohne Preis.
-- Den Preis legen weiterhin nur Admins fest. price = null heißt „Preis fehlt“: Verbrauch davon wird mit 0 z
-- erstattet (consumption_price setzt coalesce 0), bis ein Admin einen Preis einträgt – der gilt dann über
-- consumable_price_changed auch rückwirkend für alle Runs vor der Auszahlung.

alter table public.party_consumables alter column price drop not null;

drop policy "verbrauchspreis anlegen" on public.party_consumables;
create policy "verbrauchsmaterial anlegen" on public.party_consumables for insert to authenticated
  with check (public.is_party_leader(party_id)
              or (public.is_party_member(party_id) and price is null));

alter table public.party_consumables add column added_by uuid default auth.uid() references public.profiles on delete set null;
