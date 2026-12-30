// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";
import { forNetwork, segment } from "./kn-lifecycle.js";

export type BusinessRuleTargetKind = "object_type" | "action_type";
export type BusinessRuleLinkRef = { kind: BusinessRuleTargetKind; id: string };
/** `missing` is set when the target no longer exists in the published network. */
export type BusinessRuleLink = BusinessRuleLinkRef & { name?: string; missing?: boolean };
export type BusinessAccount = { id: string; type: string };

export type BusinessRule = {
  id: string;
  kn_id: string;
  no: number;
  /** The number as agents cite it, such as R-001. Requests take `id`, not this. */
  code: string;
  title: string;
  title_by_ai: boolean;
  text: string;
  source: string;
  /** YYYY-MM-DD, or empty when the rule is in effect at once. */
  effective_date: string;
  enabled: boolean;
  revision: number;
  links: BusinessRuleLink[];
  create_by: BusinessAccount;
  create_time: number;
  update_by: BusinessAccount;
  update_time: number;
};

export type BusinessRuleQuery = {
  keyword?: string;
  enabled?: boolean;
  object_type_id?: string;
  action_type_id?: string;
  /** Only rules with a link whose target no longer exists. */
  missing_link?: boolean;
  offset?: number;
  limit?: number;
};

type RuleFields = {
  text: string;
  title?: string;
  title_by_ai?: boolean;
  source?: string;
  effective_date?: string;
  enabled?: boolean;
};
export type BusinessRuleCreate = RuleFields & { links?: BusinessRuleLinkRef[] };
/** Replaces title, text, source and date: a field left out is cleared. */
export type BusinessRuleUpdate = RuleFields & { revision: number };

export type BusinessRuleRevision = Pick<
  BusinessRule,
  | "revision"
  | "title"
  | "text"
  | "source"
  | "effective_date"
  | "enabled"
  | "links"
  | "update_by"
  | "update_time"
> & { op: "create" | "update" | "link" | "unlink" | "restore" | "delete" };

export type BusinessRuleConversionInput = {
  target_kind: "logic_property" | "metric" | "action_policy" | "action_type";
  target_id: string;
  target_name?: string;
  rule_revision?: number;
};
export type BusinessRuleConversion = Required<BusinessRuleConversionInput> & {
  id: string;
  rule_id: string;
  kn_id: string;
  /** Whether the rule text changed after `rule_revision`. */
  rule_changed: boolean;
  create_by: BusinessAccount;
  create_time: number;
};

export type BusinessRuleSettings = {
  rule_review: boolean;
  /** Whether the caller may enable rules while review is on. */
  reviewer: boolean;
  update_by: BusinessAccount;
  update_time: number;
};

export function knBusinessRules(ctx: RequestContext, knId: string) {
  const call = forNetwork(ctx, knId);
  const rulePath = (ruleId: string) => `/business-rules/${segment(ruleId)}`;
  const settingsPath = "/business-knowledge/settings";
  return {
    list: (query?: BusinessRuleQuery) =>
      call<{ entries: BusinessRule[]; total_count: number }>("/business-rules", { query }),
    get: (ruleId: string) => call<BusinessRule>(rulePath(ruleId)),
    create: (body: BusinessRuleCreate) =>
      call<BusinessRule>("/business-rules", { method: "POST", body }),
    update: (ruleId: string, body: BusinessRuleUpdate) =>
      call<BusinessRule>(rulePath(ruleId), { method: "PUT", body }),
    delete: (ruleId: string) => call<void>(rulePath(ruleId), { method: "DELETE" }),
    link: (ruleId: string, target: BusinessRuleLinkRef) =>
      call<BusinessRule>(`${rulePath(ruleId)}/links`, { method: "POST", body: target }),
    unlink: (ruleId: string, target: BusinessRuleLinkRef) =>
      call<BusinessRule>(
        `${rulePath(ruleId)}/links/${segment(target.kind)}/${segment(target.id)}`,
        { method: "DELETE" },
      ),
    revisions: (ruleId: string) =>
      call<{ entries: BusinessRuleRevision[] }>(`${rulePath(ruleId)}/revisions`),
    /** `current` is the rule's present revision; a stale one is refused with 409. */
    restore: (ruleId: string, revision: number, current: number) =>
      call<BusinessRule>(`${rulePath(ruleId)}/revisions/${segment(revision)}/restore`, {
        method: "POST",
        body: { revision: current },
      }),
    conversions: (ruleId: string) =>
      call<{ entries: BusinessRuleConversion[] }>(`${rulePath(ruleId)}/conversions`),
    /** Records what a rule was turned into; it does not create the configuration. */
    recordConversion: (ruleId: string, body: BusinessRuleConversionInput) =>
      call<BusinessRuleConversion>(`${rulePath(ruleId)}/conversions`, { method: "POST", body }),
    deleteConversion: (ruleId: string, conversionId: string) =>
      call<void>(`${rulePath(ruleId)}/conversions/${segment(conversionId)}`, { method: "DELETE" }),
    settings: () => call<BusinessRuleSettings>(settingsPath),
    saveSettings: (body: { rule_review: boolean }) =>
      call<BusinessRuleSettings>(settingsPath, { method: "PUT", body }),
  };
}
