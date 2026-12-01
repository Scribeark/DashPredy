import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth";
import AdminPortal from "@/components/AdminPortal";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const auth = await getAuthContext();
  if (!auth) redirect("/login?next=/admin");
  if (!auth.isAdmin) redirect("/app");

  return (
    <AdminPortal
      actorEmail={auth.email}
      actorRole={auth.role}
      isSuperAdmin={auth.isSuperAdmin}
    />
  );
}
