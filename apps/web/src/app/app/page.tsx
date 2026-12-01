import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth";
import BotControlCenter from "@/components/BotControlCenter";

export const dynamic = "force-dynamic";

export default async function AppPage() {
  const auth = await getAuthContext();
  if (!auth) redirect("/login?next=/app");

  return (
    <BotControlCenter
      initialEmail={auth.email}
      initialRole={auth.role}
      initialTier={auth.subscriptionTier}
      canTrade={auth.canTrade}
      isAdmin={auth.isAdmin}
      isSuperAdmin={auth.isSuperAdmin}
    />
  );
}
