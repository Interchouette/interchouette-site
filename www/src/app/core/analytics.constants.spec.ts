import { describe, expect, it } from 'vitest';

import {
  classifyTrackedHref,
  isAnalyticsSensitiveLocation,
  isGaProductionHost,
  sanitizeAnalyticsLocation,
  sanitizeAnalyticsPath,
  trackedLinkUrl,
} from './analytics.constants';

describe('isGaProductionHost', () => {
  it('allows only the production apex and www hosts', () => {
    expect(isGaProductionHost('interchouette.net')).toBe(true);
    expect(isGaProductionHost('www.interchouette.net')).toBe(true);
    expect(isGaProductionHost('localhost')).toBe(false);
    expect(isGaProductionHost('127.0.0.1')).toBe(false);
    expect(isGaProductionHost('interchouette-static.onrender.com')).toBe(false);
    expect(isGaProductionHost('interchouette.fr')).toBe(false);
  });
});

describe('classifyTrackedHref', () => {
  it('maps mailto, LinkedIn, and GitHub to contact_click', () => {
    expect(classifyTrackedHref('mailto:contact@interchouette.net', 'interchouette.net')).toBe(
      'contact_click',
    );
    expect(
      classifyTrackedHref('https://www.linkedin.com/in/gregoryroussac/', 'interchouette.net'),
    ).toBe('contact_click');
    expect(classifyTrackedHref('https://github.com/Interchouette-ITC', 'interchouette.net')).toBe(
      'contact_click',
    );
  });

  it('maps other first-party hosts to outbound_itc_click', () => {
    expect(classifyTrackedHref('https://rust.contact/', 'interchouette.net')).toBe(
      'outbound_itc_click',
    );
    expect(classifyTrackedHref('https://mcp.interchouette.net/', 'interchouette.net')).toBe(
      'outbound_itc_click',
    );
    expect(classifyTrackedHref('https://interchouette.fr/', 'interchouette.net')).toBe(
      'outbound_itc_click',
    );
  });

  it('ignores same-site and unrelated outbound links', () => {
    expect(classifyTrackedHref('https://interchouette.net/about', 'interchouette.net')).toBeNull();
    expect(classifyTrackedHref('/privacy', 'interchouette.net')).toBeNull();
    expect(classifyTrackedHref('https://angular.dev/', 'interchouette.net')).toBeNull();
  });
});

describe('analytics URL sanitizers', () => {
  it('flags sign-in callback paths and token hashes', () => {
    expect(isAnalyticsSensitiveLocation('/gis-signin', '', '#id_token=abc')).toBe(true);
    expect(isAnalyticsSensitiveLocation('/account', '', '#ic_gis=%7B%7D')).toBe(true);
    expect(isAnalyticsSensitiveLocation('/privacy', '', '')).toBe(false);
  });

  it('strips hash and query from paths, locations, and tracked links', () => {
    expect(sanitizeAnalyticsPath('/gis-signin?x=1#id_token=abc')).toBe('/gis-signin');
    expect(
      sanitizeAnalyticsLocation(
        'https://interchouette.net/account?x=1#ic_gis=secret',
        'interchouette.net',
      ),
    ).toBe('https://interchouette.net/account');
    expect(trackedLinkUrl('mailto:visitor@example.com')).toBe('mailto:');
    expect(trackedLinkUrl('https://github.com/Interchouette-ITC?tab=repos#readme')).toBe(
      'https://github.com/Interchouette-ITC',
    );
  });
});
