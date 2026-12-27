-- Annual project seals also freeze the separately reviewed translation artifact.
CREATE TRIGGER annual_project_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON monitoring_plan_bilingual
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
