import { z } from "zod";

// Create team with members (no invites - direct add)
export const createTeamRequestSchema = z.object({
  name: z
    .string()
    .min(3, { message: "Team name must be at least 3 characters" })
    .max(50, { message: "Team name too long" })
    .regex(/^[a-zA-Z0-9\s_-]+$/, {
      message: "Team name can only contain letters, numbers, spaces, hyphens and underscores",
    }),
  members: z
    .array(z.string().min(1, { message: "Invalid member ID" }))
    // 0 other members = solo "team" (rulebook allows 1-N for some events).
    // Max 49 others = 50 including you (largest rulebook team is 40).
    .max(49, { message: "Team can have at most 50 members including you" }),
});

export type CreateTeamRequestSchemaType = z.infer<typeof createTeamRequestSchema>;
