import type { UserProfile } from "../types.js";
import {
  searchCatalogDishes,
  type GroundedDishSource,
} from "../services/catalogSearchService.js";

export type RetrievalMode = "keyword" | "not_applicable";

export interface FoodRetrievalResult {
  mode: RetrievalMode;
  reason?: string;
  sources: GroundedDishSource[];
}

function isOrderManagementTurn(message: string): boolean {
  const text = message.trim().toLowerCase();
  return (
    /^(yes|yeah|yep|no|nope|confirm|confirmed|go ahead|do it|place it|cancel it)\b/.test(text) ||
    /\b(show|view|track|cancel|check)\b.{0,32}\b(order|cart|delivery|status)\b/.test(text)
  );
}

export async function retrieveFoodEvidence(input: {
  query: string;
  profile: UserProfile;
  limit?: number;
}): Promise<FoodRetrievalResult> {
  if (isOrderManagementTurn(input.query)) {
    return { mode: "not_applicable", sources: [] };
  }

  return {
    mode: "keyword",
    sources: searchCatalogDishes({
      query: input.query,
      profile: input.profile,
      limit: input.limit,
    }),
  };
}

