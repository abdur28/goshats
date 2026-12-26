import type { DisputeReason, DisputeStatus } from "@goshats/types";

export const PROBLEM_REASONS: { value: DisputeReason; label: string }[] = [
  { value: "not_delivered", label: "It was never delivered" },
  { value: "item_damaged", label: "Something is damaged" },
  { value: "item_missing", label: "Something is missing" },
  { value: "wrong_item", label: "The wrong item arrived" },
  { value: "rider_behaviour", label: "The rider's behaviour" },
  { value: "other", label: "Something else" },
];

export const PROBLEM_STATUS: Record<DisputeStatus, string> = {
  open: "We got your report and will answer soon.",
  under_review: "We are looking into it.",
  resolved: "Resolved",
  dismissed: "Closed",
};
