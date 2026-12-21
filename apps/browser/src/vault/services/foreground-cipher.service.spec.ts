import { mock } from "jest-mock-extended";
import { BehaviorSubject, firstValueFrom, of, Subject } from "rxjs";

import { Message, MessageListener } from "@bitwarden/common/platform/messaging";
import { StateProvider } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { CipherService } from "@bitwarden/common/vault/services/cipher.service";
import { CipherListView } from "@bitwarden/sdk-internal";

import { BrowserApi } from "../../platform/browser/browser-api";

import {
  CIPHER_LIST_VIEWS_CHANGED,
  ForegroundCipherService,
  GET_CIPHER_LIST_VIEWS,
} from "./foreground-cipher.service";

/** Position of `stateProvider` in the `CipherService` constructor. */
const STATE_PROVIDER_ARG = 9;

describe("ForegroundCipherService", () => {
  const userId = "user-id" as UserId;
  let messages$: Subject<Message<Record<string, unknown>>>;
  let sendMessageWithResponse: jest.SpyInstance;
  let service: ForegroundCipherService;
  let ciphersState$: BehaviorSubject<Record<string, unknown>>;

  const listViews = (name: string) => [{ id: "cipher-id", name }] as unknown as CipherListView[];

  beforeEach(() => {
    messages$ = new Subject();
    sendMessageWithResponse = jest
      .spyOn(BrowserApi, "sendMessageWithResponse")
      .mockResolvedValue({ result: listViews("first") });

    // Only the list-view stream is under test; the inherited dependencies stay mocks.
    const cipherServiceDeps = Array.from({ length: 14 }, () =>
      mock<any>(),
    ) as ConstructorParameters<typeof CipherService>;
    ciphersState$ = new BehaviorSubject({});
    cipherServiceDeps[STATE_PROVIDER_ARG] = {
      activeUserId$: of(userId),
      getUser: () => ({ state$: ciphersState$ }),
      setUserState: async () => {},
    } as unknown as StateProvider;
    service = new ForegroundCipherService(new MessageListener(messages$), ...cipherServiceDeps);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("takes the list views from the background instead of decrypting them", async () => {
    const views = await firstValueFrom(service.cipherListViewsIncludingRestricted$(userId));

    expect(views).toEqual(listViews("first"));
    expect(sendMessageWithResponse).toHaveBeenCalledWith(GET_CIPHER_LIST_VIEWS, { userId });
  });

  it("fetches again when the background announces new list views", async () => {
    const emitted: (CipherListView[] | null)[] = [];
    service.cipherListViewsIncludingRestricted$(userId).subscribe((views) => emitted.push(views));
    await Promise.resolve();

    sendMessageWithResponse.mockResolvedValue({ result: listViews("second") });
    messages$.next({ command: CIPHER_LIST_VIEWS_CHANGED });
    await Promise.resolve();
    await Promise.resolve();

    expect(emitted.at(-1)).toEqual(listViews("second"));
    expect(sendMessageWithResponse).toHaveBeenCalledTimes(2);
  });

  it("ignores the overlay's updateOverlayCiphers, which nothing sends anymore", async () => {
    service.cipherListViewsIncludingRestricted$(userId).subscribe();
    await Promise.resolve();

    messages$.next({ command: "updateOverlayCiphers" });
    await Promise.resolve();

    expect(sendMessageWithResponse).toHaveBeenCalledTimes(1);
  });

  it("waits for the background's announcement when the background did not answer", async () => {
    // Chrome calls back without a response when no listener is registered yet.
    sendMessageWithResponse.mockResolvedValueOnce(undefined);
    const emitted: (CipherListView[] | null)[] = [];
    service.cipherListViewsIncludingRestricted$(userId).subscribe((views) => emitted.push(views));
    await Promise.resolve();
    expect(emitted).toEqual([null]);

    messages$.next({ command: CIPHER_LIST_VIEWS_CHANGED });
    await Promise.resolve();
    await Promise.resolve();

    expect(emitted.at(-1)).toEqual(listViews("first"));
  });

  it("drops its copy of the list views when the cache is cleared", async () => {
    const emitted: (CipherListView[] | null)[] = [];
    service.cipherListViewsIncludingRestricted$(userId).subscribe((views) => emitted.push(views));
    await Promise.resolve();

    jest.spyOn(CipherService.prototype, "clearCache").mockResolvedValue(undefined);
    await service.clearCache(userId);
    await Promise.resolve();

    expect(emitted).toEqual([listViews("first"), null]);
    expect(sendMessageWithResponse).toHaveBeenCalledTimes(1);
  });

  // A save that changes nothing stored, e.g. a move to the same folder, is not announced.
  it("keeps the list views after a save that leaves the stored ciphers unchanged", async () => {
    jest.useFakeTimers();
    const emitted: (CipherListView[] | null)[] = [];
    service.cipherListViewsIncludingRestricted$(userId).subscribe((views) => emitted.push(views));
    await Promise.resolve();

    jest.spyOn(CipherService.prototype, "clearCache").mockResolvedValue(undefined);
    jest.spyOn(service["cipherSdkService"], "createWithServer").mockResolvedValue(new CipherView());
    await service.createWithServer(new CipherView(), userId);
    jest.runAllTimers();
    await Promise.resolve();

    expect(emitted).toEqual([listViews("first"), null, listViews("first")]);
  });

  // The background still holds the old list views until it announces the new ones.
  it("does not fetch again after a save that changes the stored ciphers", async () => {
    jest.useFakeTimers();
    service.cipherListViewsIncludingRestricted$(userId).subscribe();
    await Promise.resolve();

    jest.spyOn(CipherService.prototype, "clearCache").mockResolvedValue(undefined);
    jest.spyOn(service["cipherSdkService"], "createWithServer").mockImplementation(async () => {
      ciphersState$.next({ "cipher-id": {} });
      return new CipherView();
    });
    await service.createWithServer(new CipherView(), userId);
    jest.runAllTimers();
    await Promise.resolve();

    expect(sendMessageWithResponse).toHaveBeenCalledTimes(1);
  });

  it("does not fetch the old list views during a save that follows an unchanged save", async () => {
    jest.useFakeTimers();
    const emitted: (CipherListView[] | null)[] = [];
    service.cipherListViewsIncludingRestricted$(userId).subscribe((views) => emitted.push(views));
    await jest.advanceTimersByTimeAsync(0);
    const sdk = service["cipherSdkService"];
    jest.spyOn(sdk, "moveManyWithServer").mockResolvedValue(undefined);
    jest.spyOn(sdk, "createWithServer").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      ciphersState$.next({ "cipher-id": {} });
      return new CipherView();
    });

    await service.moveManyWithServer(["cipher-id"], "same-folder", userId);
    await jest.advanceTimersByTimeAsync(500);
    const save = service.createWithServer(new CipherView(), userId);
    await jest.advanceTimersByTimeAsync(1500);
    await save;

    // The background has not announced the new list views yet.
    expect(emitted.at(-1)).toBeNull();
  });

  it("keeps list views the background announces while the base clear runs", async () => {
    const emitted: (CipherListView[] | null)[] = [];
    service.cipherListViewsIncludingRestricted$(userId).subscribe((views) => emitted.push(views));
    await Promise.resolve();

    let finishBaseClear: () => void = () => {};
    jest
      .spyOn(CipherService.prototype, "clearCache")
      .mockReturnValue(new Promise<void>((resolve) => (finishBaseClear = resolve)));
    const clearing = service.clearCache(userId);

    sendMessageWithResponse.mockResolvedValue({ result: listViews("second") });
    messages$.next({ command: CIPHER_LIST_VIEWS_CHANGED });
    await Promise.resolve();
    await Promise.resolve();
    finishBaseClear();
    await clearing;

    expect(emitted.at(-1)).toEqual(listViews("second"));
  });

  // A failed save writes nothing, so the background never announces new list views.
  it("keeps the list views after a save to the server fails", async () => {
    const emitted: (CipherListView[] | null)[] = [];
    service.cipherListViewsIncludingRestricted$(userId).subscribe((views) => emitted.push(views));
    await Promise.resolve();
    expect(emitted.at(-1)).toEqual(listViews("first"));

    jest.spyOn(CipherService.prototype, "clearCache").mockResolvedValue(undefined);
    jest
      .spyOn(service["cipherSdkService"], "createWithServer")
      .mockRejectedValue(new Error("Failed to fetch"));
    await expect(service.createWithServer(new CipherView(), userId)).rejects.toThrow();
    await Promise.resolve();

    expect(emitted.at(-1)).toEqual(listViews("first"));
  });
});
