ALTER TABLE "courier_pay_runs" ADD COLUMN "zone_extra" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "cash_limit" integer;