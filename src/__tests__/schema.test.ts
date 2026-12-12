import { Prisma } from "../generated/prisma/client";
import { SafetyVerdict, ScanSourceType } from "../generated/prisma/enums";

describe("Prisma schema", () => {
  it("exposes the community analytics models", () => {
    expect(Object.values(Prisma.ModelName)).toEqual(["ScannedProduct", "ScanEvent"]);
  });

  it("exposes the supported scan sources and safety verdicts", () => {
    expect(Object.values(ScanSourceType)).toEqual(["BARCODE", "SEARCH", "OCR", "MANUAL"]);
    expect(Object.values(SafetyVerdict)).toEqual(["SAFE", "CAUTION", "AVOID"]);
  });
});
