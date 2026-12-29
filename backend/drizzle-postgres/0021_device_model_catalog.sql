CREATE TABLE device_models (
  id serial PRIMARY KEY,
  brand_id integer NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  name text NOT NULL,
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort integer NOT NULL DEFAULT 0,
  UNIQUE (brand_id, name)
);
CREATE INDEX idx_device_models_brand ON device_models(brand_id, active, sort, id);
