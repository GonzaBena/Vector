import { z } from "zod";
import {
  ArtboardSchema,
  AssetSchema,
  ColorSchema,
  LayerSchema,
  SceneNodeSchema,
  VariableSchema,
} from "../model/schema";
import { CommandError, type Command } from "./types";

const id = z.string();
const index = z.number().int().optional();

// Patches are validated deeply (ranges, unknown keys) by applyCommand, like updateNode.
const patch = z.record(z.string(), z.unknown());

// Shape-only: deep checks (unknown keys, ranges, tree rules) stay in applyCommand.
const BaseCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("createNode"), parentId: id, index, node: SceneNodeSchema }),
  z.object({ type: z.literal("updateNode"), id, patch }),
  z.object({ type: z.literal("deleteNode"), id }),
  z.object({ type: z.literal("moveNode"), id, parentId: id, index: z.number().int() }),
  z.object({ type: z.literal("createLayer"), layer: LayerSchema, index }),
  z.object({ type: z.literal("updateLayer"), id, patch }),
  z.object({ type: z.literal("deleteLayer"), id }),
  z.object({ type: z.literal("moveLayer"), id, index: z.number().int() }),
  z.object({ type: z.literal("addVariable"), variable: VariableSchema, index }),
  z.object({
    type: z.literal("setVariable"),
    name: z.string(),
    value: z.union([z.string(), z.number(), ColorSchema]),
  }),
  z.object({ type: z.literal("removeVariable"), name: z.string() }),
  z.object({ type: z.literal("addAsset"), asset: AssetSchema }),
  z.object({ type: z.literal("removeAsset"), id }),
  z.object({ type: z.literal("updateDocument"), patch }),
  z.object({ type: z.literal("addArtboard"), artboard: ArtboardSchema, index }),
  z.object({ type: z.literal("removeArtboard"), id }),
  z.object({ type: z.literal("updateArtboard"), id, patch }),
  z.object({
    type: z.literal("batch"),
    label: z.string().optional(),
    get commands(): z.ZodArray<z.ZodType<Command>> {
      return z.array(CommandSchema);
    },
  }),
]);

export const CommandSchema: z.ZodType<Command> = BaseCommandSchema as unknown as z.ZodType<Command>;

/** Checks the shape of an untrusted command. Returns `input` unchanged (extra keys are left for applyCommand). */
export function validateCommand(input: unknown): Command {
  const r = CommandSchema.safeParse(input);
  if (!r.success) {
    const issue = r.error.issues[0];
    const path = issue && issue.path.length ? issue.path.map(String).join(".") : "(command)";
    throw new CommandError("INVALID_COMMAND", `${path}: ${issue?.message ?? "invalid command"}`);
  }
  return input as Command;
}
