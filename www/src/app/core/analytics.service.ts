import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { DestroyRef, inject, Injectable, PLATFORM_ID } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';

import {
  classifyTrackedHref,
  GA_CONSENT_DENIED,
  GA_MEASUREMENT_ID,
  isAnalyticsSensitiveLocation,
  isGaProductionHost,
  sanitizeAnalyticsLocation,
  sanitizeAnalyticsPath,
  trackedLinkUrl,
} from './analytics.constants';
import { ConsentService } from './consent.service';

declare global {
  interface Window {
    dataLayer: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const GTAG_SRC = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;

@Injectable({ providedIn: 'root' })
export class AnalyticsService {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly router = inject(Router);
  private readonly consent = inject(ConsentService);
  private readonly doc = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private booted = false;
  private bootArmed = false;
  private destroyed = false;
  private bootRetryTimers: number[] = [];

  /**
   * Browser + production hosts only. Loads gtag with Consent Mode v2 defaults,
   * then applies any stored Accept / Decline choice.
   */
  init(): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }
    if (!isGaProductionHost(this.locationHostname())) {
      return;
    }
    this.consent.hydrate();
    this.armBoot();
  }

  /** Grant analytics storage after the visitor accepts non-essential cookies. */
  grantAnalytics(): void {
    this.updateConsent('granted');
  }

  /** Keep analytics storage denied after the visitor declines. */
  denyAnalytics(): void {
    this.updateConsent('denied');
  }

  /** Lead capture from the chat email form. */
  trackGenerateLead(): void {
    this.sendEvent('generate_lead', { method: 'chat_email' });
  }

  private armBoot(): void {
    if (this.tryBoot() || this.bootArmed) {
      return;
    }
    this.bootArmed = true;
    const retry = (): void => {
      if (this.destroyed) {
        return;
      }
      this.tryBoot();
    };
    const sub = this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe(retry);
    const view = this.doc.defaultView;
    view?.addEventListener('hashchange', retry);
    queueMicrotask(retry);
    if (view) {
      this.bootRetryTimers.push(view.setTimeout(retry, 0), view.setTimeout(retry, 50));
    }
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      sub.unsubscribe();
      view?.removeEventListener('hashchange', retry);
      for (const timer of this.bootRetryTimers) {
        view?.clearTimeout(timer);
      }
      this.bootRetryTimers = [];
    });
  }

  private tryBoot(): boolean {
    if (this.destroyed) {
      return false;
    }
    if (this.booted) {
      return true;
    }
    if (this.locationIsSensitive()) {
      return false;
    }
    this.boot();
    this.applySavedConsent();
    return true;
  }

  private boot(): void {
    if (this.booted || this.destroyed) {
      return;
    }
    this.booted = true;

    const hadTag = typeof window.gtag === 'function';
    this.installStub();
    if (!hadTag) {
      window.gtag?.('consent', 'default', { ...GA_CONSENT_DENIED });
    }
    this.ensureScript();
    if (!hadTag) {
      window.gtag?.('js', new Date());
      window.gtag?.('config', GA_MEASUREMENT_ID, {
        send_page_view: false,
      });
    }

    const sub = this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe((event) => {
        this.sendPageView(event.urlAfterRedirects);
      });

    this.doc.addEventListener('click', this.onDocumentClick, true);
    this.destroyRef.onDestroy(() => {
      sub.unsubscribe();
      this.doc.removeEventListener('click', this.onDocumentClick, true);
    });
  }

  private applySavedConsent(): void {
    if (this.consent.acceptsNonEssential()) {
      this.updateConsent('granted');
      return;
    }
    if (this.consent.choice() === 'rejected') {
      this.updateConsent('denied');
    }
  }

  private updateConsent(analyticsStorage: 'granted' | 'denied'): void {
    if (!this.booted || typeof window.gtag !== 'function') {
      return;
    }
    window.gtag('consent', 'update', { analytics_storage: analyticsStorage });
  }

  private sendPageView(path: string): void {
    queueMicrotask(() => {
      if (this.locationIsSensitive()) {
        return;
      }
      const view = this.doc.defaultView;
      const href = view?.location.href ?? '';
      const host = this.locationHostname();
      this.sendEvent('page_view', {
        page_path: sanitizeAnalyticsPath(path),
        page_location: sanitizeAnalyticsLocation(href, host),
        page_title: this.doc.title,
      });
    });
  }

  private sendEvent(name: string, params: Record<string, string>): void {
    if (!this.booted || typeof window.gtag !== 'function' || this.locationIsSensitive()) {
      return;
    }
    window.gtag('event', name, params);
  }

  private readonly onDocumentClick = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const anchor = target.closest('a');
    if (!anchor || anchor.closest('app-chat-widget')) {
      return;
    }
    const href = anchor.getAttribute('href');
    if (!href) {
      return;
    }
    const kind = classifyTrackedHref(href, this.locationHostname());
    if (!kind) {
      return;
    }
    this.sendEvent(kind, { link_url: trackedLinkUrl(href) });
  };

  private installStub(): void {
    window.dataLayer = window.dataLayer ?? [];
    if (typeof window.gtag === 'function') {
      return;
    }
    window.gtag = function gtag() {
      window.dataLayer.push(arguments);
    };
  }

  private ensureScript(): void {
    if (this.doc.head.querySelector(`script[src="${GTAG_SRC}"]`)) {
      return;
    }
    const script = this.doc.createElement('script');
    script.async = true;
    script.src = GTAG_SRC;
    this.doc.head.appendChild(script);
  }

  private locationHostname(): string {
    return this.doc.defaultView?.location.hostname ?? '';
  }

  private locationIsSensitive(): boolean {
    const loc = this.doc.defaultView?.location;
    if (!loc) {
      return false;
    }
    return isAnalyticsSensitiveLocation(loc.pathname, loc.search, loc.hash);
  }
}
