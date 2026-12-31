import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { catalogStreamsWorkflow } from "../catalogStreamsWorkflow";
import { prepareCatalogStreamRunStep } from "../prepareCatalogStreamRunStep";
import { fetchCatalogStreamTrackStep } from "../fetchCatalogStreamTrackStep";
import { writeCatalogStreamTrackStep } from "../writeCatalogStreamTrackStep";
import { markCatalogStreamRunStep } from "../markCatalogStreamRunStep";
vi.mock("../prepareCatalogStreamRunStep", () => ({
  prepareCatalogStreamRunStep: vi
    .fn()
    .mockResolvedValue({ songs: [{ isrc: "USAAA2400001" }, { isrc: "USAAA2400002" }] }),
}));
vi.mock("../fetchCatalogStreamTrackStep", () => ({ fetchCatalogStreamTrackStep: vi.fn() }));
vi.mock("../writeCatalogStreamTrackStep", () => ({
  writeCatalogStreamTrackStep: vi.fn().mockResolvedValue(true),
}));
vi.mock("../markCatalogStreamRunStep", () => ({ markCatalogStreamRunStep: vi.fn() }));

// The Workflow SDK creates the step rejection outside the workflow's JS realm.
const StepError = runInNewContext("Error") as ErrorConstructor;
const observed = {
  state: "partial" as const,
  days: [{ date: "2026-09-01", streams: 0 }],
  provider_recording_id: "recording",
  source_hash: "hash",
  retrieved_at: "2026-09-03T09:00:00Z",
};

describe("catalogStreamsWorkflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchCatalogStreamTrackStep).mockReset();
    vi.mocked(writeCatalogStreamTrackStep).mockResolvedValue(true);
  });

  it.each([
    "Luminate authentication unavailable (HTTP 401)",
    "Luminate authentication unavailable (HTTP 403)",
    "Luminate recording unavailable (HTTP 401)",
    "Luminate recording unavailable (HTTP 403)",
    "Luminate is not configured",
  ])("stops a replayed shared failure before writing a track: %s", async message => {
    const failure = new StepError(message);
    expect(failure).not.toBeInstanceOf(Error);
    vi.mocked(fetchCatalogStreamTrackStep).mockRejectedValue(failure);
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(1);
    expect(writeCatalogStreamTrackStep).not.toHaveBeenCalled();
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith(
      "run",
      "failed",
      "provider_authentication_failed",
    );
  });

  it("retains prior observations but stops on a later shared rejection", async () => {
    vi.mocked(fetchCatalogStreamTrackStep)
      .mockResolvedValueOnce(observed)
      .mockRejectedValueOnce(new StepError("Luminate authentication unavailable (HTTP 401)"));
    await catalogStreamsWorkflow("run");
    expect(writeCatalogStreamTrackStep).toHaveBeenCalledExactlyOnceWith(
      "run",
      "USAAA2400001",
      observed,
    );
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith(
      "run",
      "failed",
      "provider_authentication_failed",
    );
  });

  it.each(["Catalog stream run revoked", "Recording removed from catalog"])(
    "cancels a replayed fetch when access changes: %s",
    async message => {
      vi.mocked(fetchCatalogStreamTrackStep).mockRejectedValue(new StepError(message));
      await catalogStreamsWorkflow("run");
      expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(1);
      expect(writeCatalogStreamTrackStep).not.toHaveBeenCalled();
      expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith("run", "cancelled");
    },
  );

  it("cancels a replayed revocation during preparation", async () => {
    vi.mocked(prepareCatalogStreamRunStep).mockRejectedValueOnce(
      new StepError("Catalog stream run revoked"),
    );
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).not.toHaveBeenCalled();
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith("run", "cancelled");
  });

  it("cancels when membership is revoked during a write", async () => {
    vi.mocked(fetchCatalogStreamTrackStep).mockResolvedValue(observed);
    vi.mocked(writeCatalogStreamTrackStep).mockRejectedValueOnce(
      new StepError("Recording removed from catalog"),
    );
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(1);
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith("run", "cancelled");
  });

  it("fails on storage errors without leaking their contents", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    vi.mocked(fetchCatalogStreamTrackStep).mockResolvedValue(observed);
    vi.mocked(writeCatalogStreamTrackStep).mockRejectedValueOnce(new StepError("private detail"));
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(1);
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith(
      "run",
      "failed",
      "collection_failed_or_revoked",
    );
    expect(log).toHaveBeenCalledExactlyOnceWith("[catalogStreamsWorkflow] collection failed", {
      runId: "run",
    });
  });

  it("fails a fully exhausted run without storing or logging rejection details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    vi.mocked(fetchCatalogStreamTrackStep)
      .mockRejectedValueOnce(new StepError("private upstream body"))
      .mockRejectedValueOnce({ message: { detail: "private upstream body" } });
    await catalogStreamsWorkflow("run");
    expect(vi.mocked(writeCatalogStreamTrackStep).mock.calls).toEqual([
      ["run", "USAAA2400001", { state: "failed" }],
      ["run", "USAAA2400002", { state: "failed" }],
    ]);
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith(
      "run",
      "failed",
      "collection_failed_or_revoked",
    );
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    "Luminate authentication temporarily unavailable",
    "Luminate authentication unavailable (HTTP 408)",
  ])("keeps a reported zero after an isolated step failure: %s", async message => {
    vi.mocked(fetchCatalogStreamTrackStep)
      .mockRejectedValueOnce(new StepError(message))
      .mockResolvedValueOnce(observed);
    await catalogStreamsWorkflow("run");
    expect(writeCatalogStreamTrackStep).toHaveBeenNthCalledWith(1, "run", "USAAA2400001", {
      state: "failed",
    });
    expect(writeCatalogStreamTrackStep).toHaveBeenLastCalledWith("run", "USAAA2400002", observed);
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith("run", "partial");
  });

  it.each([
    "Luminate authentication temporarily unavailable",
    "Luminate authentication unavailable (HTTP 408)",
  ])("fails the collection after every login exhausts retries: %s", async message => {
    vi.mocked(fetchCatalogStreamTrackStep).mockRejectedValue(new StepError(message));
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(2);
    expect(writeCatalogStreamTrackStep).toHaveBeenCalledTimes(2);
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith(
      "run",
      "failed",
      "collection_failed_or_revoked",
    );
  });

  it("completes an empty catalog without a fetch", async () => {
    vi.mocked(prepareCatalogStreamRunStep).mockResolvedValueOnce({ songs: [], total_count: 0 });
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).not.toHaveBeenCalled();
    expect(markCatalogStreamRunStep).toHaveBeenCalledExactlyOnceWith("run", "complete");
  });
  it("stops a catalog-wide authentication failure before querying every song", async () => {
    vi.mocked(fetchCatalogStreamTrackStep).mockRejectedValueOnce(
      new Error("Luminate authentication unavailable (HTTP 403)"),
    );
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(1);
    expect(markCatalogStreamRunStep).toHaveBeenLastCalledWith(
      "run",
      "failed",
      "provider_authentication_failed",
    );
    vi.clearAllMocks();
  });
  it("isolates exhausted provider failures and continues remaining songs", async () => {
    vi.mocked(fetchCatalogStreamTrackStep)
      .mockRejectedValueOnce(new Error("provider failed"))
      .mockResolvedValueOnce({ state: "unavailable" });
    await catalogStreamsWorkflow("run");
    expect(writeCatalogStreamTrackStep).toHaveBeenCalledWith("run", "USAAA2400001", {
      state: "failed",
    });
    expect(writeCatalogStreamTrackStep).toHaveBeenCalledWith("run", "USAAA2400002", {
      state: "unavailable",
    });
    expect(markCatalogStreamRunStep).toHaveBeenLastCalledWith("run", "partial");
  });
  it("keeps exhausted temporary auth outages isolated", async () => {
    vi.mocked(fetchCatalogStreamTrackStep)
      .mockRejectedValueOnce(new Error("Luminate authentication temporarily unavailable"))
      .mockResolvedValueOnce({ state: "unavailable" });
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(2);
    expect(markCatalogStreamRunStep).toHaveBeenLastCalledWith("run", "partial");
  });
  it("stops repeated recording authorization failure", async () => {
    vi.mocked(fetchCatalogStreamTrackStep).mockRejectedValueOnce(
      new Error("Luminate recording unavailable (HTTP 401)"),
    );
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(1);
    expect(markCatalogStreamRunStep).toHaveBeenLastCalledWith(
      "run",
      "failed",
      "provider_authentication_failed",
    );
  });
  it("marks preparation revocation cancelled", async () => {
    vi.mocked(prepareCatalogStreamRunStep).mockRejectedValueOnce(
      new Error("Catalog stream run revoked"),
    );
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).not.toHaveBeenCalled();
    expect(markCatalogStreamRunStep).toHaveBeenLastCalledWith("run", "cancelled");
  });
  it("stops after a revocation fence refuses a write", async () => {
    vi.clearAllMocks();
    vi.mocked(fetchCatalogStreamTrackStep).mockResolvedValue({ state: "unavailable" });
    vi.mocked(writeCatalogStreamTrackStep).mockResolvedValue(false);
    await catalogStreamsWorkflow("run");
    expect(fetchCatalogStreamTrackStep).toHaveBeenCalledTimes(1);
    expect(markCatalogStreamRunStep).toHaveBeenLastCalledWith("run", "cancelled");
  });
});
