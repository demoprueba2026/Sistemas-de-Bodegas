-- Ejecutar despues de sync.sql en el editor SQL de Supabase.
begin;

alter table public.sale_items
  add column if not exists returned_quantity integer not null default 0
  check (returned_quantity >= 0);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.sale_items'::regclass
      and conname = 'sale_items_returned_quantity_limit_check'
  ) then
    alter table public.sale_items
      add constraint sale_items_returned_quantity_limit_check
      check (returned_quantity <= quantity);
  end if;
end
$$;

create table if not exists public.sale_returns (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  sale_id uuid not null references public.sales (id) on delete cascade,
  return_type text not null check (return_type in ('return', 'void')),
  amount numeric(14, 2) not null check (amount >= 0),
  profit numeric(14, 2) not null,
  created_at timestamptz not null default now()
);

create index if not exists sale_returns_owner_sale_idx
  on public.sale_returns (owner_id, sale_id, created_at desc);

create table if not exists public.sale_return_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  return_id uuid not null references public.sale_returns (id) on delete cascade,
  sale_item_id uuid not null references public.sale_items (id) on delete restrict,
  product_id uuid references public.products (id) on delete set null,
  product_name text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(14, 2) not null check (unit_price >= 0),
  unit_cost numeric(14, 2) not null check (unit_cost >= 0),
  created_at timestamptz not null default now()
);

alter table public.sale_returns enable row level security;
alter table public.sale_return_items enable row level security;

drop policy if exists "Users read their sale returns" on public.sale_returns;
create policy "Users read their sale returns"
  on public.sale_returns for select to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists "Users read their sale return items" on public.sale_return_items;
create policy "Users read their sale return items"
  on public.sale_return_items for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.sale_returns from anon, authenticated;
revoke all on public.sale_return_items from anon, authenticated;
grant select on public.sale_returns, public.sale_return_items to authenticated;

create or replace function public.process_sale_return(
  p_sale_id uuid,
  p_items jsonb,
  p_return_type text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner_id uuid := auth.uid();
  v_sale public.sales%rowtype;
  v_item jsonb;
  v_sale_item_id uuid;
  v_quantity integer;
  v_sale_item public.sale_items%rowtype;
  v_product public.products%rowtype;
  v_return_id uuid := gen_random_uuid();
  v_amount numeric(14, 2) := 0;
  v_profit numeric(14, 2) := 0;
  v_has_remaining boolean;
  v_return_items jsonb := '[]'::jsonb;
begin
  if v_owner_id is null then
    raise exception 'Debes iniciar sesion para procesar una devolucion.';
  end if;
  if p_return_type not in ('return', 'void') then
    raise exception 'El tipo de operacion no es valido.';
  end if;

  select s.* into v_sale
  from public.sales as s
  where s.id = p_sale_id and s.owner_id = v_owner_id
  for update;

  if not found then
    raise exception 'No se encontro la venta en tu cuenta.';
  end if;
  if v_sale.voided then
    raise exception 'Esta venta ya fue anulada o devuelta por completo.';
  end if;

  if p_return_type = 'void' then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'sale_item_id', si.id,
          'quantity', si.quantity - si.returned_quantity
        ) order by si.id
      ),
      '[]'::jsonb
    )
    into p_items
    from public.sale_items as si
    where si.sale_id = p_sale_id
      and si.owner_id = v_owner_id
      and si.quantity > si.returned_quantity;
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Los articulos de devolucion deben ser una lista.';
  end if;
  if jsonb_array_length(p_items) = 0 then
    raise exception 'Selecciona al menos un articulo disponible para devolver.';
  end if;

  perform p.id
  from public.products as p
  join public.sale_items as si on si.product_id = p.id
  join jsonb_array_elements(p_items) as input(value)
    on si.id::text = input.value->>'sale_item_id'
  where p.owner_id = v_owner_id
    and si.sale_id = p_sale_id
    and si.owner_id = v_owner_id
  order by p.id
  for update of p;

  for v_item in
    select value
    from jsonb_array_elements(p_items) as input(value)
    order by input.value->>'sale_item_id'
  loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'Hay un articulo de devolucion invalido.';
    end if;

    if coalesce(v_item->>'quantity', '') !~ '^[1-9][0-9]*$' then
      raise exception 'La cantidad a devolver debe ser un numero entero positivo.';
    end if;

    begin
      v_sale_item_id := (v_item->>'sale_item_id')::uuid;
      v_quantity := (v_item->>'quantity')::integer;
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'El articulo o la cantidad de devolucion no son validos.';
    end;

    if v_quantity is null or v_quantity <= 0 then
      raise exception 'La cantidad a devolver debe ser mayor que cero.';
    end if;

    if (
      select count(*)
      from jsonb_array_elements(p_items) as input(value)
      where input.value->>'sale_item_id' = v_item->>'sale_item_id'
    ) > 1 then
      raise exception 'No repitas un articulo en la misma devolucion.';
    end if;

    select si.* into v_sale_item
    from public.sale_items as si
    where si.id = v_sale_item_id
      and si.sale_id = p_sale_id
      and si.owner_id = v_owner_id
    for update;

    if not found then
      raise exception 'El articulo no pertenece a esta venta.';
    end if;
    if v_quantity > v_sale_item.quantity - v_sale_item.returned_quantity then
      raise exception 'La cantidad supera las unidades que quedan por devolver de %.', v_sale_item.product_name;
    end if;
    if v_sale_item.product_id is null then
      raise exception 'No se puede devolver % porque ya no existe en el inventario.', v_sale_item.product_name;
    end if;

    select p.* into v_product
    from public.products as p
    where p.id = v_sale_item.product_id and p.owner_id = v_owner_id
    for update;

    if not found then
      raise exception 'No se encontro el producto de % en tu inventario.', v_sale_item.product_name;
    end if;

    update public.products
    set stock = stock + v_quantity
    where id = v_product.id;

    update public.sale_items
    set returned_quantity = returned_quantity + v_quantity
    where id = v_sale_item.id;

    v_amount := v_amount + v_sale_item.unit_price * v_quantity;
    v_profit := v_profit + (v_sale_item.unit_price - v_sale_item.unit_cost) * v_quantity;

    v_return_items := v_return_items || jsonb_build_array(jsonb_build_object(
      'sale_item_id', v_sale_item.id,
      'product_id', v_product.id,
      'product_name', v_sale_item.product_name,
      'quantity', v_quantity,
      'unit_price', v_sale_item.unit_price,
      'unit_cost', v_sale_item.unit_cost
    ));

    insert into public.inventory_movements (
      owner_id, product_id, sale_id, product_name, movement_type, quantity
    )
    values (
      v_owner_id, v_product.id, p_sale_id,
      v_sale_item.product_name,
      case when p_return_type = 'void' then 'Anulacion de venta' else 'Devolucion de venta' end,
      v_quantity
    );
  end loop;

  insert into public.sale_returns (id, owner_id, sale_id, return_type, amount, profit)
  values (v_return_id, v_owner_id, p_sale_id, p_return_type, v_amount, v_profit);

  insert into public.sale_return_items (
    owner_id, return_id, sale_item_id, product_id, product_name, quantity, unit_price, unit_cost
  )
  select
    v_owner_id,
    v_return_id,
    (item.value->>'sale_item_id')::uuid,
    (item.value->>'product_id')::uuid,
    item.value->>'product_name',
    (item.value->>'quantity')::integer,
    (item.value->>'unit_price')::numeric,
    (item.value->>'unit_cost')::numeric
  from jsonb_array_elements(v_return_items) as item(value);

  select exists (
    select 1
    from public.sale_items as si
    where si.sale_id = p_sale_id
      and si.owner_id = v_owner_id
      and si.returned_quantity < si.quantity
  ) into v_has_remaining;

  update public.sales
  set total = case when not v_has_remaining then 0 else greatest(total - v_amount, 0) end,
      profit = case when not v_has_remaining then 0 else profit - v_profit end,
      voided = (p_return_type = 'void' or not v_has_remaining)
  where id = p_sale_id and owner_id = v_owner_id;

  return jsonb_build_object(
    'return_id', v_return_id,
    'amount', v_amount,
    'profit', v_profit,
    'voided', (p_return_type = 'void' or not v_has_remaining)
  );
end;
$function$;

create or replace function public.return_sale(
  p_sale_id uuid,
  p_items jsonb
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select public.process_sale_return(p_sale_id, p_items, 'return');
$function$;

create or replace function public.void_sale(p_sale_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select public.process_sale_return(p_sale_id, '[]'::jsonb, 'void');
$function$;

revoke all on function public.process_sale_return(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.return_sale(uuid, jsonb) from public, anon;
revoke all on function public.void_sale(uuid) from public, anon;
grant execute on function public.return_sale(uuid, jsonb) to authenticated;
grant execute on function public.void_sale(uuid) to authenticated;

commit;
