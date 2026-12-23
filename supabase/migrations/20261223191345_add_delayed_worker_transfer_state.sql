ALTER TABLE public.task_payments
    ADD COLUMN transfer_status TEXT NOT NULL DEFAULT 'held';
