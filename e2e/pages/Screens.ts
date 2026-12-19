import type { Locator, Page } from 'playwright/test';
import type { SidebarTitle } from './Sidebar';

export class Screens {
  constructor(private readonly page: Page) {}

  programMarker(): Locator {
    return this.page.getByRole('button', { name: 'Datei laden' });
  }

  plasmaMarker(): Locator {
    return this.page.locator('[data-e2e="plasma-screen"]');
  }

  settingsMarker(): Locator {
    return this.page.getByRole('heading', { name: 'Einstellungen' });
  }

  markerFor(title: SidebarTitle): Locator {
    switch (title) {
      case 'Plasma':
        return this.plasmaMarker();
      case 'Program':
        return this.programMarker();
      case 'Settings':
        return this.settingsMarker();
      default: {
        // Exhaustiveness guard.
        const _exhaustive: never = title;
        return _exhaustive;
      }
    }
  }
}

