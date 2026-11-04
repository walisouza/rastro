-- Rastro v4: conversão também por clique em botão (texto ou componente), para lojas.
-- Ex.: Nuvemshop "Iniciar compra" (cart.checkout-button) e "Comprar" (product.add-to-cart).
-- Links continuam funcionando igual.
create or replace function hm_is_goal(m jsonb, goal text)
   returns boolean language sql immutable as $f$
   select case
     when m is null then false
     when coalesce(trim(goal), '') = '' then coalesce(m->>'out', '') = '1'
     else exists (select 1 from unnest(string_to_array(goal, ',')) p
                  where trim(p) <> '' and (coalesce(m->>'href', '') ilike '%' || trim(p) || '%'
                                        or coalesce(m->>'btn', '')  ilike '%' || trim(p) || '%'
                                        or coalesce(m->>'comp', '') ilike '%' || trim(p) || '%'))
   end
   $f$;
