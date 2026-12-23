ALTER TABLE public.users
    ADD COLUMN full_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN location_latitude DOUBLE PRECISION,
    ADD COLUMN location_longitude DOUBLE PRECISION,
    ADD CONSTRAINT users_location_coordinates_pair_check
        CHECK ((location_latitude IS NULL) = (location_longitude IS NULL)),
    ADD CONSTRAINT users_location_latitude_check
        CHECK (location_latitude IS NULL OR location_latitude BETWEEN -90 AND 90),
    ADD CONSTRAINT users_location_longitude_check
        CHECK (location_longitude IS NULL OR location_longitude BETWEEN -180 AND 180);

ALTER TABLE public.tasks
    ADD COLUMN location_latitude DOUBLE PRECISION,
    ADD COLUMN location_longitude DOUBLE PRECISION,
    ADD CONSTRAINT tasks_location_coordinates_pair_check
        CHECK ((location_latitude IS NULL) = (location_longitude IS NULL)),
    ADD CONSTRAINT tasks_location_latitude_check
        CHECK (location_latitude IS NULL OR location_latitude BETWEEN -90 AND 90),
    ADD CONSTRAINT tasks_location_longitude_check
        CHECK (location_longitude IS NULL OR location_longitude BETWEEN -180 AND 180);
