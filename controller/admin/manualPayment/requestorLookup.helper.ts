import { prisma } from "@root/prisma.js";

// ═══════════════════════════════════════════════════════════════════
// MANUAL PAYMENT REQUESTOR LOOKUP
//
// `requestedBy` on a ManualPaymentRequest stores the requesting admin's
// EMAIL. Legacy records stored the Admin id instead, so fall back to an
// Admin id lookup when the value is not an email.
// ═══════════════════════════════════════════════════════════════════

export interface ManualPaymentRequestor {
  email: string;
  firstName: string | null;
  lastName: string | null;
}

export async function findManualPaymentRequestor(
  requestedBy: string,
): Promise<ManualPaymentRequestor | null> {
  if (requestedBy.includes("@")) {
    return prisma.user.findUnique({
      where: { email: requestedBy },
      select: { email: true, firstName: true, lastName: true },
    });
  }

  // Legacy record: requestedBy holds the Admin id
  const admin = await prisma.admin.findUnique({
    where: { id: requestedBy },
    select: { user: { select: { email: true, firstName: true, lastName: true } } },
  });
  return admin?.user ?? null;
}
