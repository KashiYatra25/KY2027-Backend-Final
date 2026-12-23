import { z } from "zod";
import { MAX_TEAM_SIZE } from "@constants/pass.constants.js";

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
    // The creator is added automatically, so allow MAX_TEAM_SIZE - 1 others.
    .max(MAX_TEAM_SIZE - 1, {
      message: `Team can have at most ${MAX_TEAM_SIZE} members including you`,
    }),
});

export type CreateTeamRequestSchemaType = z.infer<typeof createTeamRequestSchema>;
