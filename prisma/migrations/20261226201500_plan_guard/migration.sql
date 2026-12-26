-- Plan: allow editing kind/productScope and deleting while no PlanVersion is published.
-- Once any PlanVersion is published, Plan cannot be deleted and id/code/kind/productScope are immutable.
DROP TRIGGER "Plan_stable" ON "Plan";

CREATE FUNCTION billing_plan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  has_published boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM "PlanVersion"
    WHERE "planId" = OLD."id" AND "publishedAt" IS NOT NULL
  ) INTO has_published;

  IF TG_OP = 'DELETE' THEN
    IF has_published THEN
      RAISE EXCEPTION 'Plan with published versions cannot be deleted'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'Plan.id is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."code" IS DISTINCT FROM OLD."code" THEN
    RAISE EXCEPTION 'Plan.code is immutable' USING ERRCODE = 'restrict_violation';
  END IF;

  IF has_published THEN
    IF NEW."kind" IS DISTINCT FROM OLD."kind" THEN
      RAISE EXCEPTION 'Plan.kind is immutable after publish' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."productScope" IS DISTINCT FROM OLD."productScope" THEN
      RAISE EXCEPTION 'Plan.productScope is immutable after publish' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "Plan_guard" BEFORE UPDATE OR DELETE ON "Plan"
  FOR EACH ROW EXECUTE FUNCTION billing_plan_guard();
