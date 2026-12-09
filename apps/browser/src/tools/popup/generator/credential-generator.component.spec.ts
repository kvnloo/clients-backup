import { ChangeDetectionStrategy, Component, input, NO_ERRORS_SCHEMA, Pipe } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";

import { BrowserApi } from "../../../platform/browser/browser-api";

import { CredentialGeneratorComponent } from "./credential-generator.component";

@Component({
  selector: "tools-credential-generator",
  template: "",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MockGeneratorComponent {
  readonly website = input<string | null>(null);
}

@Pipe({ name: "i18n" })
class MockI18nPipe {
  transform(key: string) {
    return key;
  }
}

describe("CredentialGeneratorComponent (popup)", () => {
  async function create(tab: Partial<chrome.tabs.Tab> | null) {
    jest.spyOn(BrowserApi, "getTabFromCurrentWindow").mockResolvedValue(tab as chrome.tabs.Tab);

    // keep the real template so the `[website]` binding is what's under test
    TestBed.overrideComponent(CredentialGeneratorComponent, {
      set: { imports: [MockGeneratorComponent, MockI18nPipe], schemas: [NO_ERRORS_SCHEMA] },
    });
    const fixture = TestBed.createComponent(CredentialGeneratorComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.debugElement.query(By.directive(MockGeneratorComponent))
      .componentInstance as MockGeneratorComponent;
  }

  afterEach(() => jest.restoreAllMocks());

  it("binds the active tab url as the generator website", async () => {
    const generator = await create({ url: "https://www.example.com/login" });

    expect(generator.website()).toBe("https://www.example.com/login");
  });

  it.each([[{ url: "about:blank" }], [{ url: undefined }], [null]])(
    "leaves website null when the tab (%p) has no hostname",
    async (tab) => {
      const generator = await create(tab);

      expect(generator.website()).toBeNull();
    },
  );
});
