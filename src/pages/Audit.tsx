import { PageHead } from "../components/ui";
import AuditFlow from "../components/AuditFlow";

export default function Audit() {
  return (
    <div className="page narrow">
      <PageHead title="Project audit" subtitle="Upload a project and get back the original, suggested patches and a findings report." />
      <section className="panel"><AuditFlow /></section>
    </div>
  );
}
