-- Input manifests cannot be added after the annual project is sealed.
CREATE TRIGGER annual_project_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON monitoring_plan_source_manifests
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
