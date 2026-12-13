import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ScanSourceType, SafetyVerdict } from "../src/generated/prisma/enums";
import type { PrismaClient } from "../src/generated/prisma/client";

type SourceType = (typeof ScanSourceType)[keyof typeof ScanSourceType];
type Verdict = (typeof SafetyVerdict)[keyof typeof SafetyVerdict];

export type SeedProduct = {
  barcode: string;
  productName: string;
  brand: string;
  imageUrl: string | null;
  nutriScore: string | null;
  latestHealthScore: number;
  totalScans: number;
  safeCount: number;
  cautionCount: number;
  avoidCount: number;
  flaggedAllergens: string[];
  flaggedAdditives: string[];
};

export type SeedScanEvent = {
  id: string;
  sourceType: SourceType;
  safetyVerdict: Verdict;
  healthScore: number;
  flaggedAllergensJson: string[];
  flaggedAdditivesJson: string[];
  createdAt: Date;
};

export const seedProducts = [
  {
    barcode: "8997035563414",
    productName: "Pocari Sweat",
    brand: "Otsuka",
    imageUrl: null,
    nutriScore: null,
    latestHealthScore: 68,
    totalScans: 16,
    safeCount: 9,
    cautionCount: 6,
    avoidCount: 1,
    flaggedAllergens: [],
    flaggedAdditives: ["High Sugar"],
  },
  {
    barcode: "5449000000996",
    productName: "Coca-Cola Original",
    brand: "COCA-COLA SERVICES SA/NV",
    imageUrl:
      "https://images.openfoodfacts.org/images/products/544/900/000/0996/front_en.1129.400.jpg",
    nutriScore: "E",
    latestHealthScore: 28,
    totalScans: 24,
    safeCount: 1,
    cautionCount: 10,
    avoidCount: 13,
    flaggedAllergens: [],
    flaggedAdditives: ["High Sugar"],
  },
  {
    barcode: "3017620422003",
    productName: "Nutella",
    brand: "Ferrero, Nutella",
    imageUrl:
      "https://images.openfoodfacts.org/images/products/301/762/042/2003/front_en.879.400.jpg",
    nutriScore: "E",
    latestHealthScore: 39,
    totalScans: 18,
    safeCount: 3,
    cautionCount: 8,
    avoidCount: 7,
    flaggedAllergens: ["Hazelnuts", "Milk"],
    flaggedAdditives: ["High Sugar"],
  },
  {
    barcode: "7622210449283",
    productName: "Prince",
    brand: "LU, Prince",
    imageUrl:
      "https://images.openfoodfacts.org/images/products/762/221/044/9283/front_en.605.400.jpg",
    nutriScore: "E",
    latestHealthScore: 54,
    totalScans: 14,
    safeCount: 4,
    cautionCount: 7,
    avoidCount: 3,
    flaggedAllergens: ["Wheat", "Milk"],
    flaggedAdditives: ["Added Sugar"],
  },
  {
    barcode: "8076809513753",
    productName: "Barilla PESTO alla GENOVESE",
    brand: "Barilla",
    imageUrl:
      "https://images.openfoodfacts.org/images/products/807/680/951/3753/front_en.347.400.jpg",
    nutriScore: "E",
    latestHealthScore: 66,
    totalScans: 10,
    safeCount: 7,
    cautionCount: 2,
    avoidCount: 1,
    flaggedAllergens: ["Milk", "Pine Nuts"],
    flaggedAdditives: ["High Sodium"],
  },
  {
    barcode: "8000500037560",
    productName: "Kinder Bueno",
    brand: "Kinder",
    imageUrl:
      "https://images.openfoodfacts.org/images/products/800/050/003/7560/front_en.298.400.jpg",
    nutriScore: "E",
    latestHealthScore: 42,
    totalScans: 20,
    safeCount: 3,
    cautionCount: 8,
    avoidCount: 9,
    flaggedAllergens: ["Milk", "Hazelnuts", "Wheat"],
    flaggedAdditives: ["High Sugar"],
  },
] satisfies SeedProduct[];

const sourceTypes = [
  ScanSourceType.BARCODE,
  ScanSourceType.SEARCH,
  ScanSourceType.OCR,
  ScanSourceType.MANUAL,
];

function createSeedEventId(barcode: string, index: number): string {
  const hash = createHash("sha1")
    .update(Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex"))
    .update(`nutriscan-seed:${barcode}:${index}`)
    .digest();
  const uuid = hash.subarray(0, 16);
  uuid[6] = (uuid[6] & 0x0f) | 0x50;
  uuid[8] = (uuid[8] & 0x3f) | 0x80;
  const hex = uuid.toString("hex");

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function buildSeedScanEvents(product: SeedProduct): SeedScanEvent[] {
  const distribution: Array<[Verdict, number]> = [
    [SafetyVerdict.SAFE, product.safeCount],
    [SafetyVerdict.CAUTION, product.cautionCount],
    [SafetyVerdict.AVOID, product.avoidCount],
  ];
  let eventIndex = 0;

  return distribution.flatMap(([safetyVerdict, count]) =>
    Array.from({ length: count }, () => {
      const currentIndex = eventIndex++;
      const adjustment =
        safetyVerdict === SafetyVerdict.SAFE
          ? 2
          : safetyVerdict === SafetyVerdict.CAUTION
            ? -4
            : -12;
      const variation = (currentIndex % 5) - 2;

      return {
        id: createSeedEventId(product.barcode, currentIndex + 1),
        sourceType: sourceTypes[currentIndex % sourceTypes.length],
        safetyVerdict,
        healthScore: Math.max(0, Math.min(100, product.latestHealthScore + adjustment + variation)),
        flaggedAllergensJson: safetyVerdict === SafetyVerdict.SAFE ? [] : product.flaggedAllergens,
        flaggedAdditivesJson: safetyVerdict === SafetyVerdict.SAFE ? [] : product.flaggedAdditives,
        createdAt: new Date(Date.UTC(2026, 10, 1, currentIndex)),
      };
    }),
  );
}

export async function upsertSeedProducts(client: PrismaClient): Promise<void> {
  for (const seedProduct of seedProducts) {
    const scanEvents = buildSeedScanEvents(seedProduct);
    const lastScannedAt = scanEvents.at(-1)?.createdAt;

    if (!lastScannedAt) {
      throw new Error(`Seed product ${seedProduct.barcode} has no scan events.`);
    }

    const product = await client.scannedProduct.upsert({
      where: { barcode: seedProduct.barcode },
      update: {
        productName: seedProduct.productName,
        brand: seedProduct.brand,
        imageUrl: seedProduct.imageUrl,
        nutriScore: seedProduct.nutriScore,
        latestHealthScore: seedProduct.latestHealthScore,
        totalScans: seedProduct.totalScans,
        safeCount: seedProduct.safeCount,
        cautionCount: seedProduct.cautionCount,
        avoidCount: seedProduct.avoidCount,
        lastScannedAt,
      },
      create: {
        barcode: seedProduct.barcode,
        productName: seedProduct.productName,
        brand: seedProduct.brand,
        imageUrl: seedProduct.imageUrl,
        nutriScore: seedProduct.nutriScore,
        latestHealthScore: seedProduct.latestHealthScore,
        totalScans: seedProduct.totalScans,
        safeCount: seedProduct.safeCount,
        cautionCount: seedProduct.cautionCount,
        avoidCount: seedProduct.avoidCount,
        lastScannedAt,
      },
    });

    for (const event of scanEvents) {
      await client.scanEvent.upsert({
        where: { id: event.id },
        update: {
          productId: product.id,
          sourceType: event.sourceType,
          safetyVerdict: event.safetyVerdict,
          healthScore: event.healthScore,
          flaggedAllergensJson: event.flaggedAllergensJson,
          flaggedAdditivesJson: event.flaggedAdditivesJson,
          createdAt: event.createdAt,
        },
        create: {
          id: event.id,
          productId: product.id,
          sourceType: event.sourceType,
          safetyVerdict: event.safetyVerdict,
          healthScore: event.healthScore,
          flaggedAllergensJson: event.flaggedAllergensJson,
          flaggedAdditivesJson: event.flaggedAdditivesJson,
          createdAt: event.createdAt,
        },
      });
    }
  }
}

async function main(): Promise<void> {
  const { prisma } = await import("../src/lib/prisma");

  try {
    await upsertSeedProducts(prisma);
    console.info(`Seeded ${seedProducts.length} community products.`);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error: unknown) => {
    console.error("Failed to seed community analytics.", error);
    process.exitCode = 1;
  });
}
