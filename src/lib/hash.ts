import { createHash } from "node:crypto";

type DietaryProfile = {
  allergens: string[];
  dietaryRules: string[];
  avoidIngredients: string[];
};

function normalizeText(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeProfileValues(values: string[]): string[] {
  return [...new Set(values.map(normalizeText).filter(Boolean))].sort();
}

export function hashScanInput(
  normalizedIngredients: string,
  dietaryProfile: DietaryProfile,
): string {
  const canonicalInput = JSON.stringify({
    ingredients: normalizeText(normalizedIngredients),
    profile: {
      allergens: normalizeProfileValues(dietaryProfile.allergens),
      dietaryRules: normalizeProfileValues(dietaryProfile.dietaryRules),
      avoidIngredients: normalizeProfileValues(dietaryProfile.avoidIngredients),
    },
  });

  return createHash("sha256").update(canonicalInput).digest("hex");
}

export function normalizeProductKey(
  barcode: string | null | undefined,
  productName: string,
): string {
  const normalizedBarcode = barcode?.replace(/\s+/g, "");
  if (normalizedBarcode) return normalizedBarcode;

  const slug = normalizeText(productName)
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-|-$/g, "");
  if (!slug) throw new TypeError("productName must contain letters or numbers.");

  return `slug:${slug}`;
}
