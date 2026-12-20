import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, provideRouter, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GA_MEASUREMENT_ID } from './analytics.constants';
import { AnalyticsService } from './analytics.service';
import { CONSENT_STORAGE_KEY } from './chat.constants';
import { ConsentService } from './consent.service';

const GTAG_SRC = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;

function stubHost(hostname: string): void {
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: {
      hostname,
      host: hostname,
      href: `https://${hostname}/`,
      origin: `https://${hostname}`,
      pathname: '/',
      search: '',
      hash: '',
      protocol: 'https:',
    },
  });
}

function dataLayerCalls(): unknown[][] {
  return (window.dataLayer ?? []).map((entry) => Array.from(entry as ArrayLike<unknown>));
}

describe('AnalyticsService', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    stubHost('interchouette.net');
    localStorage.removeItem(CONSENT_STORAGE_KEY);
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    });
    localStorage.removeItem(CONSENT_STORAGE_KEY);
    TestBed.resetTestingModule();
    document.head
      .querySelectorAll('script[src*="googletagmanager.com"]')
      .forEach((el) => el.remove());
    delete (window as { gtag?: unknown }).gtag;
    delete (window as { dataLayer?: unknown }).dataLayer;
    vi.restoreAllMocks();
  });

  it('loads gtag immediately with Consent Mode defaults on the production host', () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), AnalyticsService, ConsentService],
    });
    const analytics = TestBed.inject(AnalyticsService);

    analytics.init();
    analytics.init();

    const scripts = document.head.querySelectorAll(`script[src="${GTAG_SRC}"]`);
    expect(scripts.length).toBe(1);

    const calls = dataLayerCalls();
    const consentDefault = calls.find((call) => call[0] === 'consent' && call[1] === 'default');
    const config = calls.find((call) => call[0] === 'config');
    expect(consentDefault?.[2]).toEqual({
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      wait_for_update: 500,
    });
    expect(calls.indexOf(consentDefault!)).toBeLessThan(calls.indexOf(config!));
    expect(config?.[1]).toBe(GA_MEASUREMENT_ID);
    expect(config?.[2]).toEqual({ send_page_view: false });
  });

  it('still loads gtag when consent was rejected and keeps analytics_storage denied', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'rejected');
    TestBed.configureTestingModule({
      providers: [provideRouter([]), AnalyticsService, ConsentService],
    });
    TestBed.inject(AnalyticsService).init();

    expect(document.head.querySelector(`script[src="${GTAG_SRC}"]`)).not.toBeNull();
    const update = dataLayerCalls().find((call) => call[0] === 'consent' && call[1] === 'update');
    expect(update?.[2]).toEqual({ analytics_storage: 'denied' });
  });

  it('applies a stored Accept choice on boot', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    TestBed.configureTestingModule({
      providers: [provideRouter([]), AnalyticsService, ConsentService],
    });
    TestBed.inject(AnalyticsService).init();

    const update = dataLayerCalls().find((call) => call[0] === 'consent' && call[1] === 'update');
    expect(update?.[2]).toEqual({ analytics_storage: 'granted' });
  });

  it('updates consent from the banner Accept / Decline actions', () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), AnalyticsService, ConsentService],
    });
    const analytics = TestBed.inject(AnalyticsService);
    analytics.init();

    analytics.grantAnalytics();
    analytics.denyAnalytics();

    const updates = dataLayerCalls().filter(
      (call) => call[0] === 'consent' && call[1] === 'update',
    );
    expect(updates.map((call) => call[2])).toEqual([
      { analytics_storage: 'granted' },
      { analytics_storage: 'denied' },
    ]);
  });

  it('skips boot on localhost, loopback, and onrender hosts', () => {
    for (const host of ['localhost', '127.0.0.1', 'interchouette-static.onrender.com']) {
      stubHost(host);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideRouter([]), AnalyticsService, ConsentService],
      });
      TestBed.inject(AnalyticsService).init();
      expect(document.head.querySelector('script[src*="googletagmanager.com"]')).toBeNull();
      expect(window.gtag).toBeUndefined();
    }
  });

  it('skips boot on the server platform', () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        AnalyticsService,
        ConsentService,
        { provide: PLATFORM_ID, useValue: 'server' },
      ],
    });
    TestBed.inject(AnalyticsService).init();

    expect(document.head.querySelector('script[src*="googletagmanager.com"]')).toBeNull();
    expect(window.gtag).toBeUndefined();
  });

  it('sends a page_view event on NavigationEnd after boot', async () => {
    const events$ = new Subject<NavigationEnd>();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        AnalyticsService,
        ConsentService,
        {
          provide: Router,
          useValue: {
            events: events$.asObservable(),
          },
        },
      ],
    });
    document.title = 'Privacy';
    TestBed.inject(AnalyticsService).init();

    events$.next(new NavigationEnd(1, '/privacy', '/privacy'));
    await Promise.resolve();

    const pageView = dataLayerCalls().find(
      (call) => call[0] === 'event' && call[1] === 'page_view',
    );
    expect(pageView?.[2]).toEqual({
      page_path: '/privacy',
      page_location: 'https://interchouette.net/',
      page_title: 'Privacy',
    });
  });

  it('does not send page_view while a sign-in token is in the URL', async () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: {
        hostname: 'interchouette.net',
        host: 'interchouette.net',
        href: 'https://interchouette.net/gis-signin#id_token=secret',
        origin: 'https://interchouette.net',
        pathname: '/gis-signin',
        search: '',
        hash: '#id_token=secret',
        protocol: 'https:',
      },
    });
    const events$ = new Subject<NavigationEnd>();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        AnalyticsService,
        ConsentService,
        {
          provide: Router,
          useValue: {
            events: events$.asObservable(),
          },
        },
      ],
    });
    TestBed.inject(AnalyticsService).init();
    events$.next(
      new NavigationEnd(1, '/gis-signin#id_token=secret', '/gis-signin#id_token=secret'),
    );
    await Promise.resolve();

    expect(document.head.querySelector(`script[src="${GTAG_SRC}"]`)).toBeNull();
    expect(dataLayerCalls().some((call) => call[0] === 'event' && call[1] === 'page_view')).toBe(
      false,
    );
  });

  it('tracks contact and outbound ITC clicks plus chat email leads', () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), AnalyticsService, ConsentService],
    });
    const analytics = TestBed.inject(AnalyticsService);
    analytics.init();

    const mail = document.createElement('a');
    mail.href = 'mailto:contact@interchouette.net';
    document.body.appendChild(mail);
    mail.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const github = document.createElement('a');
    github.href = 'https://github.com/Interchouette-ITC';
    document.body.appendChild(github);
    github.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const outbound = document.createElement('a');
    outbound.href = 'https://rust.contact/';
    document.body.appendChild(outbound);
    outbound.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const chat = document.createElement('app-chat-widget');
    const chatMail = document.createElement('a');
    chatMail.href = 'mailto:visitor@example.com';
    chat.appendChild(chatMail);
    document.body.appendChild(chat);
    chatMail.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    analytics.trackGenerateLead();

    const events = dataLayerCalls().filter((call) => call[0] === 'event');
    expect(events).toEqual(
      expect.arrayContaining([
        ['event', 'contact_click', { link_url: 'mailto:' }],
        ['event', 'contact_click', { link_url: 'https://github.com/Interchouette-ITC' }],
        ['event', 'outbound_itc_click', { link_url: 'https://rust.contact/' }],
        ['event', 'generate_lead', { method: 'chat_email' }],
      ]),
    );
    expect(events).not.toEqual(
      expect.arrayContaining([
        ['event', 'contact_click', { link_url: 'mailto:visitor@example.com' }],
      ]),
    );

    mail.remove();
    github.remove();
    outbound.remove();
    chat.remove();
  });
});
