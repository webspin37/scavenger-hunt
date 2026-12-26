do $$
begin
  update storage.buckets
  set file_size_limit = 104857600
  where id = 'videos' and name = 'videos';

  if not found then
    raise exception 'Expected a Storage bucket with id and name videos';
  end if;
end;
$$;
