"use server";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { unansweredLeads } from "@/modules/crm/lead-alert";

export async function leadAlert() {
  const { supabase, workspace, role } = await requireContext();
  if (!COMMERCIAL.includes(role)) return null;
  try {
    return await unansweredLeads(supabase, workspace.id, workspace.timezone);
  } catch (e) {
    console.error(e);
    return null;
  }
}
