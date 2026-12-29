import { z } from "zod";
import {
  isoTimestampSchema,
  learnedRuleScopeSchema,
  MESSAGING_LIMITS,
  modelProfileSchema,
} from "@/shared/customer-messaging/contracts";

export const updateOperatorPrefsInputSchema = z.object({
  panelOpen: z.boolean().optional(),
  panelWidth: z.number().int().min(300).max(600).optional(),
  muted: z.boolean().optional(),
  defaultFilter: z.enum(["all", "open", "pending_reply", "resolved"]).optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: "Indica al menos una preferencia de panel para actualizar." },
);
export type UpdateOperatorPrefsInput = z.infer<typeof updateOperatorPrefsInputSchema>;

export const saveDraftConfigurationInputSchema = z.object({
  expectedVersionNumber: z.number().int().positive().nullable().optional(),
  expectedUpdatedAt: isoTimestampSchema.nullable().optional(),
  baseInstructions: z.string().max(MESSAGING_LIMITS.maxInstructionsText).optional(),
  identityTone: z.string().max(2000).optional(),
  workshopHours: z.string().max(1000).optional(),
  publicKnowledge: z.string().max(MESSAGING_LIMITS.maxPublicKnowledgeText).optional(),
  clarificationRules: z.string().max(4000).optional(),
  escalationRules: z.string().max(4000).optional(),
  modelProfileId: z.string().trim().min(1).max(80).nullable().optional(),
  modelProfiles: z.array(modelProfileSchema).max(12).optional(),
  groupingWindowSeconds: z.number().int()
    .min(MESSAGING_LIMITS.minGroupingWindowSeconds)
    .max(MESSAGING_LIMITS.maxGroupingWindowSeconds)
    .optional(),
  maxConcurrency: z.number().int()
    .min(MESSAGING_LIMITS.minMaxConcurrency)
    .max(MESSAGING_LIMITS.maxMaxConcurrency)
    .optional(),
  aiTimeoutMs: z.number().int()
    .min(MESSAGING_LIMITS.minAiTimeoutMs)
    .max(MESSAGING_LIMITS.maxAiTimeoutMs)
    .optional(),
  proposalsPaused: z.boolean().optional(),
  changeReason: z.string().trim().max(MESSAGING_LIMITS.maxReasonText).optional(),
}).strict().refine(
  (value) => {
    const editableKeys = Object.keys(value).filter(
      (key) => key !== "expectedVersionNumber" && key !== "expectedUpdatedAt",
    );
    return editableKeys.length > 0;
  },
  { message: "Indica al menos un campo de configuración para guardar en el borrador." },
);
export type SaveDraftConfigurationInput = z.infer<typeof saveDraftConfigurationInputSchema>;

export const patchPanelPrefsEnvelopeSchema = z.object({
  panelPrefs: updateOperatorPrefsInputSchema,
}).strict();

export const patchDraftEnvelopeSchema = z.object({
  draft: saveDraftConfigurationInputSchema,
}).strict();

export const testConfigurationInputSchema = z.object({
  versionNumber: z.number().int().positive().nullable().optional(),
  sampleCustomerMessage: z.string().trim().min(1).max(1000),
  sampleOrderStatus: z.enum(["none", "single_ready", "multiple_orders", "ambiguous_customer"]).default("single_ready"),
  modelProfileId: z.string().trim().min(1).max(80).nullable().optional(),
}).strict();
export type TestConfigurationInput = z.infer<typeof testConfigurationInputSchema>;

export const publishConfigurationInputSchema = z.object({
  versionNumber: z.number().int().positive().optional(),
  expectedUpdatedAt: isoTimestampSchema.nullable().optional(),
  changeReason: z.string().trim().max(MESSAGING_LIMITS.maxReasonText).optional(),
}).strict();
export type PublishConfigurationInput = z.infer<typeof publishConfigurationInputSchema>;

export const rollbackConfigurationInputSchema = z.object({
  targetVersionNumber: z.number().int().positive(),
  reason: z.string().trim().min(3).max(MESSAGING_LIMITS.maxReasonText),
}).strict();
export type RollbackConfigurationInput = z.infer<typeof rollbackConfigurationInputSchema>;

export const listRulesQuerySchema = z.object({
  status: z.enum(["all", "draft", "active", "disabled"]).default("all"),
  scope: z.enum(["all", "global", "repair_type", "brand", "customer_faq"]).default("all"),
}).strict();
export type ListRulesQuery = z.infer<typeof listRulesQuerySchema>;

export const createLearnedRuleInputSchema = z.object({
  mode: z.enum(["single_case_correction", "permanent_rule"]),
  scope: learnedRuleScopeSchema.default("global"),
  scopeValue: z.string().trim().max(120).default(""),
  instructionText: z.string().trim().min(5).max(MESSAGING_LIMITS.maxRuleText),
  reason: z.string().trim().min(3).max(MESSAGING_LIMITS.maxReasonText),
  sourceConversationId: z.number().int().positive().nullable().optional(),
}).strict();
export type CreateLearnedRuleInput = z.infer<typeof createLearnedRuleInputSchema>;

export const updateLearnedRuleInputSchema = z.union([
  z.object({
    action: z.literal("activate"),
    expectedVersion: z.number().int().positive().optional(),
    confirmedSynthesizedRule: z.boolean().refine(
      (value) => value === true,
      { message: "Debes confirmar explícitamente la regla sintetizada antes de activarla." },
    ),
  }).strict(),
  z.object({
    action: z.literal("disable"),
    expectedVersion: z.number().int().positive().optional(),
    reason: z.string().trim().min(3).max(MESSAGING_LIMITS.maxReasonText).optional(),
  }).strict(),
  z.object({
    action: z.literal("edit"),
    expectedVersion: z.number().int().positive().optional(),
    scope: learnedRuleScopeSchema.optional(),
    scopeValue: z.string().trim().max(120).optional(),
    instructionText: z.string().trim().min(5).max(MESSAGING_LIMITS.maxRuleText).optional(),
    reason: z.string().trim().min(3).max(MESSAGING_LIMITS.maxReasonText).optional(),
  }).strict(),
]).superRefine((value, context) => {
  if (value.action === "edit"
    && value.scope === undefined
    && value.scopeValue === undefined
    && value.instructionText === undefined
    && value.reason === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Indica al menos un campo a editar en la regla.",
    });
  }
});
export type UpdateLearnedRuleInput = z.infer<typeof updateLearnedRuleInputSchema>;
