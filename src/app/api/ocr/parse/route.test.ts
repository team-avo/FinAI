import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSessionOrg } from "@/lib/auth/session-org";
import { parseBillFromBuffer } from "@/lib/ocr/bill-parser";
import { POST } from "./route";

vi.mock("@/lib/auth/session-org", () => ({ getSessionOrg: vi.fn() }));
vi.mock("@/lib/ocr/bill-parser", () => ({ parseBillFromBuffer: vi.fn() }));

const BILL_BYTES = "fake image bytes";

function uploadRequest(file?: File) {
  const body = new FormData();
  if (file) body.append("file", file);
  return new NextRequest("http://localhost/api/ocr/parse", { method: "POST", body });
}

function billFile() {
  return new File([BILL_BYTES], "bill.png", { type: "image/png" });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("POST /api/ocr/parse", () => {
  describe("signed out", () => {
    beforeEach(() => {
      vi.mocked(getSessionOrg).mockResolvedValue(null);
    });

    it("returns 401 without reading the upload or calling the parser", async () => {
      const req = uploadRequest(billFile());
      const formData = vi.spyOn(req, "formData");

      const res = await POST(req);

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Unauthorized" });
      expect(formData).not.toHaveBeenCalled();
      expect(req.bodyUsed).toBe(false);
      expect(parseBillFromBuffer).not.toHaveBeenCalled();
    });
  });

  describe("signed in", () => {
    beforeEach(() => {
      const session = { userId: "user-1", orgId: "org-1", role: "owner" as const };
      vi.mocked(getSessionOrg).mockResolvedValue(session);
    });

    it("parses the uploaded bill and returns the result", async () => {
      const parsed = { vendorName: "Swiggy", amount: 450, confidence: "high" as const };
      vi.mocked(parseBillFromBuffer).mockResolvedValue(parsed);

      const req = uploadRequest(billFile());
      const res = await POST(req);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(parsed);
      expect(getSessionOrg).toHaveBeenCalledWith(req);
      expect(parseBillFromBuffer).toHaveBeenCalledTimes(1);
      expect(parseBillFromBuffer).toHaveBeenCalledWith(Buffer.from(BILL_BYTES), "image/png");
    });

    it("still returns 400 when no file is attached", async () => {
      const res = await POST(uploadRequest());

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "No file provided" });
      expect(parseBillFromBuffer).not.toHaveBeenCalled();
    });
  });
});
