import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { prisma } from "@root/prisma.js";
import { logger } from "@logger/logger.js";
import type { ContactUsRequestSchemaType } from "@schemas/user/contact.schema.js";

/**
 * POST /contact
 * Handle contact form submissions (public endpoint - no auth required)
 *
 * Stored in the existing Prisma `Contact` table (columns: id, email,
 * description). The form only sends name + email, so the name is kept in
 * `description`.
 *
 * TODO: Send email notification to admin / integrate with ticketing.
 */
const submitContact = catchAsync(
  async (
    req: VerifiedRequest<{ body: ContactUsRequestSchemaType }>,
    res: Response,
    _next: NextFunction,
  ) => {
    const { name, email } = req.validatedData;

    const contact = await prisma.contact.create({
      data: {
        email,
        description: `Contact request from: ${name}`,
      },
      select: { id: true },
    });

    logger.info("Contact submission saved", { contactId: contact.id });

    new OkResponseStrategy().handleResponse(res, {
      info: "Message sent successfully",
      success: true,
    });
  },
);

export { submitContact };
